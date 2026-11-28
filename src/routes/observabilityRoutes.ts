import { Router, Request, Response } from 'express';
import { pool } from '../config/database.js';
import { checkDeltaState, ensureDeltaSchema } from '../services/deltaWatcherService.js';

const router = Router();

// 1. Vigilante por Delta / Diff
router.post('/delta-watch/check', async (req: Request, res: Response) => {
  try {
    const out = await checkDeltaState(req.body);
    return res.status(out.success ? 200 : 400).json(out);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/delta-watch', async (_req: Request, res: Response) => {
  try {
    await ensureDeltaSchema();
    const q = await pool.query('SELECT * FROM state_snapshots ORDER BY last_checked_at DESC;');
    return res.json({ success: true, data: q.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Inspeção e Limpeza do Grafo de Conhecimento Relacional
router.get('/knowledge-graph', async (_req: Request, res: Response) => {
  try {
    const nodes = await pool.query('SELECT * FROM knowledge_nodes ORDER BY mention_count DESC LIMIT 100;').catch(() => ({ rows: [] }));
    const edges = await pool.query('SELECT * FROM knowledge_edges ORDER BY id DESC LIMIT 150;').catch(() => ({ rows: [] }));
    return res.json({ success: true, nodes: nodes.rows, edges: edges.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/knowledge-graph/node/:key', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim();
    await pool.query('DELETE FROM knowledge_edges WHERE source_key = $1 OR target_key = $1;', [key]).catch(() => {});
    await pool.query('DELETE FROM knowledge_nodes WHERE entity_key = $1;', [key]).catch(() => {});
    return res.json({ success: true, removed: key });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Inspeção e Limpeza do Cache Semântico de Rotas
router.get('/route-cache', async (_req: Request, res: Response) => {
  try {
    const q = await pool.query('SELECT * FROM semantic_route_cache ORDER BY hit_count DESC LIMIT 100;').catch(() => ({ rows: [] }));
    return res.json({ success: true, data: q.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/route-cache', async (_req: Request, res: Response) => {
  try {
    await pool.query('TRUNCATE TABLE semantic_route_cache;').catch(() => {});
    return res.json({ success: true, message: 'Cache semântico limpo.' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Rollback de Prompt em 1 Clique
router.post('/prompt-rollback/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const vRes = await pool.query('SELECT * FROM prompt_versions WHERE id = $1;', [id]);
    if (vRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Versão não encontrada.' });
    }
    const ver = vRes.rows[0];
    if (ver.target_slug === 'jarvis_core') {
      await pool.query(
        `UPDATE system_configs
         SET value = jsonb_set(value::jsonb, '{system_prompt}', to_jsonb($1::text)), updated_at = NOW()
         WHERE key = 'brain_llm_config';`,
        [ver.system_prompt]
      );
    } else {
      await pool.query(
        'UPDATE ai_agents SET system_prompt = $1, updated_at = NOW() WHERE slug = $2;',
        [ver.system_prompt, ver.target_slug]
      );
    }
    return res.json({ success: true, restored_slug: ver.target_slug, version_id: id });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Resumo FinOps (Latência e Execuções nos últimos 7 dias)
router.get('/finops', async (_req: Request, res: Response) => {
  try {
    const q = await pool.query(`
      SELECT
        agent_name,
        COUNT(*)::int AS total_runs,
        ROUND(AVG(COALESCE(execution_time_ms, 0)))::int AS avg_ms,
        SUM(CASE WHEN response_payload::text ILIKE '%error%' THEN 1 ELSE 0 END)::int AS errors
      FROM agent_audit_logs
      WHERE created_at >= NOW() - INTERVAL '7 days'
      GROUP BY agent_name
      ORDER BY total_runs DESC;
    `);
    return res.json({ success: true, data: q.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
