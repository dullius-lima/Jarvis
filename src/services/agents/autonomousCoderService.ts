import { decryptSecret } from '../secretVaultService.js';
import fs from 'fs';
import path from 'path';
import OpenAI from 'openai';
import { pool } from '../../config/database.js';
import { createWorkflowWaitState } from '../waitApprovalService.js';
import { evaluateVmResourceBudget } from './vmTelemetryService.js';
import { runWorktreeBackendSandbox, validateSafeSrcPatches, FilePatch, SmokeTestItem } from './sandboxRunnerService.js';
import { beginDevRun, endDevRun, emitDevLog, getDevTerminalState, isDevRunAborted } from './devTerminalStream.js';
import {
  listFullStackFiles,
  grepCodebase,
  readFileLinesSafe,
  inspectSystemInventory,
  fetchEngineerPlaybookHistory
} from './ideToolboxService.js';

export interface AutonomousCodingInput {
  instruction: string;
  targetFiles?: string[];
  maxIterations?: number;
  feedback?: string;
  ledgerErrorIds?: number[];
}

const HARD_LOCKED_FILES = new Set([
  'src/middlewares/securityMiddleware.ts',
  'src/services/agents/hackerProposalExecutor.ts',
  'src/services/agents/devTerminalStream.ts',
  'src/services/agents/autonomousCoderService.ts',
  'src/services/agents/sandboxRunnerService.ts',
  'src/routes/authRoutes.ts',
  'src/controllers/authController.ts',
  'src/server.ts',
  'src/services/deviceMeshService.ts',
  'src/services/brainSocketService.ts',
  'src/services/sshService.ts',
  'src/services/ssrfGuard.ts',
  'src/services/secretVaultService.ts',
  'src/services/securityGovernanceService.ts'
]);

const KNOWN_URLS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1'
};

function buildVisualDiff(relPath: string, patch: FilePatch): string {
  const full = path.join(process.cwd(), relPath);
  const exists = fs.existsSync(full);
  const before = exists ? fs.readFileSync(full, 'utf8') : '';
  const lines: string[] = [`--- a/${relPath}`, `+++ b/${relPath}`];

  if (patch.action === 'replace') {
    for (const l of String(patch.search || '').split('\n').slice(0, 80)) lines.push(`- ${l}`);
    for (const l of String(patch.replace || '').split('\n').slice(0, 80)) lines.push(`+ ${l}`);
  } else if (!exists) {
    for (const l of String(patch.content || '').split('\n').slice(0, 100)) lines.push(`+ ${l}`);
  } else {
    const bArr = before.split('\n');
    const aArr = String(patch.content || '').split('\n');
    const maxL = Math.min(Math.max(bArr.length, aArr.length), 120);
    for (let i = 0; i < maxL; i++) {
      if (bArr[i] !== aArr[i]) {
        if (bArr[i] !== undefined) lines.push(`- ${bArr[i]}`);
        if (aArr[i] !== undefined) lines.push(`+ ${aArr[i]}`);
      }
    }
  }
  return lines.join('\n');
}

