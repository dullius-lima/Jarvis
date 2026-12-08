// src/services/ragService.ts
import { pool, isPgVectorAvailable } from '../config/database.js';
import OpenAI from 'openai';

export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export interface EmbeddingResult {
  vector: number[];
  model: string;
}

export const RAG_DEFAULT_THRESHOLD = 0.38;
export const RAG_FALLBACK_THRESHOLD = 0.14;

function isValidGeminiKey(k: unknown): k is string {
  return typeof k === 'string' && /^(AIza|AQ\.)/.test(k.trim());
}

let cachedGeminiKey: { key: string; expiresAt: number } | null = null;

const QUERY_EMB_TTL_MS = 30_000;
const QUERY_EMB_MAX_ENTRIES = 64;
const queryEmbCache = new Map<string, { promise: Promise<EmbeddingResult>; expiresAt: number }>();

function normalizeL2(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function cosineSimilarity(vecA: number[], vecB: number[]): number {
  const len = Math.min(vecA.length, vecB.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function normalizeTokens(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function generateDeterministicEmbedding(text: string): number[] {
  const vector = new Array<number>(1536).fill(0);
  const tokens = normalizeTokens(text);
  if (tokens.length === 0) return vector;

  const addFeature = (feat: string, weight: number) => {
    let h1 = 2166136261;
    let h2 = 16777619;
    for (let i = 0; i < feat.length; i++) {
      const c = feat.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 16777619);
      h2 ^= c;
      h2 = Math.imul(h2, 1099511628);
    }
    vector[Math.abs(h1) % 1536] += weight;
    vector[Math.abs(h2) % 1536] += weight * 0.5;
  };

  for (let i = 0; i < tokens.length; i++) {
    addFeature(tokens[i], 1.0);
    if (i + 1 < tokens.length) {
      addFeature(`${tokens[i]}_${tokens[i + 1]}`, 0.75);
    }
  }

  return normalizeL2(vector);
}

async function resolveGeminiApiKey(): Promise<string> {
  const envKey =
    process.env.GEMINI_API_KEY ||
    (isValidGeminiKey(process.env.LLM_API_KEY) ? String(process.env.LLM_API_KEY) : '');
  if (isValidGeminiKey(envKey)) return envKey.trim();

  const now = Date.now();
  if (cachedGeminiKey && cachedGeminiKey.expiresAt > now) {
    return cachedGeminiKey.key;
  }

  let dbKey = '';
  try {
    const cR = await pool.query("SELECT value FROM system_configs WHERE key = 'brain_llm_config' LIMIT 1;");
    const val = cR.rows[0]?.value || {};
    const sk = val.saved_keys || {};
    if (isValidGeminiKey(sk.gemini)) {
      dbKey = sk.gemini.trim();
    } else if (isValidGeminiKey(val.api_key)) {
      dbKey = val.api_key.trim();
    }
  } catch {}

  cachedGeminiKey = { key: dbKey, expiresAt: now + 60000 };
  return dbKey;
}

export async function generateEmbeddingDetailed(
  text: string,
  taskType: EmbeddingTaskType = 'RETRIEVAL_DOCUMENT'
): Promise<EmbeddingResult> {
  const cleanText = (text || '').trim().slice(0, 8000);
  if (!cleanText) return { vector: new Array<number>(1536).fill(0), model: 'empty' };

  const geminiKey = await resolveGeminiApiKey();
  if (isValidGeminiKey(geminiKey)) {
    try {
      const gemRes = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({
            model: 'models/gemini-embedding-001',
            taskType,
            content: { parts: [{ text: cleanText }] },
            outputDimensionality: 1536
          }),
          signal: AbortSignal.timeout(10000)
        }
      );

      if (gemRes.ok) {
        const gData: any = await gemRes.json();
        const vals = gData?.embedding?.values;
        if (Array.isArray(vals) && vals.length === 1536) {
          return { vector: normalizeL2(vals), model: 'gemini-embedding-001' };
        }
        console.warn(`⚠️ [RAG] Dimensão inesperada no gemini-embedding-001: ${vals?.length || 0}`);
      } else {
        const errBody = await gemRes.text().catch(() => '');
        console.warn(`⚠️ [RAG] gemini-embedding-001 HTTP ${gemRes.status}: ${errBody.slice(0, 180)}`);
      }
    } catch (err: any) {
      console.warn(`⚠️ [RAG] Falha na chamada gemini-embedding-001: ${err?.message || err}`);
    }
  }

  const openAiKey = process.env.OPENAI_API_KEY || '';
  if (openAiKey && openAiKey.startsWith('sk-') && !openAiKey.startsWith('sk-or-')) {
    try {
      const openai = new OpenAI({ apiKey: openAiKey });
      const res = await openai.embeddings.create({ model: 'text-embedding-3-small', input: cleanText });
      if (Array.isArray(res.data?.[0]?.embedding) && res.data[0].embedding.length === 1536) {
        return { vector: normalizeL2(res.data[0].embedding), model: 'openai:text-embedding-3-small' };
      }
    } catch (err: any) {
      console.warn(`⚠️ [RAG] Falha no OpenAI Embedding: ${err?.message || err}`);
    }
  }

  console.warn('⚠️ [RAG] Usando fallback léxico FNV-1a (sem chave neural ativa ou API indisponível).');
  return { vector: generateDeterministicEmbedding(cleanText), model: 'fnv1a_fallback' };
}

export function getTurnQueryEmbedding(queryText: string): Promise<EmbeddingResult> {
  const clean = (queryText || '').trim().slice(0, 8000);
  if (!clean) {
    return Promise.resolve({ vector: new Array<number>(1536).fill(0), model: 'empty' });
  }

  const cacheKey = clean.toLowerCase().replace(/\s+/g, ' ');
  const now = Date.now();
  const cached = queryEmbCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }

  const promise = generateEmbeddingDetailed(clean, 'RETRIEVAL_QUERY').catch((err) => {
    queryEmbCache.delete(cacheKey);
    throw err;
  });

  if (queryEmbCache.size >= QUERY_EMB_MAX_ENTRIES) {
    const oldestKey = queryEmbCache.keys().next().value;
    if (oldestKey !== undefined) queryEmbCache.delete(oldestKey);
  }
  queryEmbCache.set(cacheKey, { promise, expiresAt: now + QUERY_EMB_TTL_MS });
  return promise;
}

