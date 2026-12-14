import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pool } from '../../config/database.js';
import { markWaitStateDecision } from '../waitApprovalService.js';
import { sanitizeToolName } from '../orchestrator/brainConfigAndUtils.js';
import { validateSafeSrcPatches, FilePatch } from './sandboxRunnerService.js';
import { emitDevLog } from './devTerminalStream.js';
import { recordEngineerPlaybookLesson } from './ideToolboxService.js';

const execFileAsync = promisify(execFile);

export type HackerProposalType = 'agent_prompt_patch' | 'create_or_update_agent' | 'create_or_update_tool' | 'jarvis_persona_rule' | 'source_code_patch';

async function findRec(idOrExec: string) {
  const clean = String(idOrExec || '').trim();
  if (!clean) return null;
  if (/^\d+$/.test(clean)) {
    const r = await pool.query(`SELECT * FROM workflow_wait_states WHERE id = $1 AND trigger_source LIKE 'hacker_%' LIMIT 1;`, [Number(clean)]);
    if (r.rows.length > 0) return r.rows[0];
  }
  const r2 = await pool.query(`SELECT * FROM workflow_wait_states WHERE (execution_id = $1 OR resume_token = $1) AND trigger_source LIKE 'hacker_%' LIMIT 1;`, [clean]);
  return r2.rows[0] || null;
}

function schedulePostDeploySentinel(proposalId: number, title: string, ledgerIds: number[], deployedAtIso: string) {
  if (ledgerIds.length > 0) {
    pool.query(`UPDATE hacker_error_ledger SET status = 'MONITORING', last_seen_at = NOW() WHERE id = ANY($1::int[]);`, [ledgerIds]).catch(() => {});
  }
  const runCheck = async (label: string, finalize: boolean) => {
    try {
      const h = await fetch('http://127.0.0.1:3333/health', { signal: AbortSignal.timeout(3000) });
      const errRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM error_trigger_logs WHERE created_at >= $1::timestamptz;`,
        [deployedAtIso]
      ).catch(() => ({ rows: [{ total: 0 }] }));
      const newErrors = Number(errRes.rows[0]?.total || 0);
      if (h.ok && newErrors === 0) {
        if (finalize && ledgerIds.length > 0) {
          await pool.query(`UPDATE hacker_error_ledger SET status = 'RESOLVED', last_seen_at = NOW() WHERE id = ANY($1::int[]);`, [ledgerIds]).catch(() => {});
        }
        emitDevLog('success', `SENTINEL ${label}`, `Proposta #${proposalId} ("${title}") estável: /health 200 OK e 0 novos erros.${finalize ? ' Ciclo fechado!' : ''}`);
      } else {
        emitDevLog('warn', `SENTINEL ${label}`, `Atenção pós-deploy #${proposalId}: /health=${h.status}, novos erros=${newErrors}.`);
      }
    } catch (e: any) {
      emitDevLog('error', `SENTINEL ${label}`, `Falha pós-deploy #${proposalId}: ${e.message}`);
    }
  };
  setTimeout(() => { runCheck('5min', false); }, 5 * 60 * 1000).unref?.();
  setTimeout(() => { runCheck('60min', true); }, 60 * 60 * 1000).unref?.();
}

export async function listarPropostasHacker(statusFilter = 'WAITING') {
  const st = String(statusFilter || 'WAITING').toUpperCase().trim();
  const q = st === 'ALL'
    ? `SELECT id, execution_id, agent_slug, agent_name, approval_prompt, status, decided_by, created_at FROM workflow_wait_states WHERE trigger_source LIKE 'hacker_%' ORDER BY CASE WHEN status = 'WAITING' THEN 0 ELSE 1 END, created_at DESC LIMIT 20;`
    : `SELECT id, execution_id, agent_slug, agent_name, approval_prompt, status, decided_by, created_at FROM workflow_wait_states WHERE trigger_source LIKE 'hacker_%' AND status = $1 ORDER BY created_at DESC LIMIT 20;`;
  const res = st === 'ALL' ? await pool.query(q) : await pool.query(q, [st]);
  return { success: true, total: res.rows.length, status_filtro: st, propostas: res.rows };
}

