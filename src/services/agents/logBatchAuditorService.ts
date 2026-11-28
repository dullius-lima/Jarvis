import { pool } from '../../config/database.js';
import { createWorkflowWaitState } from '../waitApprovalService.js';
import { evaluateVmResourceBudget } from './vmTelemetryService.js';

let ledgerReady = false;

async function ensureErrorLedgerSchema() {
  if (ledgerReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hacker_audit_cursors (
      source_table VARCHAR(60) PRIMARY KEY,
      last_scanned_id BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hacker_error_ledger (
      id SERIAL PRIMARY KEY,
      error_signature VARCHAR(180) UNIQUE NOT NULL,
      source_agent VARCHAR(120),
      category VARCHAR(60) DEFAULT 'runtime_error',
      summary TEXT NOT NULL,
      sample_evidence TEXT,
      occurrences INTEGER NOT NULL DEFAULT 1,
      status VARCHAR(30) NOT NULL DEFAULT 'OPEN',
      first_seen_at TIMESTAMPTZ DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  ledgerReady = true;
}

function maskSecrets(txt: string): string {
  return String(txt || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/(gsk_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{16,})/g, '[KEY_REDACTED]');
}

function makeFallbackSignature(agent: string, text: string): string {
  const norm = String(text || 'unknown')
    .toLowerCase()
    .replace(/[0-9]+/g, '#')
    .replace(/[^a-z_# ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return `${String(agent || 'core').slice(0, 40)}::${norm || 'error'}`;
}

export async function runBatchErrorCompiler(
  params: {
    batch_size?: number;
    max_batches?: number;
    reset_cursor?: boolean;
    create_proposal?: boolean;
    proposal_title?: string;
    custom_instruction?: string;
  },
  callLLMHelper?: (sys: string, usr: string) => Promise<string>
) {
  await ensureErrorLedgerSchema();
  const batchSize = Math.min(Math.max(Number(params?.batch_size) || 25, 5), 50);
  const maxBatches = Math.min(Math.max(Number(params?.max_batches) || 6, 1), 15);
  const fetchLimit = batchSize * maxBatches;

  if (params?.reset_cursor) {
    await pool.query(`DELETE FROM hacker_audit_cursors;`);
  }

  const curRes = await pool.query(`SELECT source_table, last_scanned_id FROM hacker_audit_cursors;`);
  const cursors = new Map<string, number>(curRes.rows.map((r: any) => [r.source_table, Number(r.last_scanned_id) || 0]));
  const lastAuditId = cursors.get('agent_audit_logs') || 0;
  const lastErrId = cursors.get('error_trigger_logs') || 0;

  const [auditRowsRes, errRowsRes] = await Promise.all([
    pool.query(
      `SELECT id, agent_name, action_payload, response_payload, created_at
       FROM agent_audit_logs WHERE id > $1 ORDER BY id ASC LIMIT $2;`,
      [lastAuditId, fetchLimit]
    ).catch(() => ({ rows: [] as any[] })),
    pool.query(
      `SELECT id, source_slug, source_node, error_message, created_at
       FROM error_trigger_logs WHERE id > $1 ORDER BY id ASC LIMIT $2;`,
      [lastErrId, fetchLimit]
    ).catch(() => ({ rows: [] as any[] }))
  ]);

  const maxAuditScanned = auditRowsRes.rows.length > 0 ? Number(auditRowsRes.rows[auditRowsRes.rows.length - 1].id) : lastAuditId;
  const maxErrScanned = errRowsRes.rows.length > 0 ? Number(errRowsRes.rows[errRowsRes.rows.length - 1].id) : lastErrId;

  const candidates: Array<{ origin: string; agent: string; raw: string }> = [];
  for (const r of auditRowsRes.rows) {
    const respStr = JSON.stringify(r.response_payload || {});
    if (/\b(error|erro|falha|exception|timeout|econnrefused|400|401|403|404|500|502|503|504)\b/i.test(respStr)) {
      candidates.push({
        origin: `audit#${r.id}`,
        agent: String(r.agent_name || 'jarvis_core'),
        raw: maskSecrets(`Pedido: ${JSON.stringify(r.action_payload || {}).slice(0, 220)} | Saída: ${respStr.slice(0, 320)}`)
      });
    }
  }
  for (const e of errRowsRes.rows) {
    candidates.push({
      origin: `err_trig#${e.id}`,
      agent: String(e.source_slug || e.source_node || 'system'),
      raw: maskSecrets(String(e.error_message || '').slice(0, 360))
    });
  }

  let batchesProcessed = 0;
  let extractedCount = 0;

  for (let i = 0; i < candidates.length; i += batchSize) {
    const slice = candidates.slice(i, i + batchSize);
    batchesProcessed++;
    let items: Array<{ signature: string; source_agent: string; category: string; summary: string; evidence: string }> = [];

    if (callLLMHelper) {
      const rawReply = await callLLMHelper(
        `Você é um extrator rigoroso de erros (Etapa Map). Leia APENAS o lote abaixo e devolva SOMENTE um array JSON válido:
[{"signature":"chave_curta_sem_numeros","source_agent":"agente","category":"api|prompt|schema|routing|auth","summary":"descrição curta da falha","evidence":"trecho literal"}]
Regra: nunca invente falhas fora do texto fornecido.`,
        `Lote #${batchesProcessed} (${slice.length} eventos):\n${JSON.stringify(slice)}`
      ).catch(() => '');
      const m = rawReply.match(/\[[\s\S]*\]/);
      if (m) {
        try {
          const parsed = JSON.parse(m[0]);
          if (Array.isArray(parsed)) items = parsed;
        } catch {}
      }
    }

    if (items.length === 0) {
      items = slice.map((c) => ({
        signature: makeFallbackSignature(c.agent, c.raw),
        source_agent: c.agent,
        category: 'runtime_error',
        summary: c.raw.slice(0, 180),
        evidence: `${c.origin}: ${c.raw.slice(0, 240)}`
      }));
    }

    for (const it of items) {
      const sig = String(it.signature || makeFallbackSignature(it.source_agent, it.summary)).slice(0, 175);
      await pool.query(
        `INSERT INTO hacker_error_ledger (error_signature, source_agent, category, summary, sample_evidence, occurrences, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, 1, NOW())
         ON CONFLICT (error_signature) DO UPDATE SET
           occurrences = hacker_error_ledger.occurrences + 1,
           sample_evidence = COALESCE(NULLIF(EXCLUDED.sample_evidence, ''), hacker_error_ledger.sample_evidence),
           last_seen_at = NOW();`,
        [sig, String(it.source_agent || 'core').slice(0, 110), String(it.category || 'runtime_error').slice(0, 55), String(it.summary || sig), String(it.evidence || '').slice(0, 500)]
      ).catch(() => {});
      extractedCount++;
    }
  }

  await pool.query(
    `INSERT INTO hacker_audit_cursors (source_table, last_scanned_id, updated_at) VALUES ('agent_audit_logs', $1, NOW()), ('error_trigger_logs', $2, NOW())
     ON CONFLICT (source_table) DO UPDATE SET last_scanned_id = EXCLUDED.last_scanned_id, updated_at = NOW();`,
    [maxAuditScanned, maxErrScanned]
  );

  const [ledgerRes, agentsRes, connRes] = await Promise.all([
    pool.query(`SELECT id, error_signature, source_agent, category, summary, occurrences, last_seen_at FROM hacker_error_ledger WHERE status = 'OPEN' ORDER BY occurrences DESC, last_seen_at DESC LIMIT 15;`),
    pool.query(`SELECT slug, name, agent_type, tools, is_active FROM ai_agents ORDER BY id ASC;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT provider_key, name, is_enabled FROM external_connectors ORDER BY provider_key ASC;`).catch(() => ({ rows: [] as any[] }))
  ]);

  let compiledDiagnosis = 'Cofre de erros atualizado sem falhas abertas críticas.';
  if (callLLMHelper && ledgerRes.rows.length > 0) {
    compiledDiagnosis = await callLLMHelper(
      `Você é o Agente Hacker Sênior (Etapa Reduce). Você recebeu o cofre consolidado de erros deduplicados entre múltiplos lotes e o inventário atual do sistema.
1. Aponte as causas-raiz reais ordenadas por frequência/impacto.
2. Indique quais agentes/conectores JÁ EXISTEM e precisam de ajuste vs. qual função NOVA precisa ser criada.
3. Apresente um plano objetivo para teste na segunda janela (porta 3334) e aprovação humana.`,
      `Instrução: ${params?.custom_instruction || 'Compilar erros acumulados e propor soluções'}\nCofre Consolidado (${ledgerRes.rows.length} padrões):\n${JSON.stringify(ledgerRes.rows)}\nAgentes Ativos:\n${JSON.stringify(agentsRes.rows)}\nConectores:\n${JSON.stringify(connRes.rows)}`
    ).catch(() => compiledDiagnosis);
  }

  let proposalCreated: any = null;
  if (params?.create_proposal && ledgerRes.rows.length > 0) {
    const budget = await evaluateVmResourceBudget(25, 10);
    const title = params?.proposal_title || `Plano Consolidado de Correções (${ledgerRes.rows.length} padrões no Cofre)`;
    const waitRec = await createWorkflowWaitState({
      agentSlug: 'hacker_sec_agent',
      agentName: title,
      environment: 'production',
      triggerSource: 'hacker_batch_compiler',
      inputPayload: { proposal_type: 'jarvis_persona_rule', title, exact_change: { behavior_instruction: `Aplicar correções aprovadas do cofre: ${title}` }, vm_resource_impact: budget },
      proposedOutput: { compiled_diagnosis: compiledDiagnosis, top_errors: ledgerRes.rows.slice(0, 5) },
      approvalPrompt: `📊 [Agente Hacker - Compilador em Lotes] "${title}" analisou ${batchesProcessed} lote(s) e consolidou ${ledgerRes.rows.length} falha(s) recorrente(s). ${budget.reason} Autorizar aplicação?`
    });
    proposalCreated = { proposal_id: waitRec.id, execution_id: waitRec.execution_id, title };
  }

  return {
    success: true,
    mode: 'BATCH_ERROR_COMPILER',
    records_scanned: { audit_logs: auditRowsRes.rows.length, error_triggers: errRowsRes.rows.length },
    batches_processed: batchesProcessed,
    errors_extracted_this_run: extractedCount,
    open_error_patterns_total: ledgerRes.rows.length,
    top_consolidated_errors: ledgerRes.rows.slice(0, 8),
    proposal_created: proposalCreated,
    compiled_diagnosis: compiledDiagnosis
  };
}