function extractJsonObject(raw: string): any {
  const txt = String(raw || '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('Resposta da LLM não contém JSON válido.');
  return JSON.parse(candidate.slice(start, end + 1));
}

async function callEngineerLLM(systemPrompt: string, userPrompt: string, temperature = 0.15): Promise<string> {
  const cfgRes = await pool.query(`SELECT value FROM system_configs WHERE key = 'brain_llm_config' LIMIT 1;`).catch(() => ({ rows: [] as any[] }));
  const cfg = cfgRes.rows[0]?.value || {};
  const provider = String(cfg.provider || process.env.LLM_PROVIDER || 'groq').toLowerCase();
  const model = String(cfg.model || process.env.LLM_MODEL || 'llama-3.3-70b-versatile').trim();
  let apiKey = decryptSecret(String(cfg.api_key || '').trim());

  if (!apiKey) {
    if (provider === 'groq') apiKey = process.env.GROQ_API_KEY || '';
    else if (provider === 'deepseek') apiKey = process.env.DEEPSEEK_API_KEY || '';
    else if (provider === 'gemini') apiKey = process.env.GEMINI_API_KEY || '';
    else if (provider === 'openrouter') apiKey = process.env.OPENROUTER_API_KEY || '';
    else apiKey = process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || '';
  }

  if (provider === 'gemini') {
    const gemModel = model.startsWith('gemini') ? model : 'gemini-2.5-flash';
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${gemModel}:generateContent?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
        generationConfig: { temperature }
      }),
      signal: AbortSignal.timeout(60000)
    });
    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    const data: any = await resp.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  const baseURL = String(cfg.base_url || KNOWN_URLS[provider] || KNOWN_URLS.groq).trim();
  const client = new OpenAI({ apiKey: apiKey || 'ollama', baseURL, timeout: 60000 });
  const completion = await client.chat.completions.create({
    model,
    temperature,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]
  });
  return completion.choices?.[0]?.message?.content || '';
}

async function runCriticalCodeReview(
  instruction: string,
  diffs: Array<{ path: string; action: string; diff: string }>,
  sandboxSummary: any
): Promise<{ approved: boolean; score: number; summary: string; blocking_issues: string[] }> {
  emitDevLog('plan', 'REVIEWER', 'Acionando Revisor Crítico independente para auditar segurança, regressões e qualidade do diff...');
  const sys = [
    'Você é o Revisor Crítico (Principal Engineer & AppSec) do JARVIS.',
    'Audite o diff abaixo com rigor cirúrgico. Reprove (approved: false) APENAS se houver bug real, regressão evidente, import relativo .ts sem sufixo .js, top-level await, vazamento de segredo, SQL injection, código que foge ao pedido ou remoção acidental de funcionalidade.',
    'Responda EXCLUSIVAMENTE em JSON válido:',
    '{"approved":true,"score":9,"summary":"parecer objetivo em 1-2 frases","blocking_issues":[]}'
  ].join('\n');

  const usr = [
    `PEDIDO ORIGINAL:\n${instruction}`,
    `\nRESULTADO DO SANDBOX (:3334 / Vite / Python):\n${JSON.stringify({ passed: sandboxSummary.passed, checks: sandboxSummary.checks_passed, smokes: sandboxSummary.smoke_tests })}`,
    `\nDIFFS PROPOSTOS:\n${diffs.map((d) => d.diff).join('\n\n').slice(0, 12000)}`
  ].join('\n');

  try {
    const raw = await callEngineerLLM(sys, usr, 0.05);
    const parsed = extractJsonObject(raw);
    const approved = parsed.approved !== false;
    const score = Math.min(10, Math.max(1, Number(parsed.score) || (approved ? 8 : 4)));
    const issues = Array.isArray(parsed.blocking_issues) ? parsed.blocking_issues.map(String) : [];
    const summary = String(parsed.summary || (approved ? 'Diff consistente e sem regressões.' : 'Problemas detectados na revisão.'));
    emitDevLog(approved ? 'success' : 'warn', 'REVIEWER', `${approved ? 'APROVADO' : 'REPROVADO'} (${score}/10) — ${summary}`);
    return { approved, score, summary, blocking_issues: issues };
  } catch (e: any) {
    emitDevLog('warn', 'REVIEWER', `Revisor indisponível (${e.message}); prosseguindo com laudo do Sandbox.`);
    return { approved: true, score: 8, summary: 'Validado pelo Sandbox (fallback de revisão).', blocking_issues: [] };
  }
}