export async function detalharPropostaHacker(identifier: string) {
  const rec = await findRec(identifier);
  if (!rec) return { success: false, message: `Proposta "${identifier}" não encontrada.` };
  return { success: true, id: rec.id, execution_id: rec.execution_id, status: rec.status, agent_name: rec.agent_name, approval_prompt: rec.approval_prompt, input_payload: rec.input_payload, proposed_output: rec.proposed_output };
}

export async function aprovarEAplicarPropostaHacker(identifier: string, notes = '', decidedBy = 'Matheus-Admin') {
  const rec = await findRec(identifier);
  if (!rec) return { success: false, message: `Proposta "${identifier}" não localizada.` };
  if (rec.status !== 'WAITING') return { success: false, message: `Proposta já encerrada (${rec.status}).` };

  const payload = typeof rec.input_payload === 'string' ? JSON.parse(rec.input_payload || '{}') : (rec.input_payload || {});
  const exact = payload.exact_change || payload;
  const pType: HackerProposalType = payload.proposal_type || (exact.file_patches ? 'source_code_patch' : exact.proposed_system_prompt ? 'agent_prompt_patch' : 'create_or_update_tool');
  let summary = '';

  if (pType === 'agent_prompt_patch') {
    const slug = sanitizeToolName(exact.target_slug || payload.target_slug || rec.agent_slug);
    const agRes = await pool.query('SELECT * FROM ai_agents WHERE slug = $1 LIMIT 1;', [slug]);
    if (agRes.rows.length === 0) return { success: false, message: `Agente "${slug}" não existe.` };
    const ag = agRes.rows[0];
    await pool.query('INSERT INTO prompt_versions (target_slug, system_prompt, model, provider) VALUES ($1, $2, $3, $4);', [ag.slug, ag.system_prompt || '', ag.model || '', ag.provider || 'groq']).catch(() => {});
    const patch = String(exact.proposed_system_prompt || exact.system_prompt || '').trim();
    const updated = exact.replace_entire_prompt === true ? patch : `${String(ag.system_prompt || '').trim()}\n\n[PATCH ENGENHEIRO APROVADO]:\n${patch}`;
    await pool.query('UPDATE ai_agents SET system_prompt = $1, updated_at = NOW() WHERE id = $2;', [updated, ag.id]);
    summary = `Prompt de "${ag.name}" atualizado com backup.`;
  } else if (pType === 'create_or_update_agent') {
    const slug = sanitizeToolName(exact.slug || exact.name || rec.agent_slug);
    const name = String(exact.name || slug).trim();
    const tools = Array.isArray(exact.tools) ? exact.tools.map((t: any) => sanitizeToolName(String(t))) : [];
    await pool.query(`INSERT INTO ai_agents (name, slug, agent_type, description, system_prompt, provider, model, icon, tools, is_active, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,TRUE,NOW()) ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, system_prompt=EXCLUDED.system_prompt, tools=EXCLUDED.tools, is_active=TRUE, updated_at=NOW();`, [name, slug, String(exact.agent_type || 'llm'), String(exact.description || name), String(exact.system_prompt || ''), String(exact.provider || 'groq'), String(exact.model || 'llama-3.3-70b-versatile'), String(exact.icon || '🤖'), JSON.stringify(tools)]);
    summary = `Especialista "${name}" (${slug}) criado/atualizado.`;
  } else if (pType === 'create_or_update_tool') {
    const key = sanitizeToolName(exact.provider_key || exact.name || 'engineer_tool');
    const name = String(exact.name || key).trim();
    const cfg = { tool_type: String(exact.tool_type || 'http'), http_method: String(exact.http_method || 'GET').toUpperCase(), endpoint_url: String(exact.endpoint_url || ''), description: String(exact.description || name) };
    await pool.query(`INSERT INTO external_connectors (provider_key, name, category, icon, description, config, is_enabled, updated_at) VALUES ($1,$2,'Custom Tool','🔌',$3,$4::jsonb,TRUE,NOW()) ON CONFLICT (provider_key) DO UPDATE SET config=EXCLUDED.config, is_enabled=TRUE, updated_at=NOW();`, [key, name, cfg.description, JSON.stringify(cfg)]);
    summary = `Conector "${name}" (${key}) ativado.`;
  } else if (pType === 'jarvis_persona_rule') {
    const rule = String(exact.behavior_instruction || exact.rule || '').trim();
    const cfgRes = await pool.query(`SELECT value FROM system_configs WHERE key = 'brain_llm_config' LIMIT 1;`);
    const rawCfg = cfgRes.rows[0]?.value || {};
    const prev = String(rawCfg.system_prompt || 'Você é o JARVIS.').trim();
    await pool.query('INSERT INTO prompt_versions (target_slug, system_prompt, model, provider) VALUES ($1, $2, $3, $4);', ['jarvis_core', prev, rawCfg.model || '', rawCfg.provider || 'groq']).catch(() => {});
    const nextPrompt = `${prev}\n\n[DIRETRIZ APROVADA VIA ENGENHEIRO]:\n- ${rule}`;
    await pool.query(`INSERT INTO system_configs (key, value, updated_at) VALUES ('brain_llm_config', $1::jsonb, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();`, [JSON.stringify({ ...rawCfg, system_prompt: nextPrompt, updated_at: new Date().toISOString() })]);
    summary = 'Diretriz permanente adicionada ao JARVIS com backup.';
  } else if (pType === 'source_code_patch') {
    const patches: FilePatch[] = Array.isArray(exact.file_patches) ? exact.file_patches : [];
    const chk = validateSafeSrcPatches(patches);
    if (!chk.valid) return { success: false, message: chk.error };

    const rootDir = process.cwd();
    const touchesFrontend = patches.some((p) => p.path.replace(/\\/g, '/').startsWith('src/frontend/'));
    const touchesBackend = patches.some((p) => p.path.replace(/\\/g, '/').startsWith('src/') && !p.path.replace(/\\/g, '/').startsWith('src/frontend/'));
    const snapshots: Array<{ fullPath: string; existed: boolean; prevContent: string }> = [];

    const restoreAll = () => {
      for (const snap of snapshots.reverse()) {
        try {
          if (snap.existed) fs.writeFileSync(snap.fullPath, snap.prevContent, 'utf8');
          else if (fs.existsSync(snap.fullPath)) fs.unlinkSync(snap.fullPath);
        } catch {}
      }
    };

    try {
      emitDevLog('patch', 'DEPLOY', `Aplicando proposta #${rec.id} em ${patches.length} arquivo(s)...`);
      for (const p of patches) {
        const full = path.join(rootDir, p.path);
        const existed = fs.existsSync(full);
        snapshots.push({ fullPath: full, existed, prevContent: existed ? fs.readFileSync(full, 'utf8') : '' });
        fs.mkdirSync(path.dirname(full), { recursive: true });
        if (p.action === 'write') fs.writeFileSync(full, String(p.content || ''), 'utf8');
        else {
          const cur = fs.readFileSync(full, 'utf8');
          if (!cur.includes(String(p.search))) throw new Error(`Trecho não encontrado em ${p.path}`);
          fs.writeFileSync(full, cur.replace(String(p.search), String(p.replace)), 'utf8');
        }
      }
      if (touchesBackend) {
        emitDevLog('build', 'DEPLOY', 'Compilando backend (npm run build)...');
        await execFileAsync('npm', ['run', 'build'], { cwd: rootDir, timeout: 60000 });
      }
      if (touchesFrontend) {
        emitDevLog('build', 'DEPLOY', 'Compilando frontend Vue...');
        await execFileAsync('npm', ['run', 'build:frontend'], { cwd: rootDir, timeout: 75000 });
      }
    } catch (err: any) {
      restoreAll();
      emitDevLog('error', 'DEPLOY', `Falha no build em produção (rollback imediato): ${err.message}`);
      return { success: false, message: `Falha ao aplicar patch em produção (rollback executado): ${err.message}` };
    }

    let commitHash = '';
    try {
      const filesToStage = patches.map((p) => p.path);
      await execFileAsync('git', ['add', ...filesToStage], { cwd: rootDir, timeout: 10000 });
      const msg = `feat(engineer): proposta #${rec.id} - ${String(rec.agent_name || 'patch').replace(/["'`]/g, '').slice(0, 60)}`;
      await execFileAsync('git', ['commit', '-m', msg], { cwd: rootDir, timeout: 15000 });
      const rev = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: rootDir, timeout: 5000 });
      commitHash = String(rev.stdout || '').trim();
      emitDevLog('success', 'GIT', `Commit rastreável gravado: ${commitHash} (${msg})`);
    } catch (gitErr: any) {
      emitDevLog('warn', 'GIT', `Commit automático ignorado: ${gitErr?.stderr || gitErr?.message || 'sem mudanças'}`);
    }

    await markWaitStateDecision(rec.execution_id, 'APPROVED', decidedBy, notes);
    await recordEngineerPlaybookLesson({
      decision: 'APPROVED',
      title: String(rec.agent_name || `Proposta #${rec.id}`),
      summary: String(payload.explanation || payload.title || ''),
      notes,
      files: patches.map((p) => p.path)
    });

    const deployedAt = new Date().toISOString();
    const ledgerIds: number[] = Array.isArray(payload.ledger_error_ids) ? payload.ledger_error_ids.map(Number).filter(Boolean) : [];
    schedulePostDeploySentinel(rec.id, String(rec.agent_name || ''), ledgerIds, deployedAt);

    setTimeout(() => {
      const tasks: Promise<any>[] = [];
      if (touchesFrontend) tasks.push(execFileAsync('pm2', ['restart', 'jarvis-frontend', '--update-env'], { timeout: 15000 }).catch(() => {}));
      if (touchesBackend) tasks.push(execFileAsync('pm2', ['reload', 'jarvis', '--update-env'], { timeout: 15000 }));
      Promise.all(tasks)
        .then(async () => {
          if (!touchesBackend) return;
          await new Promise((r) => setTimeout(r, 3500));
          const h = await fetch('http://127.0.0.1:3333/health', { signal: AbortSignal.timeout(2500) });
          if (!h.ok) throw new Error('Healthcheck falhou após reload');
          emitDevLog('success', 'DEPLOY', `Produção saudável após reload (/health 200 OK). Sentinela de 1h ativado.`);
        })
        .catch(async () => {
          emitDevLog('error', 'ROLLBACK', 'Healthcheck falhou após reload! Restaurando snapshot anterior...');
          restoreAll();
          await execFileAsync('npm', ['run', 'build'], { cwd: rootDir, timeout: 60000 }).catch(() => {});
          await execFileAsync('pm2', ['reload', 'jarvis', '--update-env'], { timeout: 15000 }).catch(() => {});
        });
    }, 800);

    return {
      success: true,
      applied: true,
      proposal_id: rec.id,
      commit: commitHash || null,
      summary: `Patch aplicado em ${patches.length} arquivo(s)${commitHash ? ` (commit ${commitHash})` : ''}, compilado e reload do PM2 agendado com Sentinela de 1h + rollback automático.`
    };
  }

  await markWaitStateDecision(rec.execution_id, 'APPROVED', decidedBy, notes);
  await recordEngineerPlaybookLesson({ decision: 'APPROVED', title: String(rec.agent_name || ''), summary, notes });
  return { success: true, applied: true, proposal_id: rec.id, summary };
}

export async function rejeitarPropostaHacker(identifier: string, motivo = '', decidedBy = 'Matheus-Admin') {
  const rec = await findRec(identifier);
  if (!rec) return { success: false, message: `Proposta "${identifier}" não encontrada.` };
  if (rec.status !== 'WAITING') return { success: false, message: `Proposta já encerrada (${rec.status}).` };
  await markWaitStateDecision(rec.execution_id, 'REJECTED', decidedBy, motivo);
  await recordEngineerPlaybookLesson({
    decision: 'REJECTED',
    title: String(rec.agent_name || `Proposta #${rec.id}`),
    summary: String(rec.approval_prompt || ''),
    notes: motivo || 'Rejeitado pelo operador'
  });
  emitDevLog('warn', 'PLAYBOOK', `Proposta #${rec.id} rejeitada e registrada no Playbook para não repetir.`);
  return { success: true, rejected: true, proposal_id: rec.id, message: `Proposta #${rec.id} rejeitada e gravada no Playbook.` };
}