export async function generateEmbedding(
  text: string,
  taskType: EmbeddingTaskType = 'RETRIEVAL_DOCUMENT'
): Promise<number[]> {
  if (taskType === 'RETRIEVAL_QUERY') {
    const res = await getTurnQueryEmbedding(text);
    return res.vector;
  }
  const res = await generateEmbeddingDetailed(text, taskType);
  return res.vector;
}

export async function resolveTextEmbedding(
  queryText?: string,
  queryEmbedding?: number[],
  taskType: EmbeddingTaskType = 'RETRIEVAL_QUERY'
): Promise<number[]> {
  if (Array.isArray(queryEmbedding) && queryEmbedding.length > 0) return queryEmbedding;
  return generateEmbedding(queryText || '', taskType);
}

export async function ingestDocumentToRag(
  content: string,
  metadata: Record<string, any> = {},
  customEmbedding?: number[]
) {
  const cleanContent = String(content || '').trim();
  if (!cleanContent) throw new Error('Conteúdo vazio para ingestão no RAG.');

  const dup = await pool
    .query('SELECT id, created_at FROM vector_documents WHERE content = $1 LIMIT 1;', [cleanContent])
    .catch(() => ({ rows: [] as any[] }));
  if (dup.rows.length > 0) {
    return {
      ...dup.rows[0],
      documentId: dup.rows[0].id,
      deduplicated: true
    };
  }

  let embedding: number[];
  let embeddingModel = 'custom';
  if (Array.isArray(customEmbedding) && customEmbedding.length > 0) {
    embedding = customEmbedding;
  } else {
    const detailed = await generateEmbeddingDetailed(cleanContent, 'RETRIEVAL_DOCUMENT');
    embedding = detailed.vector;
    embeddingModel = detailed.model;
  }

  const enrichedMetadata = {
    ...metadata,
    embedding_model: embeddingModel,
    embedding_dim: embedding.length
  };

  const vectorLiteral = `[${embedding.join(',')}]`;
  const hasPgVector = await isPgVectorAvailable();
  const title = metadata?.title || metadata?.fileName || null;
  const category = metadata?.category || 'permanente';

  if (hasPgVector) {
    try {
      const res = await pool.query(
        `INSERT INTO vector_documents (title, category, content, metadata, embedding)
         VALUES ($1, $2, $3, $4::jsonb, $5::vector) RETURNING id, created_at;`,
        [title, category, cleanContent, JSON.stringify(enrichedMetadata), vectorLiteral]
      );
      return {
        ...res.rows[0],
        documentId: res.rows[0].id,
        mode: 'pgvector',
        embeddingModel
      };
    } catch {}
  }

  const res = await pool.query(
    `INSERT INTO vector_documents (title, category, content, metadata, embedding)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id, created_at;`,
    [title, category, cleanContent, JSON.stringify(enrichedMetadata), JSON.stringify(embedding)]
  );
  return {
    ...res.rows[0],
    documentId: res.rows[0].id,
    mode: 'text_compatibility',
    embeddingModel
  };
}

