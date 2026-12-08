import { pool, isPgVectorAvailable } from '../config/database.js';
import {
  generateEmbeddingDetailed,
  getTurnQueryEmbedding,
  cosineSimilarity
} from './ragService.js';

export function normalizeEntityKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 150);
}

export interface UpsertTripletInput {
  oldSource?: string;
  oldTarget?: string;
  source: string;
  sourceType?: string;
  sourceProps?: Record<string, any>;
  relation: string;
  target: string;
  targetType?: string;
  targetProps?: Record<string, any>;
  metadata?: Record<string, any>;
}

export async function vectorizeKnowledgeNode(
  entityKey: string,
  label: string,
  entityType = 'geral',
  props: Record<string, any> = {}
): Promise<string> {
  if (!entityKey || !label) return 'empty';
  const propsTxt = props && Object.keys(props).length ? JSON.stringify(props) : '';
  const emb = await generateEmbeddingDetailed(`${label} ${entityType} ${propsTxt}`.trim(), 'RETRIEVAL_DOCUMENT');
  const hasPgVector = await isPgVectorAvailable();
  const vecLit = `[${emb.vector.join(',')}]`;

  if (hasPgVector) {
    await pool
      .query(
        `UPDATE knowledge_nodes SET embedding = $1::vector, embedding_model = $2 WHERE entity_key = $3;`,
        [vecLit, emb.model, entityKey]
      )
      .catch(() => {});
  } else {
    await pool
      .query(
        `UPDATE knowledge_nodes SET embedding = $1, embedding_model = $2 WHERE entity_key = $3;`,
        [JSON.stringify(emb.vector), emb.model, entityKey]
      )
      .catch(() => {});
  }
  return emb.model;
}

export async function upsertKnowledgeTriplet(input: UpsertTripletInput) {
  const sourceKey = normalizeEntityKey(input.source);
  const targetKey = normalizeEntityKey(input.target);
  const relationKey = normalizeEntityKey(input.relation || 'relacionado_a');

  if (!sourceKey || !targetKey || !relationKey) {
    return { success: false, message: 'Entidade origem, relação e destino são obrigatórios.' };
  }

  if (input.oldSource) {
    const oldSKey = normalizeEntityKey(input.oldSource);
    if (oldSKey && oldSKey !== sourceKey) {
      await pool.query(`DELETE FROM knowledge_nodes WHERE entity_key = $1;`, [oldSKey]).catch(() => {});
    }
  }
  if (input.oldTarget) {
    const oldTKey = normalizeEntityKey(input.oldTarget);
    if (oldTKey && oldTKey !== targetKey) {
      await pool.query(`DELETE FROM knowledge_nodes WHERE entity_key = $1;`, [oldTKey]).catch(() => {});
    }
  }

  const existingNodes = await pool.query(
    `SELECT entity_key FROM knowledge_nodes WHERE entity_key = ANY($1);`,
    [[sourceKey, targetKey]]
  );
  const existingSet = new Set(existingNodes.rows.map((r: any) => r.entity_key));

  await pool.query(
    `INSERT INTO knowledge_nodes (entity_key, label, entity_type, properties, mention_count, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, 1, NOW())
     ON CONFLICT (entity_key) DO UPDATE SET
       label = COALESCE(NULLIF(EXCLUDED.label, ''), knowledge_nodes.label),
       entity_type = CASE WHEN EXCLUDED.entity_type <> 'geral' THEN EXCLUDED.entity_type ELSE knowledge_nodes.entity_type END,
       properties = knowledge_nodes.properties || EXCLUDED.properties,
       mention_count = knowledge_nodes.mention_count + 1,
       updated_at = NOW();`,
    [sourceKey, input.source.trim(), normalizeEntityKey(input.sourceType || 'geral') || 'geral', JSON.stringify(input.sourceProps || {})]
  );

  await pool.query(
    `INSERT INTO knowledge_nodes (entity_key, label, entity_type, properties, mention_count, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, 1, NOW())
     ON CONFLICT (entity_key) DO UPDATE SET
       label = COALESCE(NULLIF(EXCLUDED.label, ''), knowledge_nodes.label),
       entity_type = CASE WHEN EXCLUDED.entity_type <> 'geral' THEN EXCLUDED.entity_type ELSE knowledge_nodes.entity_type END,
       properties = knowledge_nodes.properties || EXCLUDED.properties,
       mention_count = knowledge_nodes.mention_count + 1,
       updated_at = NOW();`,
    [targetKey, input.target.trim(), normalizeEntityKey(input.targetType || 'geral') || 'geral', JSON.stringify(input.targetProps || {})]
  );

  await pool.query(
    `INSERT INTO knowledge_edges (source_key, relation, target_key, weight, metadata, updated_at)
     VALUES ($1, $2, $3, 1.00, $4::jsonb, NOW())
     ON CONFLICT (source_key, relation, target_key) DO UPDATE SET
       weight = LEAST(5.00, knowledge_edges.weight + 0.15),
       metadata = knowledge_edges.metadata || EXCLUDED.metadata,
       updated_at = NOW();`,
    [sourceKey, relationKey, targetKey, JSON.stringify(input.metadata || {})]
  );

  Promise.allSettled([
    vectorizeKnowledgeNode(sourceKey, input.source.trim(), input.sourceType || 'geral', input.sourceProps || {}),
    vectorizeKnowledgeNode(targetKey, input.target.trim(), input.targetType || 'geral', input.targetProps || {})
  ]).catch(() => {});

  return {
    success: true,
    sourceAction: existingSet.has(sourceKey) ? 'UPDATED' : 'CREATED',
    targetAction: existingSet.has(targetKey) ? 'UPDATED' : 'CREATED',
    triplet: `${input.source.trim()} --[${relationKey}]--> ${input.target.trim()}`
  };
}