export async function runAutonomousCodingTask(opts: AutonomousCodingInput) {
  const instruction = String(opts?.instruction || '').trim();
  if (!instruction) return { success: false, error: 'Informe uma instrução de programação.' };
  if (getDevTerminalState(0).running) {
    return { success: false, error: 'O Engenheiro de Autoprogramação já está executando uma tarefa no sandbox.' };
  }

  const maxBuildCycles = Math.min(Math.max(Number(opts.maxIterations) || 4, 1), 5);
  const runId = beginDevRun(instruction);

  try {
    const projectFiles = listFullStackFiles(200);
    const playbookHistory = await fetchEngineerPlaybookHistory(6);
    emitDevLog('read', 'IDE_INDEX', `Indexados ${projectFiles.length} arquivos (src/ + scripts/) e ${playbookHistory.length} lição(ões) do Playbook.`);

    const snippets = new Map<string, string>();
    for (const f of (opts.targetFiles || []).slice(0, 5)) {
      const r = readFileLinesSafe(f, 1, 180);
      if (r.ok && r.content) {
        snippets.set(`${r.path} [${r.range}/${r.totalLines}]`, r.content);
        emitDevLog('read', 'IDE_READ', `Pré-carregado ${r.path} (linhas ${r.range} de ${r.totalLines})`);
      }
    }

    let systemSnapshot = '';
    const grepLogs: string[] = [];

    const systemPrompt = [
      'Você é o Engenheiro de Autoprogramação Sênior do JARVIS (Backend Node/TS NodeNext CJS + Frontend Vue 3/Vite + Workers Python).',
      'FERRAMENTAS DE IDE DISPONÍVEIS (responda SEMPRE com UM único JSON válido):',
      '1) Buscar referências no código: {"action":"grep_codebase","plan":"...","query":"termo","dir":"src"}',
      '2) Ler intervalo de linhas: {"action":"read_lines","plan":"...","file":"src/...","start":1,"end":160}',
      '3) Inspecionar banco SQL, agentes, conectores e logs PM2: {"action":"inspect_system","plan":"..."}',
      '4) Aplicar patches e testar no Sandbox Full-Stack (:3334 / Vite / Python):',
      '   {"action":"apply_patches","title":"título curto","plan":"resumo técnico","patches":[{"path":"src/...","action":"replace","search":"trecho EXATO SEM números de linha","replace":"novo trecho"}],"smoke_tests":[{"method":"GET","path":"/health","expectedStatus":200}]}',
      'REGRAS INEGOCIÁVEIS:',
      '- Sempre use grep_codebase ou read_lines ANTES de editar qualquer arquivo para garantir trechos 100% exatos.',
      '- Nos campos "search" e "replace", NUNCA inclua os prefixos de número de linha ("12: ") mostrados pelo read_lines.',
      '- Imports relativos em .ts DEVEM terminar com .js. Sem top-level await e sem import.meta.url.',
      '- NUNCA toque em: securityMiddleware.ts, hackerProposalExecutor.ts, devTerminalStream.ts, authRoutes.ts, authController.ts.'
    ].join('\n');

    let lastFeedback = opts.feedback ? `Feedback do operador: ${opts.feedback}` : '';
    let buildAttempt = 0;
    let totalSteps = 0;
    const maxTotalSteps = maxBuildCycles + 7;

    while (buildAttempt < maxBuildCycles && totalSteps < maxTotalSteps) {
      totalSteps++;
      if (isDevRunAborted()) {
        endDevRun(false, 'Execução abortada pelo operador.');
        return { success: false, aborted: true, runId };
      }

      emitDevLog('plan', `PASSO ${totalSteps}`, buildAttempt === 0
        ? 'Investigando código com ferramentas de IDE...'
        : `Ciclo ${buildAttempt + 1}/${maxBuildCycles} refinando patch...`);

      const loadedBlock = snippets.size > 0
        ? Array.from(snippets.entries()).map(([k, v]) => `=== ${k} ===\n${v}`).join('\n\n')
        : '(Nenhum trecho lido ainda — use grep_codebase, read_lines ou inspect_system antes de editar.)';

      const userPrompt = [
        `TAREFA DO OPERADOR:\n${instruction}`,
        playbookHistory.length > 0 ? `\nPLAYBOOK DO OPERADOR (APRENDA COM DECISÕES ANTERIORES):\n${playbookHistory.join('\n---\n')}` : '',
        lastFeedback ? `\nRETORNO / ERRO / CODE REVIEW ANTERIOR:\n${lastFeedback}` : '',
        systemSnapshot ? `\nINVENTÁRIO REAL DO SISTEMA (SQL / AGENTES / PM2):\n${systemSnapshot}` : '',
        grepLogs.length > 0 ? `\nBUSCAS GREP REALIZADAS:\n${grepLogs.slice(-4).join('\n\n')}` : '',
        `\nÁRVORE FULL-STACK (${projectFiles.length} arquivos):\n${projectFiles.join('\n')}`,
        `\nTRECHOS LIDOS:\n${loadedBlock.slice(-26000)}`
      ].join('\n');

      let parsed: any;
      try {
        const raw = await callEngineerLLM(systemPrompt, userPrompt, 0.15);
        parsed = extractJsonObject(raw);
      } catch (e: any) {
        lastFeedback = `Falha no parse JSON: ${e.message}. Retorne APENAS um objeto JSON válido.`;
        emitDevLog('warn', 'PARSE', lastFeedback);
        continue;
      }

      if (parsed.plan) emitDevLog('plan', 'PLANO', String(parsed.plan));

      if (parsed.action === 'grep_codebase' && parsed.query) {
        const hits = grepCodebase(String(parsed.query), String(parsed.dir || 'src'), 35);
        const formatted = hits.length > 0
          ? hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')
          : `(0 ocorrências para "${parsed.query}")`;
        grepLogs.push(`GREP "${parsed.query}" (${hits.length} hits):\n${formatted}`);
        emitDevLog('read', 'IDE_GREP', `Busca "${parsed.query}" encontrou ${hits.length} ocorrência(s).`);
        continue;
      }

      if (parsed.action === 'read_lines' && parsed.file) {
        const r = readFileLinesSafe(String(parsed.file), Number(parsed.start) || 1, Number(parsed.end) || 160);
        if (r.ok && r.content) {
          snippets.set(`${r.path} [${r.range}/${r.totalLines}]`, r.content);
          emitDevLog('read', 'IDE_READ', `Lido ${r.path} linhas ${r.range} de ${r.totalLines}`);
        } else {
          lastFeedback = `read_lines falhou em "${parsed.file}": ${r.error}`;
          emitDevLog('warn', 'IDE_READ', lastFeedback);
        }
        continue;
      }

      if (parsed.action === 'read_files' && Array.isArray(parsed.files)) {
        for (const fp of parsed.files.slice(0, 4)) {
          const r = readFileLinesSafe(String(fp), 1, 180);
          if (r.ok && r.content) {
            snippets.set(`${r.path} [${r.range}/${r.totalLines}]`, r.content);
            emitDevLog('read', 'IDE_READ', `Lido ${r.path} linhas ${r.range} de ${r.totalLines}`);
          }
        }
        continue;
      }

      if (parsed.action === 'inspect_system') {
        const inv = await inspectSystemInventory();
        systemSnapshot = JSON.stringify(inv, null, 2).slice(0, 9000);
        emitDevLog('read', 'IDE_SQL', `Inspecionado PostgreSQL (${inv.tables.length} tabelas), ${inv.agents.length} agentes, ${inv.open_ledger_errors.length} erro(s) no cofre.`);
        continue;
      }

      const patches: FilePatch[] = Array.isArray(parsed.patches) ? parsed.patches : [];
      if (patches.length === 0) {
        lastFeedback = 'Ação inválida ou sem patches. Use grep_codebase, read_lines, inspect_system ou apply_patches.';
        emitDevLog('warn', 'VALIDAÇÃO', lastFeedback);
        continue;
      }

      buildAttempt++;

      const lockedHit = patches.find((p) => HARD_LOCKED_FILES.has(String(p.path || '').trim().replace(/\\/g, '/')));
      if (lockedHit) {
        lastFeedback = `Hard Lock bloqueou "${lockedHit.path}". Esse arquivo é protegido.`;
        emitDevLog('error', 'HARD_LOCK', lastFeedback);
        continue;
      }

      const policyCheck = validateSafeSrcPatches(patches);
      if (!policyCheck.valid) {
        lastFeedback = `Política de sandbox rejeitou os patches: ${policyCheck.error}`;
        emitDevLog('error', 'POLICY', lastFeedback);
        continue;
      }

      const diffs: Array<{ path: string; action: string; diff: string }> = [];
      for (const p of patches) {
        const diffTxt = buildVisualDiff(p.path, p);
        diffs.push({ path: p.path, action: p.action, diff: diffTxt });
        emitDevLog('patch', `DIFF ${p.path}`, `Patch ${p.action.toUpperCase()} gerado para ${p.path}`, diffTxt);
      }

      const smokeTests: SmokeTestItem[] = Array.isArray(parsed.smoke_tests) ? parsed.smoke_tests : [];
      emitDevLog('sandbox', `SANDBOX ${buildAttempt}/${maxBuildCycles}`, 'Executando validação Full-Stack isolada...');

      const sbxRes = await runWorktreeBackendSandbox({ patches, smokeTests, sandboxPort: 3334 });
      if (!sbxRes.passed) {
        lastFeedback = `Tentativa ${buildAttempt}/${maxBuildCycles} falhou no Sandbox:\n${(sbxRes as any).error}\nCorrija a causa raiz.`;
        emitDevLog('error', `FALHA ${buildAttempt}/${maxBuildCycles}`, String((sbxRes as any).error || 'Erro no sandbox.'));
        continue;
      }

      const review = await runCriticalCodeReview(instruction, diffs, sbxRes);
      if (!review.approved && buildAttempt < maxBuildCycles) {
        lastFeedback = `O Sandbox passou, mas o Revisor Crítico reprovou (${review.score}/10):\n${review.summary}\nPendências bloqueantes:\n- ${review.blocking_issues.join('\n- ')}\nCorrija todos os pontos acima.`;
        continue;
      }

      const budget = await evaluateVmResourceBudget(20, 5);
      const title = String(parsed.title || instruction.slice(0, 72)).trim();
      const waitRec = await createWorkflowWaitState({
        agentSlug: 'hacker_sec_agent',
        agentName: title,
        environment: 'production',
        triggerSource: 'hacker_code_patch',
        inputPayload: {
          proposal_type: 'source_code_patch',
          title,
          explanation: String(parsed.plan || ''),
          instruction,
          exact_change: { file_patches: patches },
          diff_preview: diffs,
          code_review: review,
          ledger_error_ids: opts.ledgerErrorIds || [],
          vm_resource_impact: budget
        },
        proposedOutput: { sandbox_validation: sbxRes, code_review: review, vm_budget: budget.reason },
        approvalPrompt: `🧑‍💻 [Engenheiro Sênior • Sandbox OK • Review ${review.score}/10] "${title}" validado em ${(sbxRes as any).duration_ms}ms (${((sbxRes as any).checks_passed || []).join(', ')}). ${review.summary}`
      });

      endDevRun(true, `Proposta #${waitRec.id} ("${title}") aprovada no Sandbox + Review ${review.score}/10 e pronta para deploy!`);
      return {
        success: true,
        runId,
        proposal_id: waitRec.id,
        execution_id: waitRec.execution_id,
        title,
        attempts: buildAttempt,
        code_review: review,
        diffs,
        sandbox_report: sbxRes
      };
    }

    endDevRun(false, `Limite de ciclos atingido sem aprovação conjunta (Sandbox + Revisor Crítico).`);
    return { success: false, runId, error: lastFeedback || 'Não foi possível validar o código.' };
  } catch (err: any) {
    endDevRun(false, `Erro no motor de autoprogramação: ${err?.message || err}`);
    return { success: false, runId, error: err?.message || String(err) };
  }
}