export const ingestDocumentToRAG = ingestDocumentToRag;

export async function ingestDocument(
  docOrContent: string | { content: string; metadata?: Record<string, any>; embedding?: number[] },
  metadata: Record<string, any> = {},
  customEmbedding?: number[]
) {
  if (typeof docOrContent === 'string') {
    return ingestDocumentToRag(docOrContent, metadata, customEmbedding);
  }
  return ingestDocumentToRag(
    docOrContent.content,
    docOrContent.metadata || metadata || {},
    docOrContent.embedding || customEmbedding
  );
}

const STOP_PT = new Set([
  'que', 'para', 'com', 'dos', 'das', 'uma', 'uns', 'umas', 'como', 'qual', 'quais',
  'meu', 'minha', 'meus', 'minhas', 'seu', 'sua', 'isso', 'esta', 'este', 'aqui',
  'sobre', 'voce', 'jarvis', 'por', 'favor', 'tem', 'estao', 'sao', 'foi', 'era',
  'onde', 'quando', 'quem', 'mais', 'menos', 'muito', 'pode', 'quero', 'preciso'
]);

export async function searchVectorDocuments(
  queryOrOptions:
    | string
    | { queryText?: string; queryEmbedding?: number[]; matchThreshold?: number; matchCount?: number; category?: string },
  limitArg: number = 5
): Promise<any[]> {
  const isObj = typeof queryOrOptions === 'object' && queryOrOptions !== null;
  const queryText = isObj ? String(queryOrOptions.queryText || '') : String(queryOrOptions || '');
  const limit = Math.max(1, isObj ? Number(queryOrOptions.matchCount || limitArg) : Number(limitArg || 5));
  const threshold = isObj ? Number(queryOrOptions.matchThreshold ?? RAG_DEFAULT_THRESHOLD) : RAG_DEFAULT_THRESHOLD;
  const categoryFilter = isObj && queryOrOptions.category ? String(queryOrOptions.category).trim() : '';
  const customEmb = isObj ? queryOrOptions.queryEmbedding : undefined;

  const embResult: EmbeddingResult =
    Array.isArray(customEmb) && customEmb.length > 0
      ? { vector: customEmb, model: 'custom' }
      : await getTurnQueryEmbedding(queryText);

  const queryEmbedding = embResult.vector;
  const isQueryFallback = embResult.model === 'fnv1a_fallback';
  const hasPgVector = await isPgVectorAvailable();

  interface Candidate {
    row: any;
    vecSim: number | null;
    vecRank: number | null;
    lexRatio: number;
    lexHits: number;
    lexRank: number | null;
    exactSignal: boolean;
  }

  const candidates = new Map<string, Candidate>();
  const vecPoolSize = Math.max(limit * 3, 15);

  if (hasPgVector && queryEmbedding.length === 1536) {
    try {
      const vectorLiteral = `[${queryEmbedding.join(',')}]`;
      const sql = categoryFilter
        ? `SELECT id, title, category, content, metadata, 1 - (embedding <=> $1::vector) AS similarity
           FROM vector_documents
           WHERE embedding IS NOT NULL AND LOWER(COALESCE(category, '')) = LOWER($3)
           ORDER BY embedding <=> $1::vector
           LIMIT $2;`
        : `SELECT id, title, category, content, metadata, 1 - (embedding <=> $1::vector) AS similarity
           FROM vector_documents
           WHERE embedding IS NOT NULL AND LOWER(COALESCE(category, '')) <> 'contatos'
           ORDER BY embedding <=> $1::vector
           LIMIT $2;`;
      const params = categoryFilter ? [vectorLiteral, vecPoolSize, categoryFilter] : [vectorLiteral, vecPoolSize];
      const res = await pool.query(sql, params);
      res.rows.forEach((r: any, idx: number) => {
        candidates.set(String(r.id), {
          row: r,
          vecSim: Number(r.similarity || 0),
          vecRank: idx + 1,
          lexRatio: 0,
          lexHits: 0,
          lexRank: null,
          exactSignal: false
        });
      });
    } catch {}
  }

  if (candidates.size === 0 && !hasPgVector) {
    const res = await pool
      .query(
        categoryFilter
          ? `SELECT id, title, category, content, metadata, embedding
             FROM vector_documents
             WHERE embedding IS NOT NULL AND LOWER(COALESCE(category, '')) = LOWER($1)
             ORDER BY id DESC LIMIT 250;`
          : `SELECT id, title, category, content, metadata, embedding
             FROM vector_documents
             WHERE embedding IS NOT NULL AND LOWER(COALESCE(category, '')) <> 'contatos'
             ORDER BY id DESC LIMIT 250;`,
        categoryFilter ? [categoryFilter] : []
      )
      .catch(() => ({ rows: [] as any[] }));

    const scored: Array<{ row: any; sim: number }> = [];
    for (const row of res.rows) {
      let docVec: number[] = [];
      try {
        docVec = typeof row.embedding === 'string' && row.embedding.startsWith('[') ? JSON.parse(row.embedding) : [];
      } catch {
        docVec = [];
      }
      if (docVec.length === queryEmbedding.length) {
        scored.push({ row, sim: cosineSimilarity(queryEmbedding, docVec) });
      }
    }
    scored
      .sort((a, b) => b.sim - a.sim)
      .slice(0, vecPoolSize)
      .forEach((item, idx) => {
        candidates.set(String(item.row.id), {
          row: {
            id: item.row.id,
            title: item.row.title,
            category: item.row.category,
            content: item.row.content,
            metadata: item.row.metadata
          },
          vecSim: item.sim,
          vecRank: idx + 1,
          lexRatio: 0,
          lexHits: 0,
          lexRank: null,
          exactSignal: false
        });
      });
  }

  const tokens = Array.from(
    new Set(normalizeTokens(queryText).filter((t) => t.length >= 3 && !STOP_PT.has(t)))
  ).slice(0, 6);

  if (tokens.length > 0) {
    const normSql =
      "translate(LOWER(COALESCE(title, '') || ' ' || content), 'áàãâäéèêëíìîïóòõôöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')";
    const conditions = tokens.map((_, idx) => `(${normSql} LIKE '%' || $${idx + 1} || '%')`).join(' OR ');
    const lexParams: any[] = [...tokens];
    let catClause = "AND LOWER(COALESCE(category, '')) <> 'contatos'";
    if (categoryFilter) {
      lexParams.push(categoryFilter);
      catClause = `AND LOWER(COALESCE(category, '')) = LOWER($${lexParams.length})`;
    }
    lexParams.push(Math.max(limit * 2, 12));

    const lexRes = await pool
      .query(
        `SELECT id, title, category, content, metadata
         FROM vector_documents
         WHERE (${conditions}) ${catClause}
         ORDER BY id DESC
         LIMIT $${lexParams.length};`,
        lexParams
      )
      .catch(() => ({ rows: [] as any[] }));

    const rankedLex = lexRes.rows
      .map((row: any) => {
        const lowAll = `${row.title || ''} ${row.content || ''}`
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        const matchedTokens = tokens.filter((t) => lowAll.includes(t));
        const hits = matchedTokens.length;
        const exactSignal = matchedTokens.some((t) => /\d/.test(t) || t.length >= 6);
        return { row, hits, lexRatio: hits / tokens.length, exactSignal };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits);

    rankedLex.forEach((item, idx) => {
      const key = String(item.row.id);
      const prev = candidates.get(key);
      if (prev) {
        prev.lexRatio = item.lexRatio;
        prev.lexHits = item.hits;
        prev.lexRank = idx + 1;
        prev.exactSignal = item.exactSignal;
      } else {
        candidates.set(key, {
          row: item.row,
          vecSim: null,
          vecRank: null,
          lexRatio: item.lexRatio,
          lexHits: item.hits,
          lexRank: idx + 1,
          exactSignal: item.exactSignal
        });
      }
    });
  }

  const RRF_K = 60;
  const results: any[] = [];

  for (const cand of candidates.values()) {
    const rrf =
      (cand.vecRank ? 1 / (RRF_K + cand.vecRank) : 0) +
      (cand.lexRank ? 1 / (RRF_K + cand.lexRank) : 0);
    const rrfBoost = rrf * 1.8;

    let finalScore = 0;
    if (cand.vecSim !== null && cand.lexHits > 0) {
      finalScore = Math.min(0.99, cand.vecSim * 0.80 + cand.lexRatio * 0.16 + rrfBoost);
    } else if (cand.vecSim !== null) {
      finalScore = cand.vecSim;
    } else {
      const minLexValid = cand.lexHits >= 2 || tokens.length === 1 || cand.exactSignal;
      if (!minLexValid) continue;
      finalScore = Math.min(0.72, 0.36 + cand.lexRatio * 0.30 + rrfBoost);
    }

    const rowModel = cand.row?.metadata?.embedding_model;
    const effThreshold =
      isQueryFallback || rowModel === 'fnv1a_fallback'
        ? Math.min(threshold, RAG_FALLBACK_THRESHOLD)
        : threshold;

    if (finalScore >= effThreshold) {
      results.push({
        id: cand.row.id,
        title: cand.row.title,
        category: cand.row.category,
        content: cand.row.content,
        metadata: cand.row.metadata,
        similarity: Number(finalScore.toFixed(4)),
        vecSimilarity: cand.vecSim !== null ? Number(cand.vecSim.toFixed(4)) : null,
        lexHits: cand.lexHits
      });
    }
  }

  return results
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

export async function vectorizeEpisodicMemory(
  id: number,
  titulo: string,
  conteudo: string
): Promise<string> {
  const txt = `${titulo || ''} — ${conteudo || ''}`.trim();
  if (!id || !txt) return 'empty';
  const emb = await generateEmbeddingDetailed(txt, 'RETRIEVAL_DOCUMENT');
  const hasPgVector = await isPgVectorAvailable();
  const vecLit = `[${emb.vector.join(',')}]`;
  const patchMeta = JSON.stringify({ embedding_model: emb.model, embedding_dim: emb.vector.length });

  if (hasPgVector) {
    await pool
      .query(
        `UPDATE jarvis_episodic_memory
         SET embedding = $1::vector,
             metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb
         WHERE id = $3;`,
        [vecLit, patchMeta, id]
      )
      .catch(() => {});
  } else {
    await pool
      .query(
        `UPDATE jarvis_episodic_memory
         SET embedding = $1,
             metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb
         WHERE id = $3;`,
        [JSON.stringify(emb.vector), patchMeta, id]
      )
      .catch(() => {});
  }
  return emb.model;
}

export async function searchEpisodicMemoriesSemantic(
  queryText: string,
  limit = 8,
  precomputedEmbedding?: number[]
): Promise<any[]> {
  const embRes: EmbeddingResult =
    Array.isArray(precomputedEmbedding) && precomputedEmbedding.length > 0
      ? { vector: precomputedEmbedding, model: 'custom' }
      : await getTurnQueryEmbedding(queryText);

  const hasPgVector = await isPgVectorAvailable();
  const merged = new Map<number, any>();

  if (hasPgVector && embRes.vector.length === 1536) {
    try {
      const vecLit = `[${embRes.vector.join(',')}]`;
      const res = await pool.query(
        `SELECT id, categoria, titulo, conteudo, expires_at, COALESCE(mention_count, 1) AS mention_count,
                1 - (embedding <=> $1::vector) AS similarity
         FROM jarvis_episodic_memory
         WHERE (expires_at IS NULL OR expires_at > NOW()) AND embedding IS NOT NULL
         ORDER BY embedding <=> $1::vector
         LIMIT $2;`,
        [vecLit, Math.max(limit * 2, 12)]
      );
      for (const r of res.rows) {
        merged.set(Number(r.id), { ...r, similarity: Number(r.similarity || 0) });
      }
    } catch {}
  }

  const tokens = Array.from(
    new Set(normalizeTokens(queryText).filter((t) => t.length >= 3 && !STOP_PT.has(t)))
  ).slice(0, 5);

  if (tokens.length > 0) {
    const tr = "translate(LOWER(COALESCE(titulo, '') || ' ' || COALESCE(conteudo, '')), 'áàãâäéèêëíìîïóòõôöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')";
    const cond = tokens.map((_, i) => `(${tr} LIKE '%' || $${i + 1} || '%')`).join(' OR ');
    const lexRes = await pool
      .query(
        `SELECT id, categoria, titulo, conteudo, expires_at, COALESCE(mention_count, 1) AS mention_count
         FROM jarvis_episodic_memory
         WHERE (expires_at IS NULL OR expires_at > NOW()) AND (${cond})
         ORDER BY COALESCE(mention_count, 1) DESC, created_at DESC
         LIMIT $${tokens.length + 1};`,
        [...tokens, limit]
      )
      .catch(() => ({ rows: [] as any[] }));

    for (const r of lexRes.rows) {
      const id = Number(r.id);
      const prev = merged.get(id);
      if (prev) {
        prev.similarity = Math.min(0.99, prev.similarity + 0.12);
      } else {
        merged.set(id, { ...r, similarity: 0.55 });
      }
    }
  }

  const minCut = embRes.model === 'fnv1a_fallback' ? 0.14 : 0.36;
  return Array.from(merged.values())
    .filter((item) => item.similarity >= minCut)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

export async function queryRAGKnowledgeBase(queryText: string, limit: number = 3) {
  const matches = await searchVectorDocuments(queryText, limit);
  return { success: true, matches };
}