export async function queryRelevantSubgraph(
  userPrompt: string,
  limit = 15,
  precomputedEmbedding?: number[]
): Promise<string> {
  const cleanPrompt = String(userPrompt || '').trim();
  if (cleanPrompt.length < 3) return '';

  const st = new Set(['que', 'para', 'com', 'dos', 'das', 'uma', 'como', 'qual', 'quais', 'onde', 'quem', 'sobre', 'jarvis', 'favor']);
  const raw = normalizeEntityKey(cleanPrompt).split('_');
  const tok = Array.from(new Set(raw.filter((t) => t.length >= 3 && !st.has(t)))).slice(0, 12);
  if (raw.some((t) => ['eu', 'meu', 'minha'].includes(t)) && !tok.includes('matheus')) tok.unshift('matheus');

  const tr = (c: string) => `translate(LOWER(${c}),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc')`;
  const sel = 'SELECT e.source_key,e.target_key,e.relation,s.label sl,s.entity_type st,s.properties sp,t.label tl,t.entity_type tt,t.properties tp FROM knowledge_edges e JOIN knowledge_nodes s ON s.entity_key=e.source_key JOIN knowledge_nodes t ON t.entity_key=e.target_key';

  let e1Rows: any[] = [];
  let n1Rows: any[] = [];

  if (tok.length > 0) {
    const pats = tok.map((t) => `%${t}%`);
    const [e1, n1] = await Promise.all([
      pool.query(
        `${sel} WHERE e.source_key ILIKE ANY($1) OR e.target_key ILIKE ANY($1) OR e.relation ILIKE ANY($1) OR ${tr('s.label')} LIKE ANY($1) OR ${tr('t.label')} LIKE ANY($1) ORDER BY e.weight DESC LIMIT $2;`,
        [pats, limit]
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT entity_key,label,entity_type,properties FROM knowledge_nodes WHERE entity_key ILIKE ANY($1) OR ${tr('label')} LIKE ANY($1) OR ${tr('properties::text')} LIKE ANY($1) ORDER BY mention_count DESC LIMIT $2;`,
        [pats, limit]
      ).catch(() => ({ rows: [] as any[] }))
    ]);
    e1Rows = e1.rows;
    n1Rows = n1.rows;
  }

  const sd = new Set<string>([
    ...e1Rows.flatMap((r: any) => [r.source_key, r.target_key]),
    ...n1Rows.map((n: any) => n.entity_key)
  ]);

  try {
    const embRes =
      Array.isArray(precomputedEmbedding) && precomputedEmbedding.length > 0
        ? { vector: precomputedEmbedding, model: 'custom' }
        : await getTurnQueryEmbedding(cleanPrompt);

    const semThreshold = embRes.model === 'fnv1a_fallback' ? 0.22 : 0.50;
    const hasPgVector = await isPgVectorAvailable();

    if (hasPgVector && embRes.vector.length === 1536) {
      const vecLit = `[${embRes.vector.join(',')}]`;
      const semRes = await pool
        .query(
          `SELECT entity_key, label, entity_type, properties, 1 - (embedding <=> $1::vector) AS similarity
           FROM knowledge_nodes
           WHERE embedding IS NOT NULL
           ORDER BY embedding <=> $1::vector
           LIMIT 10;`,
          [vecLit]
        )
        .catch(() => ({ rows: [] as any[] }));

      for (const sn of semRes.rows) {
        if (Number(sn.similarity || 0) >= semThreshold) {
          sd.add(sn.entity_key);
          if (!n1Rows.some((x: any) => x.entity_key === sn.entity_key)) n1Rows.push(sn);
        }
      }
    } else if (!hasPgVector && embRes.vector.length > 0) {
      const semNodes = await pool
        .query(
          `SELECT entity_key, label, entity_type, properties, embedding
           FROM knowledge_nodes
           WHERE embedding IS NOT NULL
           ORDER BY mention_count DESC LIMIT 120;`
        )
        .catch(() => ({ rows: [] as any[] }));

      for (const sn of semNodes.rows) {
        let nv: number[] = [];
        try {
          nv = typeof sn.embedding === 'string' && sn.embedding.startsWith('[') ? JSON.parse(sn.embedding) : [];
        } catch {}
        if (nv.length === embRes.vector.length && cosineSimilarity(embRes.vector, nv) >= semThreshold) {
          sd.add(sn.entity_key);
          if (!n1Rows.some((x: any) => x.entity_key === sn.entity_key)) n1Rows.push(sn);
        }
      }
    }
  } catch {}

  const e2 = sd.size
    ? (
        await pool
          .query(`${sel} WHERE e.source_key=ANY($1) OR e.target_key=ANY($1) ORDER BY e.weight DESC LIMIT $2;`, [
            [...sd].slice(0, 20),
            limit
          ])
          .catch(() => ({ rows: [] as any[] }))
      ).rows
    : [];

  const fp = (o: any) => (o && Object.keys(o).length ? ' ' + JSON.stringify(o) : '');
  return Array.from(
    new Set([
      ...[...e1Rows, ...e2].map(
        (r: any) => `- (${r.st}) ${r.sl}${fp(r.sp)} --[${r.relation}]--> (${r.tt}) ${r.tl}${fp(r.tp)}`
      ),
      ...n1Rows.map((n: any) => `- (${n.entity_type}) ${n.label}${fp(n.properties)}`)
    ])
  )
    .slice(0, limit * 2)
    .join('\n');
}
