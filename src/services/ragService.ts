// src/services/ragService.ts
import { pool, isPgVectorAvailable } from '../config/database.js';
import OpenAI from 'openai';

export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export interface EmbeddingResult {
  vector: number[];
  model: string;
}

function isValidGeminiKey(k: unknown): k is string {
  return typeof k === 'string' && /^(AIza|AQ\.)/.test(k.trim());
}

let cachedGeminiKey: { key: string; expiresAt: number } | null = null;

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

function normalizeTokens(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/**
 * Embedding determinístico por tokens/bigramas (FNV-1a) independente da posição na frase
 */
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

  // 1. Google Gemini Embedding oficial vigente (gemini-embedding-001, 1536D nativo via MRL)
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

  // 2. Fallback neural OpenAI se chave sk- válida estiver configurada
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

  // 3. Fallback determinístico léxico posicionalmente invariante
  console.warn('⚠️ [RAG] Usando fallback léxico FNV-1a (sem chave neural ativa ou API indisponível).');
  return { vector: generateDeterministicEmbedding(cleanText), model: 'fnv1a_fallback' };
}

export async function generateEmbedding(
  text: string,
  taskType: EmbeddingTaskType = 'RETRIEVAL_DOCUMENT'
): Promise<number[]> {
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

  // Deduplicação por conteúdo exato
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

/**
 * Busca Híbrida (Vetorial + Léxica + Documentos sem embedding)
 */
export async function searchVectorDocuments(
  queryOrOptions:
    | string
    | { queryText?: string; queryEmbedding?: number[]; matchThreshold?: number; matchCount?: number; category?: string },
  limitArg: number = 5
): Promise<any[]> {
  const isObj = typeof queryOrOptions === 'object' && queryOrOptions !== null;
  const queryText = isObj ? String(queryOrOptions.queryText || '') : String(queryOrOptions || '');
  const limit = isObj ? Number(queryOrOptions.matchCount || limitArg) : Number(limitArg || 5);
  const threshold = isObj ? Number(queryOrOptions.matchThreshold ?? 0.36) : 0.36;
  const categoryFilter = isObj && queryOrOptions.category ? String(queryOrOptions.category).trim() : '';
  const customEmb = isObj ? queryOrOptions.queryEmbedding : undefined;

  const queryEmbedding = await resolveTextEmbedding(queryText, customEmb, 'RETRIEVAL_QUERY');
  const hasPgVector = await isPgVectorAvailable();
  const merged = new Map<string, any>();

  // 1. Busca Semântica Vetorial (pgvector nativo)
  if (hasPgVector) {
    try {
      const vectorLiteral = `[${queryEmbedding.join(',')}]`;
      const res = await pool.query(
        categoryFilter
          ? `SELECT id, title, category, content, metadata, 1 - (embedding <=> $1::vector) AS similarity
             FROM vector_documents
             WHERE embedding IS NOT NULL AND LOWER(COALESCE(category, '')) = LOWER($3)
             ORDER BY embedding <=> $1::vector
             LIMIT $2;`
          : `SELECT id, title, category, content, metadata, 1 - (embedding <=> $1::vector) AS similarity
             FROM vector_documents
             WHERE embedding IS NOT NULL
             ORDER BY embedding <=> $1::vector
             LIMIT $2;`,
        categoryFilter ? [vectorLiteral, limit * 2, categoryFilter] : [vectorLiteral, limit * 2]
      );
      for (const r of res.rows) {
        merged.set(String(r.id), { ...r, similarity: Number(r.similarity || 0) });
      }
    } catch {}
  }

  // 2. Fallback em memória caso pgvector não esteja ativo
  if (merged.size === 0) {
    const res = await pool
      .query(
        `SELECT id, title, category, content, metadata, embedding, created_at
         FROM vector_documents
         WHERE embedding IS NOT NULL
         ORDER BY id DESC
         LIMIT 200;`
      )
      .catch(() => ({ rows: [] as any[] }));

    for (const row of res.rows) {
      let docVec: number[] = [];
      try {
        docVec = typeof row.embedding === 'string' && row.embedding.startsWith('[') ? JSON.parse(row.embedding) : [];
      } catch {
        docVec = [];
      }
      const sim = cosineSimilarity(queryEmbedding, docVec);
      if (sim >= threshold) {
        merged.set(String(row.id), {
          id: row.id,
          title: row.title,
          category: row.category,
          content: row.content,
          metadata: row.metadata,
          similarity: sim
        });
      }
    }
  }

  // 3. Complemento Léxico Híbrido (garante match exato de nomes, números e linhas com embedding IS NULL)
  const STOP_PT = new Set([
    'que', 'para', 'com', 'dos', 'das', 'uma', 'uns', 'umas', 'como', 'qual', 'quais',
    'meu', 'minha', 'meus', 'minhas', 'seu', 'sua', 'isso', 'esta', 'este', 'aqui',
    'sobre', 'voce', 'jarvis', 'por', 'favor', 'tem', 'estao', 'sao'
  ]);
  const tokens = normalizeTokens(queryText)
    .filter((t) => t.length >= 3 && !STOP_PT.has(t))
    .slice(0, 6);

  if (tokens.length > 0) {
    const normSql =
      "translate(LOWER(COALESCE(title, '') || ' ' || content), 'áàãâäéèêëíìîïóòõôöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')";
    const conditions = tokens.map((_, idx) => `(${normSql} LIKE '%' || $${idx + 1} || '%')`).join(' OR ');
    const lexRes = await pool
      .query(
        `SELECT id, title, category, content, metadata FROM vector_documents WHERE ${conditions} ORDER BY id DESC LIMIT $${tokens.length + 1};`,
        [...tokens, limit]
      )
      .catch(() => ({ rows: [] as any[] }));

    for (const row of lexRes.rows) {
      const key = String(row.id);
      const lowAll = `${row.title || ''} ${row.content || ''}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      const hits = tokens.filter((t) => lowAll.includes(t)).length;
      const lexScore = Math.min(0.95, 0.45 + (hits / tokens.length) * 0.45);
      const prev = merged.get(key);
      if (!prev || lexScore > prev.similarity) {
        merged.set(key, { ...row, similarity: lexScore });
      }
    }
  }

  return Array.from(merged.values())
    .filter((item) => (!categoryFilter || String(item.category || '').toLowerCase() === categoryFilter.toLowerCase()) && (item.similarity >= (item.metadata?.embedding_model === 'fnv1a_fallback' ? 0.14 : threshold)))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

export async function queryRAGKnowledgeBase(queryText: string, limit: number = 3) {
  const matches = await searchVectorDocuments(queryText, limit);
  return { success: true, matches };
}
