import { deliverToJarvisChat } from "../proactiveChatService.js";
import { recordConductLesson } from '../conductMemoryService.js';
import { ingestDocumentToRag } from '../ragService.js';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pool } from '../../config/database.js';
import { markWaitStateDecision } from '../waitApprovalService.js';
import { sanitizeToolName } from '../orchestrator/brainConfigAndUtils.js';
import { validateSafeSrcPatches, FilePatch } from './sandboxRunnerService.js';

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


function schedulePostDeployHealthCheck(proposalLabel: string) {
  const appliedAt = new Date();
  setTimeout(async () => {
    try {
      const healthOk = await fetch('http://127.0.0.1:3333/health', { signal: AbortSignal.timeout(4000) })
        .then((r) => r.ok)
        .catch(() => false);
      const errRes = await pool
        .query(`SELECT COUNT(*)::int AS qtd FROM error_trigger_logs WHERE created_at >= $1;`, [appliedAt.toISOString()])
        .catch(() => ({ rows: [{ qtd: 0 }] }));
      const qtdErros = Number(errRes.rows[0]?.qtd || 0);
      if (!healthOk || qtdErros > 0) {
        await deliverToJarvisChat(
          `Auditoria pós-deploy (${proposalLabel}): saúde=${healthOk ? 'OK' : 'FALHA'}, novos erros em 10 min=${qtdErros}. Recomendo rever logs ou aplicar rollback.`,
          { title: 'Agente Hacker (Pós-Deploy)', source: 'hacker_post_deploy' }
        ).catch(() => {});
      } else {
        console.log(`✅ [Hacker Pós-Deploy] "${proposalLabel}" estável após 10 min (0 erros).`);
      }
    } catch {}
  }, 10 * 60 * 1000).unref?.();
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
    const updated = exact.replace_entire_prompt === true ? patch : `${String(ag.system_prompt || '').trim()}\n\n[PATCH AGENTE HACKER APROVADO]:\n${patch}`;
    await pool.query('UPDATE ai_agents SET system_prompt = $1, updated_at = NOW() WHERE id = $2;', [updated, ag.id]);
    summary = `Prompt de "${ag.name}" atualizado com backup.`;
  } else if (pType === 'create_or_update_agent') {
    const slug = sanitizeToolName(exact.slug || exact.name || rec.agent_slug);
    const name = String(exact.name || slug).trim();
    const aType = String(exact.agent_type || 'llm').toLowerCase();
    const tools = Array.isArray(exact.tools) ? exact.tools.map((t: any) => sanitizeToolName(String(t))) : [];
    const prevAg = await pool.query('SELECT system_prompt, model, provider FROM ai_agents WHERE slug = $1 LIMIT 1;', [slug]).catch(() => ({ rows: [] as any[] }));
    if (prevAg.rows.length > 0) {
      await pool.query('INSERT INTO prompt_versions (target_slug, system_prompt, model, provider) VALUES ($1, $2, $3, $4);', [slug, prevAg.rows[0].system_prompt || '', prevAg.rows[0].model || '', prevAg.rows[0].provider || 'groq']).catch(() => {});
    }
    await pool.query(
      `INSERT INTO ai_agents (name, slug, agent_type, description, system_prompt, provider, model, icon, tools, code_snippet, endpoint_url, http_method, is_active, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,TRUE,NOW())
       ON CONFLICT (slug) DO UPDATE SET
         name = EXCLUDED.name,
         agent_type = EXCLUDED.agent_type,
         description = EXCLUDED.description,
         system_prompt = EXCLUDED.system_prompt,
         tools = EXCLUDED.tools,
         code_snippet = COALESCE(EXCLUDED.code_snippet, ai_agents.code_snippet),
         endpoint_url = COALESCE(EXCLUDED.endpoint_url, ai_agents.endpoint_url),
         http_method = COALESCE(EXCLUDED.http_method, ai_agents.http_method),
         is_active = TRUE,
         updated_at = NOW();`,
      [name, slug, aType, String(exact.description || name), String(exact.system_prompt || ''), String(exact.provider || 'groq'), String(exact.model || 'llama-3.3-70b-versatile'), String(exact.icon || (aType === 'code' ? '💻' : '🤖')), JSON.stringify(tools), exact.code_snippet || null, exact.endpoint_url || null, String(exact.http_method || 'POST').toUpperCase()]
    );
    summary = `Especialista "${name}" (${slug}) atualizado para o modo ${aType.toUpperCase()} com backup.`;
  } else if (pType === 'create_or_update_tool') {
    const key = sanitizeToolName(exact.provider_key || exact.name || 'hacker_tool');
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
    const nextPrompt = `${prev}\n\n[DIRETRIZ APROVADA VIA AGENTE HACKER]:\n- ${rule}`;
    await pool.query(`INSERT INTO system_configs (key, value, updated_at) VALUES ('brain_llm_config', $1::jsonb, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();`, [JSON.stringify({ ...rawCfg, system_prompt: nextPrompt, updated_at: new Date().toISOString() })]);
    summary = 'Diretriz permanente adicionada ao JARVIS com backup.';
  } else if (pType === 'source_code_patch') {
    const patches: FilePatch[] = Array.isArray(exact.file_patches) ? exact.file_patches : [];
    const chk = validateSafeSrcPatches(patches);
    if (!chk.valid) return { success: false, message: chk.error };

    const rootDir = process.cwd();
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
      const hasFe = patches.some((p) => String(p.path || '').startsWith('src/frontend/'));
      const hasBe = patches.some((p) => !String(p.path || '').startsWith('src/frontend/'));
      if (hasBe || !hasFe) await execFileAsync('npm', ['run', 'build'], { cwd: rootDir, timeout: 55000 });
      if (hasFe) await execFileAsync('npm', ['run', 'build:frontend'], { cwd: rootDir, timeout: 65000 });
      await execFileAsync('git', ['add', ...patches.map((p) => p.path)], { cwd: rootDir, timeout: 8000 }).catch(() => {});
      await execFileAsync('git', ['commit', '-m', `fix(hacker-approved): proposta #${rec.id}`], { cwd: rootDir, timeout: 8000 }).catch(() => {});
    } catch (err: any) {
      restoreAll();
      return { success: false, message: `Falha ao aplicar patch em produção (rollback executado): ${err.message}` };
    }

    await markWaitStateDecision(rec.execution_id, 'APPROVED', decidedBy, notes);
    setTimeout(() => {
      execFileAsync('pm2', ['reload', 'jarvis', '--update-env'], { timeout: 15000 })
        .then(async () => {
          await new Promise((r) => setTimeout(r, 3500));
          const h = await fetch('http://127.0.0.1:3333/health', { signal: AbortSignal.timeout(2500) });
          if (!h.ok) throw new Error('Healthcheck falhou após reload');
        })
        .catch(async () => {
          restoreAll();
          await execFileAsync('npm', ['run', 'build'], { cwd: rootDir, timeout: 45000 }).catch(() => {});
          await execFileAsync('pm2', ['reload', 'jarvis', '--update-env'], { timeout: 15000 }).catch(() => {});
        });
    }, 800);

    return {
      success: true,
      applied: true,
      proposal_id: rec.id,
      summary: `Patch aplicado em ${patches.length} ficheiro(s) de src/, compilado e reload do PM2 agendado com rollback automático ativo.`
    };
  }

  await markWaitStateDecision(rec.execution_id, 'APPROVED', decidedBy, notes);
  await recordConductLesson({
    outcome_type: 'acerto',
    domain: 'hacker_repair',
    trigger_context: String(rec.agent_name || rec.agent_slug || 'patch').slice(0, 120),
    conduct_rule: `Correção validada e aprovada (#${rec.id}): ${summary}`
  }).catch(() => {});
  await ingestDocumentToRag(`[HACKER PLAYBOOK APROVADO #${rec.id}] ${rec.agent_name}: ${summary}`, {
    title: `Playbook Hacker #${rec.id}`, category: 'hacker_playbook', source: 'hacker_approved'
  }).catch(() => {});
  await pool.query(`UPDATE hacker_error_ledger SET status = 'RESOLVED', last_seen_at = NOW() WHERE status = 'OPEN' AND (source_agent ILIKE $1 OR $2 ILIKE '%' || source_agent || '%');`, [`%${rec.agent_slug || ''}%`, String(rec.agent_name || '')]).catch(() => {});
  schedulePostDeployHealthCheck(summary || String(rec.agent_name || rec.id));
  return { success: true, applied: true, proposal_id: rec.id, summary };
}

export async function rejeitarPropostaHacker(identifier: string, motivo = '', decidedBy = 'Matheus-Admin') {
  const rec = await findRec(identifier);
  if (!rec) return { success: false, message: `Proposta "${identifier}" não encontrada.` };
  if (rec.status !== 'WAITING') return { success: false, message: `Proposta já encerrada (${rec.status}).` };
  await markWaitStateDecision(rec.execution_id, 'REJECTED', decidedBy, motivo);
  await recordConductLesson({
    outcome_type: 'erro',
    domain: 'hacker_repair',
    trigger_context: String(rec.agent_name || 'proposta').slice(0, 120),
    conduct_rule: `Não repetir proposta rejeitada (${rec.agent_name}): ${motivo || 'Rejeitada pelo administrador.'}`
  }).catch(() => {});
  return { success: true, rejected: true, proposal_id: rec.id, message: `Proposta #${rec.id} rejeitada e lição registrada.` };
}
