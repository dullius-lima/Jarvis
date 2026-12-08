import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { pool } from '../config/database.js';

export const KNOWLEDGE_VAULT_DIR = path.resolve(process.cwd(), 'data', 'knowledge_vault');
let trainingSchemaReady = false;

export async function ensureTrainingTables(): Promise<void> {
  if (trainingSchemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jarvis_chat_archive (
      id SERIAL PRIMARY KEY,
      original_id BIGINT UNIQUE,
      session_id VARCHAR(120) NOT NULL,
      role VARCHAR(30) NOT NULL,
      content TEXT NOT NULL,
      original_created_at TIMESTAMPTZ,
      archived_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_chat_archive_session ON jarvis_chat_archive(session_id, original_created_at);

    CREATE TABLE IF NOT EXISTS training_dataset_pairs (
      id SERIAL PRIMARY KEY,
      session_id VARCHAR(120) NOT NULL,
      domain VARCHAR(60) DEFAULT 'geral',
      user_prompt TEXT NOT NULL,
      assistant_response TEXT NOT NULL,
      rejected_response TEXT,
      executed_tools JSONB DEFAULT '[]'::jsonb,
      agent_slug VARCHAR(120) DEFAULT 'jarvis_core',
      rota_completa TEXT DEFAULT '',
      quality_score SMALLINT DEFAULT 0,
      feedback_type VARCHAR(20) DEFAULT 'neutral',
      trainable BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_training_pairs_trainable ON training_dataset_pairs(trainable, domain, created_at DESC);
  `).catch(() => {});
  trainingSchemaReady = true;
}

export function inferDomainFromText(text: string): string {
  const t = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/\b(acao|acoes|fii|b3|dividendo|carteira|aporte|preco teto|bazin|graham|selic|bolsa|invest|petr4|bbas3|vale3|suzb3|gasto|despesa|orcamento|fatura)\b/.test(t)) return 'financas';
  if (/\b(luz|lampada|ar condicionado|tomada|portao|camera|sala|quarto|cozinha|alexa|tv|home assistant|sensor|rotina)\b/.test(t)) return 'casa';
  if (/\b(agenda|reuniao|compromisso|calendario|lembrete|alarme|horario|consulta|amanha|semana)\b/.test(t)) return 'agenda';
  if (/\b(whatsapp|mensagem|email|gmail|ligar|contato|telefone|enviar|mandar)\b/.test(t)) return 'comunicacao';
  if (/\b(medic|hospital|clinica|exame|remedio|alergia|pediatra|dentista|saude|treino)\b/.test(t)) return 'saude';
  if (/\b(vm|oracle|pm2|servidor|codigo|src|bug|erro|patch|sandbox|github|drive|notion|agente|subagente|memoria|rag|banco)\b/.test(t)) return 'sistema';
  return 'geral';
}

export function sanitizeForTraining(raw: string): string {
  return String(raw || '')
    .replace(/\b(gsk_[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,}|AQ\.[A-Za-z0-9._-]{16,})\b/g, '[API_KEY_REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{16,}/gi, 'Bearer [TOKEN_REDACTED]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF_REDACTED]')
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[CNPJ_REDACTED]')
    .replace(/\+?55\s*\(?\d{2}\)?\s*9?\d{4}[-\s]?\d{4}/g, '[PHONE_REDACTED]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL_REDACTED]');
}

function isSensitiveOrTrivial(prompt: string, response: string): boolean {
  const p = String(prompt || '').trim();
  const r = String(response || '').trim();
  if (p.length < 6 || r.length < 8) return true;
  if (/^\[ALERTA/i.test(p) || /^\[ALERTA/i.test(r)) return true;
  if (/^(oi|ol[aá]|bom dia|boa tarde|boa noite|ok|blz|valeu|obrigad[oa]|tudo bem)[!.\s]*$/i.test(p)) return true;
  if (/\b(senha|password|token|chave\s+de\s+api|api[_\s-]?key|pin\s+do\s+banco|c[oó]digo\s+de\s+acesso)\b/i.test(p)) return true;
  if (/falha no processamento|excedeu 65 segundos|erro de comunica/i.test(r)) return true;
  return false;
}

export async function recordTrainingTurn(params: {
  sessionId: string;
  userPrompt: string;
  assistantResponse: string;
  executedTools?: string[];
  agentSlug?: string;
  rotaCompleta?: string;
}): Promise<void> {
  try {
    await ensureTrainingTables();
    const prompt = String(params.userPrompt || '').trim();
    const response = String(params.assistantResponse || '').trim();
    if (!prompt || !response) return;

    const trainable = !isSensitiveOrTrivial(prompt, response);
    const domain = inferDomainFromText(`${prompt} ${params.agentSlug || ''}`);
    const tools = Array.isArray(params.executedTools) ? Array.from(new Set(params.executedTools)) : [];

    // Se o usuário corrigiu o turno anterior, vincula a resposta anterior como rejected_response (par DPO automático)
    const isCorrection = /\b(n[aã]o era isso|errou|errado|corrigindo|n[aã]o fa[cç]a assim|n[aã]o me chame|prefiro que voc[eê]|agente errado|fez errado|na verdade)\b/i.test(prompt);
    let rejectedPrev: string | null = null;

    if (isCorrection && trainable) {
      const prevRes = await pool.query(
        `SELECT id, assistant_response FROM training_dataset_pairs
         WHERE session_id = $1 AND created_at >= NOW() - INTERVAL '10 minutes'
         ORDER BY id DESC LIMIT 1;`,
        [params.sessionId]
      ).catch(() => ({ rows: [] as any[] }));

      if (prevRes.rows.length > 0) {
        rejectedPrev = String(prevRes.rows[0].assistant_response || '').slice(0, 4000);
        await pool.query(
          `UPDATE training_dataset_pairs
           SET quality_score = -1, feedback_type = 'rejected', trainable = FALSE
           WHERE id = $1;`,
          [prevRes.rows[0].id]
        ).catch(() => {});
      }
    }

    await pool.query(
      `INSERT INTO training_dataset_pairs
        (session_id, domain, user_prompt, assistant_response, rejected_response, executed_tools, agent_slug, rota_completa, quality_score, feedback_type, trainable)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11);`,
      [
        params.sessionId,
        domain,
        prompt.slice(0, 6000),
        response.slice(0, 8000),
        rejectedPrev,
        JSON.stringify(tools),
        String(params.agentSlug || 'jarvis_core').slice(0, 120),
        String(params.rotaCompleta || '').slice(0, 500),
        rejectedPrev ? 1 : 0,
        rejectedPrev ? 'corrected' : 'neutral',
        trainable
      ]
    );
  } catch {}
}

export async function saveExplicitFeedback(params: {
  pairId?: number;
  sessionId?: string;
  rating: 'up' | 'down';
  correctedResponse?: string;
}) {
  await ensureTrainingTables();
  let targetId = params.pairId ? Number(params.pairId) : 0;
  if (!targetId && params.sessionId) {
    const r = await pool.query(
      `SELECT id FROM training_dataset_pairs WHERE session_id = $1 ORDER BY id DESC LIMIT 1;`,
      [params.sessionId]
    );
    targetId = Number(r.rows[0]?.id || 0);
  }
  if (!targetId) return { success: false, error: 'Nenhum turno encontrado para avaliar.' };

  if (params.rating === 'up') {
    await pool.query(
      `UPDATE training_dataset_pairs SET quality_score = 1, feedback_type = 'chosen', trainable = TRUE WHERE id = $1;`,
      [targetId]
    );
    return { success: true, id: targetId, feedback_type: 'chosen' };
  }

  const corr = String(params.correctedResponse || '').trim();
  if (corr) {
    await pool.query(
      `UPDATE training_dataset_pairs
       SET rejected_response = assistant_response,
           assistant_response = $2,
           quality_score = 1,
           feedback_type = 'dpo_pair',
           trainable = TRUE
       WHERE id = $1;`,
      [targetId, corr]
    );
    return { success: true, id: targetId, feedback_type: 'dpo_pair' };
  }

  await pool.query(
    `UPDATE training_dataset_pairs SET quality_score = -1, feedback_type = 'rejected', trainable = FALSE WHERE id = $1;`,
    [targetId]
  );
  return { success: true, id: targetId, feedback_type: 'rejected' };
}

export function listKnowledgeVaultFiles(): Array<{ category: string; fileName: string; relativePath: string; sizeBytes: number; updatedAt: string }> {
  const items: Array<{ category: string; fileName: string; relativePath: string; sizeBytes: number; updatedAt: string }> = [];
  if (!fs.existsSync(KNOWLEDGE_VAULT_DIR)) return items;
  for (const cat of fs.readdirSync(KNOWLEDGE_VAULT_DIR)) {
    const catDir = path.join(KNOWLEDGE_VAULT_DIR, cat);
    if (!fs.statSync(catDir).isDirectory()) continue;
    for (const fname of fs.readdirSync(catDir)) {
      const fp = path.join(catDir, fname);
      const st = fs.statSync(fp);
      if (!st.isFile()) continue;
      items.push({
        category: cat,
        fileName: fname,
        relativePath: `${cat}/${fname}`,
        sizeBytes: st.size,
        updatedAt: st.mtime.toISOString()
      });
    }
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getTrainingDatasetStats() {
  await ensureTrainingTables();
  const [pairsRes, dpoRes, archRes, nodesRes, edgesRes, condRes, ragRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE trainable = TRUE)::int AS trainable FROM training_dataset_pairs;`).catch(() => ({ rows: [{ total: 0, trainable: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM training_dataset_pairs WHERE rejected_response IS NOT NULL AND trainable = TRUE;`).catch(() => ({ rows: [{ total: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM jarvis_chat_archive;`).catch(() => ({ rows: [{ total: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM knowledge_nodes;`).catch(() => ({ rows: [{ total: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM knowledge_edges;`).catch(() => ({ rows: [{ total: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM jarvis_conduct_lessons WHERE is_active = TRUE;`).catch(() => ({ rows: [{ total: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM vector_documents WHERE COALESCE(category,'') <> 'contatos';`).catch(() => ({ rows: [{ total: 0 }] }))
  ]);
  const vaultFiles = listKnowledgeVaultFiles();
  return {
    sft_pairs_total: pairsRes.rows[0]?.total || 0,
    sft_pairs_trainable: pairsRes.rows[0]?.trainable || 0,
    dpo_pairs_ready: dpoRes.rows[0]?.total || 0,
    chat_archive_messages: archRes.rows[0]?.total || 0,
    knowledge_graph_nodes: nodesRes.rows[0]?.total || 0,
    knowledge_graph_edges: edgesRes.rows[0]?.total || 0,
    conduct_lessons_active: condRes.rows[0]?.total || 0,
    rag_chunks_total: ragRes.rows[0]?.total || 0,
    vault_files_count: vaultFiles.length
  };
}

// Empacotador ZIP nativo (sem dependências externas, UTF-8 + Deflate)
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const comp = zlib.deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(entry.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    centralParts.push(cd, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export async function buildTrainingDatasetZip(includeRawFiles = false): Promise<{ buffer: Buffer; fileName: string; stats: any }> {
  await ensureTrainingTables();
  const [sftRes, dpoRes, conductRes, graphRes, archiveRes, ragRes] = await Promise.all([
    pool.query(`SELECT domain, user_prompt, assistant_response, executed_tools, agent_slug, quality_score, created_at FROM training_dataset_pairs WHERE trainable = TRUE ORDER BY id ASC LIMIT 50000;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT domain, user_prompt, assistant_response, rejected_response, created_at FROM training_dataset_pairs WHERE trainable = TRUE AND rejected_response IS NOT NULL ORDER BY id ASC LIMIT 20000;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT outcome_type, domain, trigger_context, conduct_rule, hit_count FROM jarvis_conduct_lessons WHERE is_active = TRUE ORDER BY hit_count DESC;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT e.relation, e.weight, s.label AS source, s.entity_type AS source_type, s.properties AS source_props, t.label AS target, t.entity_type AS target_type, t.properties AS target_props FROM knowledge_edges e JOIN knowledge_nodes s ON s.entity_key = e.source_key JOIN knowledge_nodes t ON t.entity_key = e.target_key ORDER BY e.weight DESC;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT session_id, role, content, original_created_at FROM jarvis_chat_archive ORDER BY id ASC LIMIT 100000;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT title, category, content, metadata, created_at FROM vector_documents WHERE COALESCE(category,'') <> 'contatos' ORDER BY id ASC LIMIT 25000;`).catch(() => ({ rows: [] as any[] }))
  ]);

  const sftLines = sftRes.rows.map((r: any) => JSON.stringify({
    domain: r.domain,
    agent: r.agent_slug,
    tools: r.executed_tools || [],
    quality: r.quality_score,
    messages: [
      { role: 'system', content: `Você é o JARVIS atuando no domínio ${r.domain}.` },
      { role: 'user', content: sanitizeForTraining(r.user_prompt) },
      { role: 'assistant', content: sanitizeForTraining(r.assistant_response) }
    ]
  }));

  const dpoLines: string[] = dpoRes.rows.map((r: any) => JSON.stringify({
    source: 'conversation_correction',
    domain: r.domain,
    prompt: sanitizeForTraining(r.user_prompt),
    chosen: sanitizeForTraining(r.assistant_response),
    rejected: sanitizeForTraining(r.rejected_response)
  }));

  for (const c of conductRes.rows) {
    dpoLines.push(JSON.stringify({
      source: 'conduct_lesson',
      outcome_type: c.outcome_type,
      domain: c.domain,
      hit_count: c.hit_count,
      trigger_context: sanitizeForTraining(c.trigger_context || ''),
      rule: sanitizeForTraining(c.conduct_rule)
    }));
  }

  const graphLines = graphRes.rows.map((g: any) => JSON.stringify({
    source: g.source,
    source_type: g.source_type,
    relation: g.relation,
    target: g.target,
    target_type: g.target_type,
    weight: Number(g.weight || 1),
    text: `${g.source} (${g.source_type}) --[${g.relation}]--> ${g.target} (${g.target_type})`
  }));

  const archiveLines = archiveRes.rows.map((a: any) => JSON.stringify({
    session_id: a.session_id,
    role: a.role,
    content: sanitizeForTraining(a.content),
    created_at: a.original_created_at
  }));

  const ragLines = ragRes.rows.map((d: any) => JSON.stringify({
    title: d.title,
    category: d.category,
    content: sanitizeForTraining(d.content),
    fileName: d.metadata?.fileName || null,
    section: d.metadata?.section || null
  }));

  const stats = await getTrainingDatasetStats();
  const entries: Array<{ name: string; data: Buffer }> = [
    { name: 'README_DATASET.json', data: Buffer.from(JSON.stringify({ exported_at: new Date().toISOString(), sanitized: true, stats }, null, 2), 'utf8') },
    { name: 'sft_conversations.jsonl', data: Buffer.from(sftLines.join('\n'), 'utf8') },
    { name: 'dpo_preferences.jsonl', data: Buffer.from(dpoLines.join('\n'), 'utf8') },
    { name: 'knowledge_graph.jsonl', data: Buffer.from(graphLines.join('\n'), 'utf8') },
    { name: 'rag_knowledge.jsonl', data: Buffer.from(ragLines.join('\n'), 'utf8') },
    { name: 'chat_archive_raw.jsonl', data: Buffer.from(archiveLines.join('\n'), 'utf8') }
  ];

  // Inclui textos limpos (.clean.md, sem overlap) do Cofre Físico — e originais se includeRawFiles=true
  for (const vf of listKnowledgeVaultFiles()) {
    if (!includeRawFiles && !vf.fileName.endsWith('.clean.md')) continue;
    const fp = path.join(KNOWLEDGE_VAULT_DIR, vf.relativePath);
    try {
      const data = fs.readFileSync(fp);
      if (data.length <= 20 * 1024 * 1024) {
        entries.push({ name: `corpus_vault/${vf.relativePath}`, data });
      }
    } catch {}
  }

  const stamp = new Date().toISOString().slice(0, 10);
  return {
    buffer: createZipBuffer(entries),
    fileName: `jarvis-training-dataset-${stamp}.zip`,
    stats
  };
}
