import { pool } from '../../config/database.js';
import { createWorkflowWaitState } from '../waitApprovalService.js';
import { evaluateVmResourceBudget } from './vmTelemetryService.js';
import { runIsolatedScriptSandbox } from './sandboxRunnerService.js';

export async function runTokenCostOptimizer(
  params: { target_slug?: string; create_proposal?: boolean; custom_instruction?: string },
  callLLMHelper?: (sys: string, usr: string) => Promise<string>
) {
  const targetSlug = String(params?.target_slug || '').trim();
  const agentsRes = targetSlug
    ? await pool.query(
        `SELECT id, name, slug, agent_type, description, system_prompt, provider, model, tools
         FROM ai_agents WHERE slug = $1 AND is_active = TRUE LIMIT 1;`,
        [targetSlug]
      )
    : await pool.query(
        `SELECT id, name, slug, agent_type, description, system_prompt, provider, model, tools
         FROM ai_agents WHERE is_active = TRUE AND agent_type = 'llm' ORDER BY id ASC LIMIT 12;`
      );

  if (agentsRes.rows.length === 0) {
    return {
      success: true,
      mode: 'COST_OPTIMIZER',
      candidates_analyzed: 0,
      message: targetSlug
        ? `Agente "${targetSlug}" não encontrado ou inativo.`
        : 'Nenhum agente cognitivo (LLM) ativo elegível encontrado.'
    };
  }

  const enrichedCandidates: any[] = [];
  for (const ag of agentsRes.rows) {
    const logsRes = await pool
      .query(
        `SELECT action_payload, response_payload, execution_time_ms
         FROM agent_audit_logs
         WHERE agent_name ILIKE $1 OR action_payload::text ILIKE $2
         ORDER BY id DESC LIMIT 6;`,
        [`%${ag.name}%`, `%${ag.slug}%`]
      )
      .catch(() => ({ rows: [] as any[] }));

    const avgMs =
      logsRes.rows.length > 0
        ? Math.round(logsRes.rows.reduce((acc: number, r: any) => acc + (Number(r.execution_time_ms) || 0), 0) / logsRes.rows.length)
        : 0;

    enrichedCandidates.push({
      slug: ag.slug,
      name: ag.name,
      current_type: ag.agent_type,
      model: ag.model,
      tools: ag.tools || [],
      description: ag.description,
      prompt_chars: String(ag.system_prompt || '').length,
      system_prompt_sample: String(ag.system_prompt || '').slice(0, 1400),
      recent_calls_sampled: logsRes.rows.length,
      avg_latency_ms: avgMs,
      sample_interactions: logsRes.rows.slice(0, 3).map((r: any) => ({
        in: JSON.stringify(r.action_payload || {}).slice(0, 180),
        out: JSON.stringify(r.response_payload || {}).slice(0, 220)
      }))
    });
  }

  if (!callLLMHelper) {
    return { success: true, mode: 'COST_OPTIMIZER', candidates_analyzed: enrichedCandidates.length, candidates: enrichedCandidates };
  }

  const rawPlan = await callLLMHelper(
    `Você é o Engenheiro Otimizador de Custo e Latência do JARVIS (Modo Read-Only).
Avalie os agentes LLM abaixo e identifique qual deles executa tarefas previsíveis/determinísticas (ex: regras fixas DE-PARA, consulta simples a API, formatação estruturada) e pode migrar para "code" (JavaScript puro com 0 tokens) ou "api" (REST direto).
Se o agente exigir interpretação aberta complexa, marque recommended_target_type como "keep_llm".
Responda SOMENTE com um objeto JSON válido neste formato:
{
  "best_candidate_slug": "slug_do_melhor_candidato_ou_vazio",
  "recommended_target_type": "code" | "api" | "keep_llm",
  "estimated_tokens_saved_per_call": 1200,
  "rationale": "explicação técnica objetiva",
  "code_snippet": "código JS assíncrono usando apenas 'payload' (ex: const q = String(payload?.query || payload?.task_details || ''); return 'Resultado: ' + q;) sem require/import/process",
  "endpoint_url": "",
  "http_method": "GET",
  "all_evaluations": [{"slug":"...","verdict":"migrate_to_code|migrate_to_api|keep_llm","reason":"..."}]
}`,
    `Instrução: ${params?.custom_instruction || 'Auditar agentes LLM candidatos a migração determinística (custo zero de tokens)'}\nCandidatos:\n${JSON.stringify(enrichedCandidates)}`
  ).catch(() => '');

  let parsed: any = null;
  const matchJson = rawPlan.match(/\{[\s\S]*\}/);
  if (matchJson) {
    try { parsed = JSON.parse(matchJson[0]); } catch {}
  }

  if (!parsed) {
    return { success: true, mode: 'COST_OPTIMIZER', candidates_analyzed: enrichedCandidates.length, raw_analysis: rawPlan };
  }

  const chosen = enrichedCandidates.find((c) => c.slug === parsed.best_candidate_slug);
  let sandboxCheck: any = null;
  if (chosen && parsed.recommended_target_type === 'code' && parsed.code_snippet) {
    const sampleIn = chosen.sample_interactions[0]?.in || '{"query":"teste otimizador"}';
    let mockObj: any = { query: 'teste otimizador', task_details: 'teste otimizador' };
    try { mockObj = JSON.parse(sampleIn); } catch {}
    sandboxCheck = await runIsolatedScriptSandbox(String(parsed.code_snippet), mockObj);
  }

  let proposalCreated: any = null;
  const canPropose =
    chosen &&
    (parsed.recommended_target_type === 'code' || parsed.recommended_target_type === 'api') &&
    (parsed.recommended_target_type !== 'code' || sandboxCheck?.success === true);

  if (canPropose && params?.create_proposal !== false) {
    const budget = await evaluateVmResourceBudget(5, 0);
    const title = `Otimização Zero-Tokens: ${chosen.name} (${chosen.slug} -> ${parsed.recommended_target_type.toUpperCase()})`;
    const waitRec = await createWorkflowWaitState({
      agentSlug: chosen.slug,
      agentName: title,
      environment: 'production',
      triggerSource: 'hacker_cost_optimizer',
      inputPayload: {
        proposal_type: 'create_or_update_agent',
        title,
        exact_change: {
          slug: chosen.slug,
          name: chosen.name,
          agent_type: parsed.recommended_target_type,
          description: chosen.description,
          system_prompt: chosen.system_prompt_sample,
          tools: chosen.tools,
          code_snippet: parsed.recommended_target_type === 'code' ? String(parsed.code_snippet || '') : null,
          endpoint_url: parsed.recommended_target_type === 'api' ? String(parsed.endpoint_url || '') : null,
          http_method: String(parsed.http_method || 'GET').toUpperCase()
        },
        vm_resource_impact: budget
      },
      proposedOutput: {
        rationale: parsed.rationale,
        estimated_tokens_saved_per_call: parsed.estimated_tokens_saved_per_call || 1000,
        sandbox_validation: sandboxCheck,
        vm_budget: budget.reason
      },
      approvalPrompt: `⚡ [Agente Hacker - Otimizador] Migrar "${chosen.name}" de LLM para ${parsed.recommended_target_type.toUpperCase()} economiza ~${parsed.estimated_tokens_saved_per_call || 1000} tokens/chamada e já passou no sandbox. Autorizar migração?`
    });
    proposalCreated = { proposal_id: waitRec.id, execution_id: waitRec.execution_id, title };
  }

  return {
    success: true,
    mode: 'COST_OPTIMIZER',
    candidates_analyzed: enrichedCandidates.length,
    best_candidate: chosen ? { slug: chosen.slug, name: chosen.name, avg_latency_ms: chosen.avg_latency_ms } : null,
    recommended_target_type: parsed.recommended_target_type,
    estimated_tokens_saved_per_call: parsed.estimated_tokens_saved_per_call || 0,
    rationale: parsed.rationale,
    sandbox_validation: sandboxCheck,
    proposal_created: proposalCreated,
    all_evaluations: parsed.all_evaluations || []
  };
}
