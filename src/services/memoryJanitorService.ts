import fs from 'fs';
import path from 'path';
import { pool, isPgVectorAvailable } from '../config/database.js';
import { ingestDocumentToRag, generateEmbeddingDetailed } from './ragService.js';
import { ensureTrainingTables } from './trainingDatasetService.js';
import { maybeRefreshSessionSummary } from './organicMemoryService.js';

const SNAP_DIRS = [
  path.resolve(process.cwd(), 'data', 'vision_snapshots'),
  path.resolve(process.cwd(), 'uploads', 'vision'),
  '/tmp/jarvis_vision'
];

const CORE_SESSIONS = ['sess_main_admin', 'main_neural_session', 'android-always-on'];

let started = false;

export async function runMemoryJanitor() {
  const s = {
    shortDel: 0,
    longSessionTrimmed: 0,
    specCtxDel: 0,
    expDel: 0,
    promoted: 0,
    graphMerged: 0,
    photosDel: 0,
    archiveVec: 0
  };

  await ensureTrainingTables().catch(() => {});

  // 1. Arquivo Frio antes da limpeza de sessões voláteis (> 48h)
  await pool
    .query(`
      INSERT INTO jarvis_chat_archive (original_id, session_id, role, content, original_created_at)
      SELECT id, session_id, role, content, created_at
      FROM jarvis_chat_memory
      WHERE session_id LIKE 'sess_%'
        AND session_id <> ALL($1)
        AND created_at < NOW() - INTERVAL '48 hours'
      ON CONFLICT (original_id) DO NOTHING;
    `, [CORE_SESSIONS])
    .catch(() => {});

  const r1 = await pool
    .query(`
      DELETE FROM jarvis_chat_memory
      WHERE session_id LIKE 'sess_%'
        AND session_id <> ALL($1)
        AND created_at < NOW() - INTERVAL '48 hours';
    `, [CORE_SESSIONS])
    .catch(() => ({ rowCount: 0 }));
  s.shortDel = r1.rowCount || 0;

  // Compacta resumo rolante de todas as sessões principais ANTES de podar > 120 msgs
  for (const sid of CORE_SESSIONS) {
    await maybeRefreshSessionSummary(sid, undefined, true).catch(() => {});
  }

  // Poda isolada por sessão (PARTITION BY session_id: uma sessão nunca apaga a outra)
  await pool
    .query(`
      WITH ranked AS (
        SELECT id, session_id, role, content, created_at,
               ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY id DESC) AS rn
        FROM jarvis_chat_memory
        WHERE session_id = ANY($1)
      )
      INSERT INTO jarvis_chat_archive (original_id, session_id, role, content, original_created_at)
      SELECT id, session_id, role, content, created_at
      FROM ranked WHERE rn > 120
      ON CONFLICT (original_id) DO NOTHING;
    `, [CORE_SESSIONS])
    .catch(() => {});

  const rTrim = await pool
    .query(`
      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY id DESC) AS rn
        FROM jarvis_chat_memory
        WHERE session_id = ANY($1)
      )
      DELETE FROM jarvis_chat_memory
      WHERE id IN (SELECT id FROM ranked WHERE rn > 120);
    `, [CORE_SESSIONS])
    .catch(() => ({ rowCount: 0 }));
  s.longSessionTrimmed = rTrim.rowCount || 0;

  // Expurgo de contexto técnico temporário de especialistas (> 48h)
  const rSpec = await pool
    .query(`DELETE FROM specialist_context_memory WHERE created_at < NOW() - INTERVAL '48 hours';`)
    .catch(() => ({ rowCount: 0 }));
  s.specCtxDel = rSpec.rowCount || 0;

  // 2. Expurgo físico de Médio Prazo vencido
  const r2 = await pool
    .query(`DELETE FROM jarvis_episodic_memory WHERE expires_at IS NOT NULL AND expires_at <= NOW();`)
    .catch(() => ({ rowCount: 0 }));
  s.expDel = r2.rowCount || 0;

  // 3. Auto-promoção para o RAG com embedding vetorial real (mention_count >= 5)
  const cand = await pool
    .query(`
      SELECT id, titulo, conteudo
      FROM jarvis_episodic_memory
      WHERE COALESCE(mention_count, 1) >= 5
        AND categoria IN ('habito', 'projeto')
        AND COALESCE(metadata->>'declined', 'false') <> 'true'
        AND COALESCE(metadata->>'promoted', 'false') <> 'true'
        AND (expires_at IS NULL OR expires_at > NOW())
      LIMIT 15;
    `)
    .catch(() => ({ rows: [] as any[] }));

  for (const c of cand.rows) {
    await ingestDocumentToRag(`[${c.titulo}] ${c.conteudo}`, {
      title: c.titulo,
      category: 'permanente',
      source: 'auto_janitor',
      episodic_id: c.id
    }).catch(() => {});
    await pool
      .query(
        `UPDATE jarvis_episodic_memory
         SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"promoted":true}'::jsonb
         WHERE id = $1;`,
        [c.id]
      )
      .catch(() => {});
    s.promoted++;
  }

  // 4. Higiene e deduplicação do Grafo Relacional ('nomeada_como' + labels duplicados)
  await pool
    .query(`
      UPDATE knowledge_nodes t
      SET properties = COALESCE(s.properties, '{}'::jsonb) || COALESCE(t.properties, '{}'::jsonb),
          updated_at = NOW()
      FROM knowledge_edges e
      JOIN knowledge_nodes s ON s.entity_key = e.source_key
      WHERE e.relation = 'nomeada_como' AND e.target_key = t.entity_key;
    `)
    .catch(() => {});

  const g1 = await pool
    .query(`DELETE FROM knowledge_nodes WHERE entity_key IN (SELECT source_key FROM knowledge_edges WHERE relation = 'nomeada_como');`)
    .catch(() => ({ rowCount: 0 }));
  s.graphMerged += g1.rowCount || 0;

  const dups = await pool
    .query(`
      WITH ranked AS (
        SELECT entity_key,
               ROW_NUMBER() OVER (PARTITION BY LOWER(TRIM(label)) ORDER BY COALESCE(created_at, updated_at) ASC, id ASC) AS rn,
               FIRST_VALUE(entity_key) OVER (PARTITION BY LOWER(TRIM(label)) ORDER BY COALESCE(created_at, updated_at) ASC, id ASC) AS keep_key
        FROM knowledge_nodes
        WHERE label IS NOT NULL AND TRIM(label) <> ''
      )
      SELECT entity_key, keep_key FROM ranked WHERE rn > 1;
    `)
    .catch(() => ({ rows: [] as any[] }));

  for (const d of dups.rows) {
    await pool.query(`UPDATE knowledge_edges SET source_key = $1 WHERE source_key = $2 AND target_key <> $1;`, [d.keep_key, d.entity_key]).catch(() => {});
    await pool.query(`UPDATE knowledge_edges SET target_key = $1 WHERE target_key = $2 AND source_key <> $1;`, [d.keep_key, d.entity_key]).catch(() => {});
    await pool.query(`DELETE FROM knowledge_nodes WHERE entity_key = $1;`, [d.entity_key]).catch(() => {});
    s.graphMerged++;
  }

  // 5. Vetorização incremental leve do Arquivo Frio (até 12 falas substantivas por ciclo)
  const hasVec = await isPgVectorAvailable();
  if (hasVec) {
    const archPend = await pool
      .query(`
        SELECT id, content FROM jarvis_chat_archive
        WHERE embedding IS NULL
          AND role = 'user'
          AND LENGTH(TRIM(COALESCE(content, ''))) >= 25
          AND COALESCE(content, '') NOT LIKE '[ALERTA%'
        ORDER BY id DESC LIMIT 12;
      `)
      .catch(() => ({ rows: [] as any[] }));

    for (const a of archPend.rows) {
      const emb = await generateEmbeddingDetailed(String(a.content || ''), 'RETRIEVAL_DOCUMENT');
      if (emb.model === 'fnv1a_fallback' || emb.model === 'empty') break;
      await pool
        .query(`UPDATE jarvis_chat_archive SET embedding = $1::vector WHERE id = $2;`, [`[${emb.vector.join(',')}]`, a.id])
        .catch(() => {});
      s.archiveVec++;
      await new Promise((r) => setTimeout(r, 140));
    }
  }

  // 6. Expurgo de fotos temporárias (> 24h)
  const cut = Date.now() - 86400000;
  for (const dir of SNAP_DIRS) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!/\.(jpg|jpeg|png|webp)$/i.test(f)) continue;
        const fp = path.join(dir, f);
        if (fs.statSync(fp).isFile() && fs.statSync(fp).mtimeMs < cut) {
          fs.unlinkSync(fp);
          s.photosDel++;
        }
      }
    } catch {}
  }

  await pool
    .query(`UPDATE vision_learning_queue SET snapshot_path = '' WHERE snapshot_path <> '' AND created_at < NOW() - INTERVAL '24 hours';`)
    .catch(() => {});

  console.log('🌙 [Sono Cognitivo] Faxina concluída:', JSON.stringify(s));
  return { success: true, ranAt: new Date().toISOString(), ...s };
}

export function startMemoryJanitorScheduler() {
  if (started) return;
  started = true;
  setTimeout(() => {
    runMemoryJanitor().catch(() => {});
  }, 15000);
  setInterval(() => {
    runMemoryJanitor().catch(() => {});
  }, 3600000);
  console.log('🌙 [Sono Cognitivo] Agendador automático ativo (execução a cada 1h).');
}
