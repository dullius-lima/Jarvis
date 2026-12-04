import fs from 'fs';
import path from 'path';
import { pool } from '../config/database.js';
import { ingestDocumentToRag } from './ragService.js';

const SNAP_DIR = path.resolve(process.cwd(), 'data', 'vision_snapshots');
let started = false;

export async function runMemoryJanitor() {
  const s = { shortDel: 0, expDel: 0, promoted: 0, graphMerged: 0, photosDel: 0 };
  const r1 = await pool.query(`DELETE FROM jarvis_chat_memory WHERE session_id LIKE 'sess_%' AND session_id <> 'sess_main_admin' AND session_id IN (SELECT session_id FROM jarvis_chat_memory GROUP BY session_id HAVING MAX(created_at) < NOW() - INTERVAL '48 hours' AND COUNT(*) <= 4);`).catch(() => ({ rowCount: 0 }));
  s.shortDel = r1.rowCount || 0;
  await pool.query(`DELETE FROM jarvis_chat_memory WHERE role = 'system';`).catch(() => {});
  await pool.query(`DELETE FROM jarvis_chat_memory WHERE id NOT IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY id DESC) AS rn FROM jarvis_chat_memory) sub WHERE rn <= 60);`).catch(() => {});
  await pool.query(`DELETE FROM specialist_context_memory WHERE created_at < NOW() - INTERVAL '48 hours';`).catch(() => {});
  const r2 = await pool.query(`DELETE FROM jarvis_episodic_memory WHERE expires_at IS NOT NULL AND expires_at <= NOW();`).catch(() => ({ rowCount: 0 }));
  s.expDel = r2.rowCount || 0;
  const cand = await pool.query(`SELECT id, titulo, conteudo FROM jarvis_episodic_memory WHERE COALESCE(mention_count,1) >= 5 AND categoria IN ('habito','projeto') AND COALESCE(metadata->>'promoted','false') <> 'true' LIMIT 10;`).catch(() => ({ rows: [] as any[] }));
  for (const c of cand.rows) {
    await ingestDocumentToRag(`[${c.titulo}] ${c.conteudo}`, { title: c.titulo, category: 'permanente', source: 'auto_janitor', episodic_id: c.id }).catch(() => {});
    await pool.query(`UPDATE jarvis_episodic_memory SET metadata = COALESCE(metadata,'{}'::jsonb) || '{"promoted":true}'::jsonb WHERE id = $1;`, [c.id]).catch(() => {});
    s.promoted++;
  }
  await pool.query(`UPDATE knowledge_nodes t SET properties = COALESCE(s.properties,'{}'::jsonb) || COALESCE(t.properties,'{}'::jsonb), updated_at=NOW() FROM knowledge_edges e JOIN knowledge_nodes s ON s.entity_key=e.source_key WHERE e.relation='nomeada_como' AND e.target_key=t.entity_key;`).catch(() => {});
  const g = await pool.query(`DELETE FROM knowledge_nodes WHERE entity_key IN (SELECT source_key FROM knowledge_edges WHERE relation='nomeada_como');`).catch(() => ({ rowCount: 0 }));
  s.graphMerged = g.rowCount || 0;
  try {
    if (fs.existsSync(SNAP_DIR)) {
      const cut = Date.now() - 86400000;
      for (const f of fs.readdirSync(SNAP_DIR)) {
        if (!/\.(jpg|jpeg|png|webp)$/i.test(f)) continue;
        const fp = path.join(SNAP_DIR, f);
        if (fs.statSync(fp).mtimeMs < cut) { fs.unlinkSync(fp); s.photosDel++; }
      }
    }
  } catch {}
  await pool.query(`UPDATE vision_learning_queue SET snapshot_path='' WHERE snapshot_path<>'' AND created_at < NOW() - INTERVAL '24 hours';`).catch(() => {});
  return { success: true, ranAt: new Date().toISOString(), ...s };
}

export function startMemoryJanitorScheduler() {
  if (started) return;
  started = true;
  setTimeout(() => { runMemoryJanitor().catch(() => {}); }, 15000);
  setInterval(() => { runMemoryJanitor().catch(() => {}); }, 3600000);
}
