import { emitDevLog } from '../services/agents/devTerminalStream.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { generateCodingPlan } from '../services/agents/engineerPlannerService.js';
// src/routes/triggerRoutes.ts
import { Router, Request, Response } from 'express';
import { pool } from '../config/database.js';
import { dispatchErrorTrigger } from '../services/errorTriggerService.js';
import { executeScheduledAgent, matchesCronExpression } from '../services/scheduleTriggerService.js';

import { listarPropostasHacker, aprovarEAplicarPropostaHacker, rejeitarPropostaHacker } from '../services/agents/hackerProposalExecutor.js';

const execFileDevAsync = promisify(execFile);
const redactSecrets = (s: string) => String(s || '').replace(/(gsk_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,})/g, '[REDACTED]');
const router = Router();

// 1. Listar histórico recente do Schedule Trigger e do Error Trigger
router.get('/logs', async (_req: Request, res: Response) => {
  try {
    const [scheduleLogs, errorLogs] = await Promise.all([
      pool.query(`SELECT * FROM schedule_execution_logs ORDER BY created_at DESC LIMIT 25;`).catch(() => ({ rows: [] })),
      pool.query(`SELECT * FROM error_trigger_logs ORDER BY created_at DESC LIMIT 25;`).catch(() => ({ rows: [] }))
    ]);

    return res.status(200).json({
      success: true,
      scheduleLogs: scheduleLogs.rows,
      errorLogs: errorLogs.rows,
      data: {
        scheduleLogs: scheduleLogs.rows,
        errorLogs: errorLogs.rows
      }
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 2. Disparar um Agente Agendado agora (aceita ID numérico ou Slug em ambas as rotas)
async function handleRunScheduledAgentNow(req: Request, res: Response) {
  try {
    const identifier = req.params.id || req.params.slug;
    const agentRes = await pool.query(
      `SELECT * FROM ai_agents WHERE id::text = $1 OR slug = $1 LIMIT 1;`,
      [String(identifier)]
    );

    if (agentRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Agente não encontrado.' });
    }

    const agent = agentRes.rows[0];
    const result = await executeScheduledAgent(agent, true, req.body?.schedule_prompt || req.body?.prompt, req.body?.schedule_id || req.body?.scheduleId || req.body?.id);

    return res.status(200).json({
      success: true,
      message: `Rotina agendada de "${agent.name}" executada com sucesso!`,
      data: result
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}

router.post('/schedule/run-now/:id', handleRunScheduledAgentNow);
router.post('/schedule/:slug/run', handleRunScheduledAgentNow);

// 3. Simular um erro para testar o Error Trigger e o pulso de Cortisol no Cérebro 3D
router.post('/error/simulate', async (req: Request, res: Response) => {
  try {
    const {
      sourceNode = 'Simulador de Stress (Painel)',
      sourceSlug = 'finance_b3_agent',
      agentSlug,
      errorMessage = 'Timeout de conexão (504 Gateway Timeout) ao consultar endpoint externo.',
      severity = 'critical'
    } = req.body || {};

    const errorRecord = await dispatchErrorTrigger({
      sourceNode,
      sourceSlug: agentSlug || sourceSlug,
      errorMessage,
      severity,
      inputPayload: { testMode: true, triggeredBy: 'Matheus-Admin' }
    });

    return res.status(200).json({
      success: true,
      message: 'Error Trigger disparado! Verifique o diagnóstico do Supervisor e o pulso de Cortisol no Cérebro 3D.',
      data: errorRecord
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 4. Validar se uma expressão Cron é válida
router.post('/schedule/validate-cron', (req: Request, res: Response) => {
  const { cronExpression } = req.body || {};
  const parts = (cronExpression || '').trim().split(/\s+/);
  const isValidFormat = parts.length === 5;
  const matchesNow = isValidFormat ? matchesCronExpression(cronExpression, new Date()) : false;

  return res.status(200).json({
    success: true,
    isValidFormat,
    matchesCurrentMinute: matchesNow
  });
});


router.get('/hacker-proposals', async (req: Request, res: Response) => {
  try {
    const data = await listarPropostasHacker(String(req.query.status || 'WAITING'));
    return res.status(200).json(data);
  } catch (e: any) { return res.status(500).json({ success: false, error: e.message }); }
});

router.post('/hacker-proposals/:id/decision', async (req: Request, res: Response) => {
  try {
    const { decision, notes = '' } = req.body || {};
    const dec = String(decision || '').toUpperCase();
    const out = dec === 'APPROVED'
      ? await aprovarEAplicarPropostaHacker(req.params.id, String(notes), 'Matheus-Admin')
      : await rejeitarPropostaHacker(req.params.id, String(notes), 'Matheus-Admin');
    return res.status(200).json(out);
  } catch (e: any) { return res.status(500).json({ success: false, error: e.message }); }
});


router.post('/dev-terminal/git-push', async (_req: Request, res: Response) => {
  try {
    emitDevLog('cmd', 'GIT_PUSH', 'Sincronizando commits locais com origin/main...');
    const { stdout, stderr } = await execFileDevAsync('git', ['push', 'origin', 'main'], { cwd: process.cwd(), timeout: 30000 });
    const out = redactSecrets([stdout, stderr].filter(Boolean).join('\n').trim() || 'Push concluído (origin/main atualizado).');
    emitDevLog('success', 'GIT_PUSH', out);
    return res.status(200).json({ success: true, message: out });
  } catch (e: any) {
    const errTxt = redactSecrets([e?.stderr, e?.stdout, e?.message].filter(Boolean).join('\n').trim());
    emitDevLog('error', 'GIT_PUSH', errTxt);
    return res.status(500).json({ success: false, error: errTxt });
  }
});

router.get('/dev-terminal/sentinel', async (_req: Request, res: Response) => {
  try {
    const [ledgerRes, playRes] = await Promise.all([
      pool.query(`SELECT id, error_signature, source_agent, summary, occurrences, status, last_seen_at FROM hacker_error_ledger ORDER BY CASE status WHEN 'OPEN' THEN 0 WHEN 'MONITORING' THEN 1 ELSE 2 END, occurrences DESC LIMIT 12;`).catch(() => ({ rows: [] as any[] })),
      pool.query(`SELECT id, content, metadata FROM vector_documents WHERE metadata->>'category' = 'engineer_playbook' ORDER BY id DESC LIMIT 10;`).catch(() => ({ rows: [] as any[] }))
    ]);
    return res.status(200).json({ success: true, ledger: ledgerRes.rows, playbook: playRes.rows });
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }
});


router.post('/dev-terminal/plan', async (req: Request, res: Response) => {
  try {
    const { instruction, targetFiles = [] } = req.body || {};
    const cleanTargets = Array.isArray(targetFiles)
      ? targetFiles.map((f: any) => String(f || '').trim()).filter(Boolean)
      : String(targetFiles || '').split(',').map((x) => x.trim()).filter(Boolean);
    const out = await generateCodingPlan({ instruction: String(instruction || ''), targetFiles: cleanTargets });
    return res.status(out.success ? 200 : 400).json(out);
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/dev-terminal/playbook/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: 'ID inválido.' });
    await pool.query(`DELETE FROM vector_documents WHERE id = $1 AND metadata->>'category' = 'engineer_playbook';`, [id]);
    return res.status(200).json({ success: true, deletedId: id });
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

export const triggerRoutes = router;
export default router;