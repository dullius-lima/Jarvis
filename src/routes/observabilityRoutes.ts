import { getProvidersHealth } from '../services/orchestrator/resilientLlmRouter.js';
import { ensurePersonalAssistantSchema, isDrivingModeActive } from '../services/personalAssistantService.js';
import { runHackerAgent } from '../services/agents/hackerAgent.js';
import { aprovarEAplicarPropostaHacker, rejeitarPropostaHacker } from '../services/agents/hackerProposalExecutor.js';
import { getSandboxStatus } from '../services/agents/sandboxRunnerService.js';
import { getCentralBrainConfig } from '../services/orchestrator/brainConfigAndUtils.js';
import { callOpenAICompatibleLLM } from '../services/orchestrator/motorInferencaLLM.js';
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


// 6. Painel Mission Control (Pipeline, Acertos/Erros e Ações do Agente Hacker)
router.get('/mission-control', async (_req: Request, res: Response) => {
  try {
    const [auditRes, errRes, ledgerRes, lessonsRes, propRes] = await Promise.all([
      pool.query(
        `SELECT id, session_id, agent_name, action_payload, response_payload, execution_time_ms, created_at
         FROM agent_audit_logs ORDER BY id DESC LIMIT 25;`
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT id, source_node, source_slug, severity, error_message, supervisor_diagnosis, created_at
         FROM error_trigger_logs ORDER BY id DESC LIMIT 20;`
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT id, error_signature, source_agent, category, summary, occurrences, status, last_seen_at
         FROM hacker_error_ledger ORDER BY CASE WHEN status='OPEN' THEN 0 ELSE 1 END, last_seen_at DESC LIMIT 20;`
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT id, outcome_type, domain, trigger_context, conduct_rule, hit_count, updated_at
         FROM jarvis_conduct_lessons WHERE is_active = TRUE ORDER BY updated_at DESC LIMIT 20;`
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT id, execution_id, agent_slug, agent_name, approval_prompt, input_payload, proposed_output, status, decided_by, created_at
         FROM workflow_wait_states WHERE trigger_source LIKE 'hacker_%'
         ORDER BY CASE WHEN status='WAITING' THEN 0 ELSE 1 END, created_at DESC LIMIT 15;`
      ).catch(() => ({ rows: [] as any[] }))
    ]);

    const pipelineRuns = auditRes.rows.map((r: any) => {
      const act = typeof r.action_payload === 'string' ? (() => { try { return JSON.parse(r.action_payload); } catch { return {}; } })() : (r.action_payload || {});
      const resp = typeof r.response_payload === 'string' ? (() => { try { return JSON.parse(r.response_payload); } catch { return {}; } })() : (r.response_payload || {});
      const respText = String(resp.response || resp.output || '').trim();
      const traceArr = Array.isArray(resp.executionTrace) ? resp.executionTrace : [];
      const failedStep = traceArr.find((st: any) => st?.status === 'error');
      const hasFatalError =
        resp.success === false ||
        resp.triggeredSuccess === false ||
        Boolean(resp.error) ||
        !respText ||
        /^(?:⚠️\s*)?(?:Falha no processamento|Erro de comunicação|O sistema não retornou|O processamento excedeu)/i.test(respText) ||
        /\[CONTRATO_FALHA_REAL\]|HTTP\s*(?:400|401|403|404|500|502|503|504)\b|ECONNREFUSED|ReferenceError|TypeError|SyntaxError/i.test(respText);
      const baseRoute = String(resp.rotaCompleta || resp.rota_completa || `JARVIS -> ${r.agent_name || 'Core'}`);
      return {
        id: r.id,
        agentName: r.agent_name || 'JARVIS',
        prompt: String(act.prompt || act.input?.prompt || act.input?.query || '').slice(0, 220),
        response: respText.slice(0, 260),
        rotaCompleta: failedStep ? `${baseRoute} (⚠️ falha em ${failedStep.name || failedStep.slug})` : baseRoute,
        executionTrace: traceArr,
        executionTimeMs: Number(r.execution_time_ms || 0),
        status: hasFatalError || Boolean(failedStep) ? 'error' : 'ok',
        createdAt: r.created_at
      };
    });

    const okCount = pipelineRuns.filter((p) => p.status === 'ok').length;
    const errCount = pipelineRuns.filter((p) => p.status === 'error').length;

    return res.json({
      success: true,
      summary: {
        okRuns: okCount,
        errorRuns: errCount,
        openLedger: ledgerRes.rows.filter((x: any) => x.status === 'OPEN').length,
        waitingProposals: propRes.rows.filter((x: any) => x.status === 'WAITING').length,
        sandbox: getSandboxStatus()
      },
      pipelineRuns,
      errorLogs: errRes.rows,
      errorLedger: ledgerRes.rows,
      conductLessons: lessonsRes.rows,
      hackerProposals: propRes.rows
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Disparar Agente Hacker Sênior no Sandbox sobre um erro específico
router.post('/hacker/repair', async (req: Request, res: Response) => {
  try {
    const { mode = 'auto_repair_sandbox', target_slug, target_path, custom_instruction } = req.body || {};
    const cfg = await getCentralBrainConfig();
    const helper = async (sys: string, usr: string) => {
      const out: any = await callOpenAICompatibleLLM({
        provider: cfg.provider, model: cfg.model, apiKey: cfg.api_key, baseUrl: cfg.base_url,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: usr }],
        temperature: 0.1
      });
      return String(out?.choices?.[0]?.message?.content || '').trim();
    };
    const result = await runHackerAgent(
      { mode, target_slug, target_path, custom_instruction, limit_logs: 25 },
      helper
    );
    return res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Aprovar ou Rejeitar Proposta do Agente Hacker direto da Barra Lateral
router.post('/hacker/proposals/:id/decision', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const action = String(req.body?.action || '').toLowerCase();
    const notes = String(req.body?.notes || '').trim();
    if (action === 'approve') {
      const out = await aprovarEAplicarPropostaHacker(id, notes, 'Matheus-MissionControl');
      return res.status(out.success ? 200 : 400).json(out);
    }
    if (action === 'reject') {
      const out = await rejeitarPropostaHacker(id, notes, 'Matheus-MissionControl');
      return res.status(out.success ? 200 : 400).json(out);
    }
    return res.status(400).json({ success: false, error: 'Use action="approve" ou "reject".' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});


// 9. Painel Consolidado de Performance Multi-LLM, Cache Semântico e Gastos Pessoais
router.get('/performance', async (_req: Request, res: Response) => {
  try {
    await ensurePersonalAssistantSchema().catch(() => {});
    const [cfg, agentsPerf, cacheStats, zeroTokenRes, expSummaryRes, expRecentRes] = await Promise.all([
      getCentralBrainConfig().catch(() => ({ provider: 'deepseek', model: 'deepseek-chat' } as any)),
      pool.query(`
        SELECT
          COALESCE(agent_name, 'JARVIS') AS agent_name,
          COUNT(*)::int AS runs,
          ROUND(AVG(COALESCE(execution_time_ms, 0)))::int AS avg_ms,
          MAX(COALESCE(execution_time_ms, 0))::int AS max_ms,
          SUM(CASE WHEN response_payload::text ILIKE '%"status":"error"%' OR response_payload::text ILIKE '%Falha no processamento%' THEN 1 ELSE 0 END)::int AS errors
        FROM agent_audit_logs
        WHERE created_at >= NOW() - INTERVAL '7 days'
        GROUP BY 1
        ORDER BY runs DESC
        LIMIT 20;
      `).catch(() => ({ rows: [] as any[] })),
      pool.query(`
        SELECT COUNT(*)::int AS total_routes, COALESCE(SUM(hit_count), 0)::int AS total_hits
        FROM semantic_route_cache;
      `).catch(() => ({ rows: [{ total_routes: 0, total_hits: 0 }] })),
      pool.query(`
        SELECT
          COUNT(*)::int AS total_7d,
          SUM(CASE WHEN agent_name ILIKE '%Cache Semântico%' OR agent_name ILIKE '%0-Tokens%' OR agent_name ILIKE '%Instantâneo%' OR agent_name ILIKE '%Gestor de Gastos%' OR agent_name ILIKE '%Modo Condução%' THEN 1 ELSE 0 END)::int AS fast_zero_token,
          ROUND(AVG(COALESCE(execution_time_ms, 0)))::int AS global_avg_ms
        FROM agent_audit_logs
        WHERE created_at >= NOW() - INTERVAL '7 days';
      `).catch(() => ({ rows: [{ total_7d: 0, fast_zero_token: 0, global_avg_ms: 0 }] })),
      pool.query(`
        SELECT category, COUNT(*)::int AS qtd, SUM(amount)::numeric AS total
        FROM personal_expenses
        WHERE date_trunc('month', expense_date) = date_trunc('month', (NOW() AT TIME ZONE 'America/Campo_Grande')::date)
        GROUP BY category
        ORDER BY total DESC;
      `).catch(() => ({ rows: [] as any[] })),
      pool.query(`
        SELECT id, amount, category, description, payment_method, speaker,
               TO_CHAR(expense_date, 'DD/MM/YYYY') AS date_br, created_at
        FROM personal_expenses
        ORDER BY expense_date DESC, id DESC
        LIMIT 25;
      `).catch(() => ({ rows: [] as any[] }))
    ]);

    const tot7d = Number(zeroTokenRes.rows[0]?.total_7d || 0);
    const fastZero = Number(zeroTokenRes.rows[0]?.fast_zero_token || 0);
    const totalMonthExpenses = expSummaryRes.rows.reduce((acc: number, r: any) => acc + Number(r.total || 0), 0);

    return res.json({
      success: true,
      llm: {
        activeProvider: cfg?.provider || 'deepseek',
        activeModel: cfg?.model || 'deepseek-chat',
        providersHealth: getProvidersHealth()
      },
      kpis: {
        totalRuns7d: tot7d,
        fastZeroTokenRuns: fastZero,
        zeroTokenPct: tot7d > 0 ? Math.round((fastZero / tot7d) * 100) : 0,
        globalAvgMs: Number(zeroTokenRes.rows[0]?.global_avg_ms || 0),
        semanticCacheRoutes: Number(cacheStats.rows[0]?.total_routes || 0),
        semanticCacheHits: Number(cacheStats.rows[0]?.total_hits || 0),
        drivingModeActive: isDrivingModeActive('sess_main_admin')
      },
      agentsPerformance: agentsPerf.rows,
      expenses: {
        monthTotal: Number(totalMonthExpenses.toFixed(2)),
        byCategory: expSummaryRes.rows.map((r: any) => ({
          category: r.category,
          qtd: Number(r.qtd || 0),
          total: Number(r.total || 0)
        })),
        recent: expRecentRes.rows.map((r: any) => ({
          ...r,
          amount: Number(r.amount || 0)
        }))
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao carregar performance.' });
  }
});

router.delete('/expenses/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: 'ID inválido.' });
    await pool.query('DELETE FROM personal_expenses WHERE id = $1;', [id]);
    return res.json({ success: true, deletedId: id });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

export default router;


