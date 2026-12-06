import { executeDeterministicCode } from '../agents/codeRuntimeSdk.js';
// src/services/orchestrator/esteiraEspecialistas.ts
import { pool } from '../../config/database.js';
import OpenAI from 'openai';
import { emitBrainLinkEvent } from '../brainSocketService.js';
import { getEnvRegisteredPort } from '../../controllers/brainConfigController.js';
import { executeProtocolOrIntegration } from '../integrationAndProtocolService.js';
import { extractJsonActionBlocks } from '../jsonActionInterceptor.js';
import {
  SupportedProtocolOrPlatform,
  interpolateApiTemplate,
  resolveDynamicUrl,
  resolveProviderCredentials,
  sanitizeToolName
} from './brainConfigAndUtils.js';
import {
  chamarLLMCompativelOpenAI,
  limparMascaraChave,
  obterChaveContingenciaEnv
} from './motorInferencaLLM.js';
import { executarFerramentaVinculada } from './executorFerramentasFixas.js';
import { executarFanOutJoin } from './fanOutJoinEngine.js';

function buildDomainToolProperties(cleanId: string): Record<string, any> {
  const k = String(cleanId || '').toLowerCase();
  if (/(home_assistant|ha_|sensor|detector|dispositivo|luz|clima)/.test(k)) {
    return {
      entity_id: { type: 'string', description: 'ID da entidade ou vários separados por vírgula.' },
      domain: { type: 'string', description: 'Domínio HA (climate, switch, light, homeassistant).' },
      service: { type: 'string', description: 'Ação (turn_on, turn_off, toggle, set_temperature).' },
      temperature: { type: 'number', description: 'Temperatura alvo (°C).' },
      hvac_mode: { type: 'string', description: 'cool, heat, fan_only, dry, auto, off.' },
      fan_mode: { type: 'string', description: 'low, medium, high, auto, quiet.' },
      swing_mode: { type: 'string', description: 'on, off, vertical, horizontal, both.' },
      preset_mode: { type: 'string', description: 'eco, comfort, boost, sleep, away.' },
      service_data: { type: 'object', description: 'Parâmetros extras do serviço.' },
      query: { type: 'string', description: 'Filtro opcional de consulta.' }
    };
  }
  if (/(whatsapp|zap|evolution)/.test(k)) {
    return {
      action: { type: 'string', description: 'Ação (ex: send_message).' },
      number: { type: 'string', description: 'Telefone com DDI e DDD (ex: 5567991289607).' },
      telefone: { type: 'string', description: 'Telefone alternativo com DDI/DDD.' },
      nome: { type: 'string', description: 'Nome do contato.' },
      text: { type: 'string', description: 'Texto completo da mensagem.' },
      query: { type: 'string', description: 'Contexto adicional.' }
    };
  }
  if (/(calendar|agenda)/.test(k) && !/contato/.test(k)) {
    return {
      action: { type: 'string', description: 'list_events, create_event ou delete_event.' },
      summary: { type: 'string', description: 'Título do compromisso.' },
      startTime: { type: 'string', description: 'Início ISO 8601 (-04:00).' },
      endTime: { type: 'string', description: 'Término ISO 8601 (-04:00).' },
      data: { type: 'string', description: 'Data YYYY-MM-DD ou DD/MM/YYYY.' },
      horario: { type: 'string', description: 'Horário HH:mm.' },
      description: { type: 'string', description: 'Detalhes do evento.' },
      query: { type: 'string', description: 'Filtro de busca.' }
    };
  }
  if (/(gmail|email|outlook|mail)/.test(k)) {
    return {
      action: { type: 'string', description: 'read_inbox, send_email ou trash_message.' },
      query: { type: 'string', description: 'Filtro de busca ou destinatário.' },
      params: { type: 'object', description: 'Parâmetros extras (to, subject, body, messageId).' },
      text: { type: 'string', description: 'Corpo do e-mail.' }
    };
  }
  if (/(postgres|sql|mcp_)/.test(k)) {
    return {
      sql: { type: 'string', description: 'Consulta SQL completa.' },
      tool_name: { type: 'string', description: 'Ferramenta MCP (query, read_text_file, write_file, list_directory).' },
      arguments: { type: 'object', description: 'Argumentos da chamada MCP.' },
      path: { type: 'string', description: 'Caminho de arquivo/diretório.' },
      content: { type: 'string', description: 'Conteúdo textual.' },
      query: { type: 'string', description: 'Consulta textual.' }
    };
  }
  if (/(contato)/.test(k)) {
    return {
      nome: { type: 'string', description: 'Nome do contato.' },
      telefone: { type: 'string', description: 'Telefone com DDI 55 e DDD.' },
      apelidos: { type: 'array', items: { type: 'string' }, description: 'Apelidos ou vínculos.' },
      query: { type: 'string', description: 'Busca de contato.' }
    };
  }
  if (/(brapi|b3|cotac|financ|mercado)/.test(k)) {
    return {
      symbol: { type: 'string', description: 'Ticker B3 (ex: PETR4, VALE3).' },
      query: { type: 'string', description: 'Ativo ou consulta financeira.' },
      endpointPath: { type: 'string', description: 'Caminho opcional da API.' }
    };
  }
  if (/(save_to_database|dynamic)/.test(k)) {
    return {
      collectionName: { type: 'string', description: 'Nome da coleção no PostgreSQL.' },
      documentData: { type: 'object', description: 'Objeto JSON estruturado.' },
      query: { type: 'string', description: 'Filtro opcional.' }
    };
  }
  return {
    action: { type: 'string', description: 'Ação da ferramenta.' },
    query: { type: 'string', description: 'Comando ou filtro principal.' },
    params: { type: 'object', description: 'Parâmetros adicionais.' },
    method: { type: 'string', description: 'GET, POST, PUT ou DELETE.' },
    endpoint: { type: 'string', description: 'URL customizada.' },
    endpointPath: { type: 'string', description: 'Caminho de endpoint.' },
    text: { type: 'string', description: 'Texto principal.' }
  };
}

function buscarConectorResiliente(toolId: string, map: Map<string, any>): any | undefined {
  if (!toolId || !map) return undefined;
  const cleanId = sanitizeToolName(toolId);
  if (map.has(cleanId)) return map.get(cleanId);
  if (map.has(toolId)) return map.get(toolId);

  const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const alvo = norm(toolId);
  for (const [k, v] of map.entries()) {
    if (norm(k) === alvo || norm(v?.name) === alvo) {
      return v;
    }
  }
  return undefined;
}

export async function executarEsteiraEspecialistas(
  initialAgent: any,
  taskArgs: Record<string, any>,
  sessionId: string,
  identityToken: string,
  conversationThread: Array<{ role: string; content: string }>,
  serverBaseUrl: string,
  userPrompt = '',
  brainConfig?: any,
  connectorsMap?: Map<string, any>,
  options?: { singleNodeOnly?: boolean; preVisitedSlugs?: string[] }
) {
  let currentAgent = initialAgent;
  let currentPayload: any = {
    ...taskArgs,
    sessionId,
    identityToken,
    etapasAnteriores: Array.isArray(taskArgs?.etapasAnteriores) ? [...taskArgs.etapasAnteriores] : []
  };
  let hopCount = 0;
  const visitedSlugsInChain = new Set<string>(options?.preVisitedSlugs || []);
  const filaProximosSlugs: string[] = [];
  const argsDelegacaoPorSlug = new Map<string, Record<string, any>>();
  const MAX_HOPS = 6;
  const cadeiaExecucao: Array<{
    traceSteps?: any[];
    agentSlug: string;
    agentName: string;
    agentType?: string;
    responseInstruction?: string;
    output: any;
    executedTools?: string[];
  }> = [];

  const map = connectorsMap || new Map<string, any>();

  const trilhaCadeiaGlobal: any[] = [];
  let eloAnteriorSlug = 'jarvis_core';

  const __chamadasExecutadasNoTurno = new Set<string>(); // __DEDUP_TOOL_LOOP__
  while (currentAgent && hopCount < MAX_HOPS) {
    if (visitedSlugsInChain.has(currentAgent.slug)) {
      console.warn(`🛑 [Anti-Loop] Agente ${currentAgent.slug} já executado nesta cadeia. Avançando fila.`);
      const nextFromQueue = filaProximosSlugs.shift();
      if (nextFromQueue) {
        const nextRes = await pool
          .query(`SELECT * FROM ai_agents WHERE LOWER(slug) = LOWER($1) AND is_active = true LIMIT 1;`, [nextFromQueue])
          .catch(() => ({ rows: [] as any[] }));
        currentAgent = nextRes.rows[0] || null;
        continue;
      }
      break;
    }
    visitedSlugsInChain.add(currentAgent.slug);

    const inicioTrilhaElo = trilhaCadeiaGlobal.length;

    trilhaCadeiaGlobal.push({
      step: trilhaCadeiaGlobal.length + 1,
      kind: 'agent',
      slug: currentAgent.slug,
      name: currentAgent.name,
      nodeType: currentAgent.agent_type || 'llm',
      parentSlug: eloAnteriorSlug,
      status: 'ok'
    });
    hopCount++;

    try {
      emitBrainLinkEvent({
        axon_id: `axon_${currentAgent.slug}`,
        source_dendrite:
          hopCount === 1 ? 'jarvis_core' : cadeiaExecucao[cadeiaExecucao.length - 1].agentSlug,
        target_dendrite: currentAgent.slug,
        direction: 'FORWARD',
        neurotransmitter_type: 'ADRENALINA',
        intensity: 0.95,
        metadata: { agentName: currentAgent.name, hop: hopCount }
      } as any);
    } catch {}

    let stepOutput: any = null;
    const resultadosBrutosFerramentas: any[] = [];
    const agentType = (currentAgent.agent_type || 'llm').toLowerCase();
    const promptText =
      typeof currentPayload === 'string'
        ? currentPayload
        : currentPayload?.task_details || currentPayload?.query || userPrompt;

    // Rota 1: Script de Código Determinístico (Zero Tokens)
    if (agentType === 'code' && (currentAgent.code_snippet || currentAgent.script_code)) {
      try {
        const codeToRun = currentAgent.code_snippet || currentAgent.script_code;
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const fn = ((__code: string) => async (__p: any, __e: any) => executeDeterministicCode(__code, __p, typeof __e === 'object' && __e !== null ? __e : { environment: __e }, false))( codeToRun);
        let portaAtiva = 3333;
        try {
          portaAtiva = typeof getEnvRegisteredPort === 'function' ? getEnvRegisteredPort() : 3333;
        } catch {
          portaAtiva = 3333;
        }
        stepOutput = await fn(
          { ...currentPayload, query: promptText, userPrompt },
          { BASE_URL: serverBaseUrl, PORT: portaAtiva }
        );
      } catch (err: any) {
        stepOutput = { error: `Falha no nó code (${currentAgent.name}): ${err.message}` };
      }
    }
    // Rota 2: Endpoint API / Webhook Direto
    else if (agentType === 'api' && currentAgent.endpoint_url) {
      const rawUrl = resolveDynamicUrl(currentAgent.endpoint_url || '', serverBaseUrl);
      const targetUrl = interpolateApiTemplate(rawUrl, userPrompt, currentPayload);

      let customBodyParams: Record<string, any> = {};
      const bodyTemplate = currentAgent.payload_template || currentAgent.code_snippet;
      if (bodyTemplate && String(bodyTemplate).trim().startsWith('{')) {
        try {
          customBodyParams = JSON.parse(
            interpolateApiTemplate(String(bodyTemplate), userPrompt, currentPayload)
          );
        } catch {
          customBodyParams = { raw_payload: bodyTemplate };
        }
      }

      const rawApiResult = await executeProtocolOrIntegration(currentAgent, {
        protocol: 'rest_api' as SupportedProtocolOrPlatform,
        endpoint: targetUrl,
        method: currentAgent.http_method || 'GET',
        body: {
          ...(currentAgent.protocol_config || {}),
          ...currentPayload,
          ...customBodyParams
        },
        prompt: userPrompt
      });

      stepOutput = {
        extractionInstruction:
          currentAgent.system_prompt || 'Apresente os dados retornados de forma clara.',
        apiResponse: rawApiResult
      };
    }
    // Rota 3: Especialista Cognitivo LLM (Multi-turn Tool Calling com Contrato Universal)
    else {
      const _precisaAgenda = /(whatsapp|gmail|email|mail|calendar|agenda|contato|contact|sql|postgres|mensagem|recado)/i.test(
        `${currentAgent.slug || ''} ${currentAgent.name || ''} ${JSON.stringify(currentAgent.tools || [])}`
      );
      const [specMemRes, agendaRes, epSubRes, lpSubRes] = await Promise.all([
        pool
          .query(
            `SELECT context_data FROM specialist_context_memory 
             WHERE session_id = $1 AND specialist_slug = $2 
             ORDER BY id DESC LIMIT 5;`,
            [sessionId, currentAgent.slug]
          )
          .catch(() => ({ rows: [] as any[] })),
        _precisaAgenda
          ? pool.query(`SELECT nome, telefone, apelidos FROM contatos_agenda WHERE LOWER(nome) IN ('matheus','mae','amor','estefana','clair','amanda','jorginho') OR EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(translate(LOWER($1),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc'),'[^a-z0-9]+')) w WHERE length(w)>=3 AND (translate(LOWER(nome),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%'||w||'%' OR translate(LOWER(COALESCE(array_to_string(apelidos,' '),'')),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%'||w||'%')) ORDER BY nome ASC LIMIT 15;`, [String(promptText || userPrompt)]).catch(() => ({ rows: [] as any[] }))
          : Promise.resolve({ rows: [] as any[] }),
        pool
          .query(`SELECT categoria, titulo, conteudo FROM jarvis_episodic_memory WHERE expires_at > NOW() ORDER BY created_at DESC LIMIT 6;`)
          .catch(() => ({ rows: [] as any[] })),
        pool
          .query(`SELECT title, content FROM vector_documents WHERE category = 'permanente' ORDER BY id DESC LIMIT 6;`)
          .catch(() => ({ rows: [] as any[] }))
      ]);

      const resumoContatosSubagente = agendaRes.rows
        .map((c: any) => `${c.nome}: ${c.telefone} (${(c.apelidos || []).join(', ')})`)
        .join(' | ');

      const resumoMemoriaTecnica = specMemRes.rows
        .reverse()
        .map((r: any) => JSON.stringify(r.context_data))
        .join('\n');

      const contextoEtapasAnteriores =
        Array.isArray(currentPayload?.etapasAnteriores) && currentPayload.etapasAnteriores.length > 0
          ? '\n\n[DADOS JÁ COLETADOS PELOS AGENTES ANTERIORES NESTA CADEIA]:\n' +
            currentPayload.etapasAnteriores
              .map(
                (e: any, i: number) =>
                  `${i + 1}. ${e.especialista}: ${
                    typeof e.resultado === 'string' ? e.resultado : JSON.stringify(e.resultado)
                  }`
              )
              .join('\n')
          : '';

      const contextoEnriquecidoSubagente = [
        currentAgent.system_prompt || `Você é o especialista ${currentAgent.name}.`,
        contextoEtapasAnteriores,
        resumoContatosSubagente ? `\n[CONTACTOS SALVOS NA AGENDA]: ${resumoContatosSubagente}` : '',
        resumoMemoriaTecnica ? `\n[SUAS ÚLTIMAS EXECUÇÕES NESTA SESSÃO]:\n${resumoMemoriaTecnica}` : '',
        (epSubRes?.rows || []).length ? `\n[MEMÓRIA DE MÉDIO PRAZO ATIVA]:\n` + (epSubRes?.rows || []).map((e: any) => `- [${e.categoria}] ${e.titulo}: ${e.conteudo}`).join('\n') : '',
        (lpSubRes?.rows || []).length ? `\n[MEMÓRIA DE LONGO PRAZO]:\n` + (lpSubRes?.rows || []).map((d: any) => `- [${d.title || 'Fato'}] ${d.content}`).join('\n') : ''
      ]
        .filter(Boolean)
        .join('\n');

      let enabledTools: string[] = [];
      if (Array.isArray(currentAgent.tools)) {
        enabledTools = currentAgent.tools;
      } else if (typeof currentAgent.tools === 'string') {
        try {
          enabledTools = JSON.parse(currentAgent.tools || '[]');
        } catch {
          enabledTools = [];
        }
      }

      const specialistTools: OpenAI.Chat.Completions.ChatCompletionTool[] = enabledTools.map(
        (tId: string) => {
          const cleanId = sanitizeToolName(tId);
          const conn = buscarConectorResiliente(tId, map);
          return {
            type: 'function',
            function: {
              name: cleanId,
              description:
                (conn?.description || conn?.config?.description || '').trim() || `Executa a ferramenta ${conn?.name || cleanId}.`,
              parameters: {
                type: 'object',
                properties: buildDomainToolProperties(cleanId)
              }
            }
          };
        }
      );

      const provAgente = (
        currentAgent.provider ||
        brainConfig?.provider ||
        'groq'
      ).toLowerCase();
      const modeloAgente =
        currentAgent.model || brainConfig?.model || 'llama-3.3-70b-versatile';
      const chaveAgente =
        limparMascaraChave(currentAgent.api_key) ||
        limparMascaraChave(brainConfig?.saved_keys?.[provAgente]) ||
        limparMascaraChave(brainConfig?.api_key) ||
        obterChaveContingenciaEnv(provAgente);

      const credenciaisResolvidas = resolveProviderCredentials(
        provAgente,
        chaveAgente,
        currentAgent.base_url || brainConfig?.base_url || '',
        modeloAgente
      );

      const mensagensEspecialista: any[] = [
        {
          role: 'system',
          content: `${contextoEnriquecidoSubagente}

REGRAS TÉCNICAS DE EXECUÇÃO DE FERRAMENTAS:
1. [FERRAMENTAS AUTORIZADAS — USE EXCLUSIVAMENTE ESTAS]:
${enabledTools.map((tId: string) => { const cid = sanitizeToolName(tId); const c = buscarConectorResiliente(tId, map); const desc = (c?.description || c?.config?.description || 'Sem descrição').trim(); return `   - ${cid}: ${desc}`; }).join('\n') || '   - Nenhuma ferramenta externa.'}
   Escolha SEMPRE a ferramenta cuja descrição corresponde exatamente à ação pedida (ex: leitura/sensor vs. acionamento/envio).
2. Se você for o Especialista SQL / MCP PostgreSQL, passe sempre consultas SQL válidas no parâmetro "sql" (ex: SELECT nome, telefone, apelidos FROM contatos_agenda;).
3. Utilize os dados em [DADOS JÁ COLETADOS PELOS AGENTES ANTERIORES NESTA CADEIA] ou [CONTACTOS SALVOS NA AGENDA] sempre que disponíveis.
4. Para acionar mais de uma lâmpada ou dispositivo no mesmo cómodo, envie ambos os IDs separados por vírgula em "entity_id" ou realize chamadas separadas.
5. NUNCA exiba código JSON cru na resposta final ao utilizador. Responda sempre em português natural, claro e direto.`
        },
        ...conversationThread.slice(-8),
        {
          role: 'user',
          content: currentPayload?.__isMultiBranch ? `[ESCOPO ESTRITO DESTE RAMO]: Execute EXCLUSIVAMENTE a tarefa abaixo e ignore tarefas de outros especialistas.

Sua tarefa agora: ${typeof promptText === 'string' ? promptText : JSON.stringify(promptText)}${contextoEtapasAnteriores}` : `Solicitação original integral do utilizador:
"${userPrompt}"

Tarefa específica para você agora: ${
            typeof promptText === 'string' ? promptText : JSON.stringify(promptText)
          }${contextoEtapasAnteriores}`
        }
      ];

      const MAX_TOOL_TURNS = provAgente === 'ollama' ? 3 : 8;
      let turnoAtual = 0;
      let respostaTextualEspecialista = '';

      while (turnoAtual < MAX_TOOL_TURNS) {
        turnoAtual++;

        const specCompletion: any = await chamarLLMCompativelOpenAI({
          provider: credenciaisResolvidas.provider,
          model: credenciaisResolvidas.model,
          apiKey: credenciaisResolvidas.apiKey,
          baseUrl: credenciaisResolvidas.baseURL,
          messages: mensagensEspecialista,
          tools: specialistTools.length > 0 ? specialistTools : undefined,
          temperature: Number(currentAgent.temperature ?? 0.2)
        });

        const specChoice = specCompletion?.choices?.[0]?.message;
        if (!specChoice) break;

        const toolCallsRecebidas = Array.isArray(specChoice.tool_calls)
          ? specChoice.tool_calls
          : [];

        if (toolCallsRecebidas.length > 0) {
          mensagensEspecialista.push({
            role: 'assistant',
            content: specChoice.content || '',
            tool_calls: toolCallsRecebidas
          });

          const _allowedPre = new Set(enabledTools.map((t: string) => sanitizeToolName(t)));
          const _execOneTool = async (tc: any) => {
            const fnName = sanitizeToolName(tc.function?.name || '');
            let fnArgs: Record<string, any> = {};
            try { fnArgs = JSON.parse(tc.function?.arguments || '{}'); }
            catch { fnArgs = { query: tc.function?.arguments || userPrompt }; }

            if (currentPayload?.symbol && !fnArgs.symbol) fnArgs.symbol = currentPayload.symbol;

            const sigChamada = currentAgent.slug + '::' + fnName + '::' + JSON.stringify(fnArgs);
            if (__chamadasExecutadasNoTurno.has(sigChamada)) {
              return {
                tcId: tc.id,
                fnName,
                fnArgs,
                skipped: true,
                resultadoTool: { status: 'skipped_duplicate', message: 'A ferramenta ' + fnName + ' já foi executada com os mesmos parâmetros neste turno. Use o resultado anterior.' }
              };
            }
            __chamadasExecutadasNoTurno.add(sigChamada);

            // Guarda de Risco Crítico: bloqueia apenas SQL destrutivo no PostgreSQL sem confirmação
            const sqlText = String(fnArgs?.sql || fnArgs?.arguments?.sql || '');
            if (sqlText) {
              const sqlDestrutivo = /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i.test(sqlText) ||
                (/\bdelete\s+from\b/i.test(sqlText) && !/\bwhere\b/i.test(sqlText));
              const confirmouSql = /\b(confirmo\s+risco|autorizo\s+risco|pode\s+apagar\s+tudo)\b/i.test(userPrompt);
              if (sqlDestrutivo && !confirmouSql) {
                return {
                  tcId: tc.id,
                  fnName,
                  fnArgs,
                  skipped: false,
                  resultadoTool: { status: 'error', blocked_system_risk: true, error: 'SQL destrutivo bloqueado por proteção do banco de dados. Solicite confirmação explícita de Matheus.' }
                };
              }
            }

            try {
              emitBrainLinkEvent({
                axon_id: `axon_${currentAgent.slug}_${fnName}`,
                source_dendrite: currentAgent.slug,
                target_dendrite: fnName,
                source: currentAgent.slug,
                target: fnName,
                direction: 'FORWARD',
                neurotransmitter_type: 'ACETILCOLINA',
                intensity: 1.0,
                metadata: { agentSlug: currentAgent.slug, toolName: fnName, status: 'executing' }
              } as any);
            } catch {}

            const subagenteAlvoRes = (!map.has(fnName) && !_allowedPre.has(fnName))
              ? await pool
                  .query(`SELECT * FROM ai_agents WHERE is_active = true AND (LOWER(slug) = LOWER($1) OR REPLACE(LOWER(slug), '-', '_') = LOWER($1)) LIMIT 1;`, [fnName])
                  .catch(() => ({ rows: [] as any[] }))
              : { rows: [] as any[] };

            let resultadoTool: any;
            if (subagenteAlvoRes.rows.length > 0 && subagenteAlvoRes.rows[0].slug !== currentAgent.slug && !map.has(fnName)) {
              const subAlvo = subagenteAlvoRes.rows[0];
              if (!visitedSlugsInChain.has(subAlvo.slug)) filaProximosSlugs.push(subAlvo.slug);
              resultadoTool = {
                status: 'delegated_to_subagent',
                subagent: subAlvo.slug,
                message: `Tarefa encaminhada para o subagente ${subAlvo.name} na sequência imediata.`
              };
            } else {
              if (_allowedPre.size > 0 && !_allowedPre.has(fnName)) {
                resultadoTool = {
                  status: 'error',
                  error: `Ferramenta "${fnName}" não está habilitada neste especialista. Use SOMENTE uma das permitidas: [${Array.from(_allowedPre).join(', ')}].`
                };
              } else {
                resultadoTool = await executarFerramentaVinculada(
                  fnName,
                  fnArgs,
                  typeof promptText === 'string' ? promptText : userPrompt,
                  map,
                  serverBaseUrl
                );
              }
              trilhaCadeiaGlobal.push({
                step: trilhaCadeiaGlobal.length + 1,
                kind: 'tool',
                slug: fnName,
                name: fnName,
                parentSlug: currentAgent.slug,
                status: resultadoTool?.error || resultadoTool?.success === false ? 'error' : 'ok'
              });
            }
            return { tcId: tc.id, fnName, fnArgs, skipped: false, resultadoTool };
          };

          const _toolOutcomes = toolCallsRecebidas.length > 1
            ? await Promise.all(toolCallsRecebidas.slice(0, 6).map((tc: any) => _execOneTool(tc)))
            : [await _execOneTool(toolCallsRecebidas[0])];

          for (const oc of _toolOutcomes) {
            if (!oc.skipped) {
              resultadosBrutosFerramentas.push({ tool: oc.fnName, args: oc.fnArgs, result: oc.resultadoTool });
            }
            mensagensEspecialista.push({
              role: 'tool',
              tool_call_id: oc.tcId,
              name: oc.fnName,
              content: JSON.stringify(oc.resultadoTool)
            });
          }
          continue;
        }

        // Fallback: bloco JSON em texto tentando invocar uma tool
        const textoConteudo = String(specChoice.content || '').trim();
        const blocosJson = extractJsonActionBlocks(textoConteudo);
        if (blocosJson.length > 0 && enabledTools.length > 0 && turnoAtual === 1) {
          for (const bloco of blocosJson) {
            const bObj: any = (bloco as any)?.parsed || bloco;
            const toolAlvo = sanitizeToolName(
              bObj.slug || bObj.tool || bObj.name || enabledTools[0]
            );
            const argsBloco = bObj.payload || bObj.params || bObj.arguments || bObj;

            try {
              emitBrainLinkEvent({
                axon_id: `axon_${currentAgent.slug}_${toolAlvo}`,
                source_dendrite: currentAgent.slug,
                target_dendrite: toolAlvo,
                source: currentAgent.slug,
                target: toolAlvo,
                direction: 'FORWARD',
                neurotransmitter_type: 'ACETILCOLINA',
                intensity: 1.0,
                metadata: { agentSlug: currentAgent.slug, toolName: toolAlvo, status: 'executing' }
              } as any);
            } catch {}

            const resFallback = await executarFerramentaVinculada(
              toolAlvo,
              argsBloco,
              typeof promptText === 'string' ? promptText : userPrompt,
              map,
              serverBaseUrl
            );

            trilhaCadeiaGlobal.push({
              step: trilhaCadeiaGlobal.length + 1,
              kind: 'tool',
              slug: toolAlvo,
              name: toolAlvo,
              parentSlug: currentAgent.slug,
              status: resFallback?.error || resFallback?.success === false ? 'error' : 'ok'
            });

            resultadosBrutosFerramentas.push({
              tool: toolAlvo,
              args: argsBloco,
              result: resFallback
            });
          }

          mensagensEspecialista.push({
            role: 'assistant',
            content: textoConteudo
          });
          mensagensEspecialista.push({
            role: 'user',
            content: `[SISTEMA - RESULTADO REAL DAS FERRAMENTAS EXECUTADAS]:\n${JSON.stringify(
              resultadosBrutosFerramentas
            )}\n\nResponda agora ao utilizador em linguagem natural e direta (sem JSON), confirmando o resultado.`
          });
          continue;
        }

        respostaTextualEspecialista = textoConteudo;
        break;
      }

      if (!respostaTextualEspecialista && resultadosBrutosFerramentas.length > 0) {
        const sinteseFinal: any = await chamarLLMCompativelOpenAI({
          provider: credenciaisResolvidas.provider,
          model: credenciaisResolvidas.model,
          apiKey: credenciaisResolvidas.apiKey,
          baseUrl: credenciaisResolvidas.baseURL,
          messages: [
            ...mensagensEspecialista,
            {
              role: 'user',
              content:
                'Com base nos resultados das ferramentas acima, dê a resposta final curta e natural ao utilizador.'
            }
          ],
          temperature: 0.2
        }).catch(() => null);

        respostaTextualEspecialista =
          sinteseFinal?.choices?.[0]?.message?.content?.trim() ||
          JSON.stringify(resultadosBrutosFerramentas);
      }

      stepOutput = respostaTextualEspecialista || resultadosBrutosFerramentas;
    }

    pool
      .query(
        `INSERT INTO specialist_context_memory (session_id, specialist_slug, context_data) VALUES ($1, $2, $3);`,
        [sessionId, currentAgent.slug, JSON.stringify({ lastInput: String(promptText || '').slice(0, 400), lastOutput: (typeof stepOutput === 'string' ? stepOutput : JSON.stringify(stepOutput)).slice(0, 1200) })]
      )
      .catch(() => {});

    const executedTools = Array.from(new Set(resultadosBrutosFerramentas.map((r) => r.tool)));

    eloAnteriorSlug = currentAgent.slug;
    cadeiaExecucao.push({
      traceSteps: trilhaCadeiaGlobal.slice(inicioTrilhaElo),
      agentSlug: currentAgent.slug,
      agentName: currentAgent.name,
      agentType: currentAgent.agent_type || 'llm',
      responseInstruction: currentAgent.system_prompt,
      output: stepOutput,
      executedTools
    });

    try {
      emitBrainLinkEvent({
        axon_id: `axon_${currentAgent.slug}_return`,
        source_dendrite: currentAgent.slug,
        target_dendrite: 'jarvis_core',
        direction: 'BACKWARD',
        neurotransmitter_type: 'DOPAMINA',
        intensity: 0.9,
        metadata: { agentName: currentAgent.name, completed: true }
      } as any);
    } catch {}

    if (options?.singleNodeOnly) { currentAgent = null; continue; }
    const nextSingle = (currentAgent.next_agent_slug || '').trim();
    let nextMulti: string[] = [];
    if (Array.isArray(currentAgent.next_agent_slugs)) {
      nextMulti = currentAgent.next_agent_slugs;
    } else if (typeof currentAgent.next_agent_slugs === 'string') {
      try {
        nextMulti = JSON.parse(currentAgent.next_agent_slugs || '[]');
      } catch {
        nextMulti = [];
      }
    }

    for (const candidateSlug of [nextSingle, ...nextMulti]) {
      const cleanCand = String(candidateSlug || '').trim();
      if (
        cleanCand &&
        cleanCand.toLowerCase() !== currentAgent.slug.toLowerCase() &&
        !visitedSlugsInChain.has(cleanCand) &&
        !filaProximosSlugs.includes(cleanCand)
      ) {
        filaProximosSlugs.push(cleanCand);
      }
    }

    if (filaProximosSlugs.length > 1) {
      const ramos = filaProximosSlugs.splice(0, filaProximosSlugs.length);
      const etapasBase = [
        ...(Array.isArray(currentPayload?.etapasAnteriores) ? currentPayload.etapasAnteriores : []),
        { especialista: `${currentAgent.name} (${currentAgent.slug})`, resultado: stepOutput }
      ];
      const foRes = await executarFanOutJoin({
        parentAgent: currentAgent,
        branchSlugs: ramos,
        basePayload: { ...currentPayload, previousAgent: currentAgent.slug, previousOutput: stepOutput, etapasAnteriores: etapasBase, userPrompt },
        visitedSlugs: visitedSlugsInChain,
        executeBranch: async (branchAg, branchPay) => {
          const sub = await executarEsteiraEspecialistas(branchAg, branchPay, sessionId, identityToken, conversationThread, serverBaseUrl, userPrompt, brainConfig, map, { singleNodeOnly: true, preVisitedSlugs: Array.from(visitedSlugsInChain).filter((sl) => sl.toLowerCase() !== String(branchAg.slug).toLowerCase()) });
          const last = sub[0];
          return { output: last?.output, executedTools: last?.executedTools, traceSteps: last?.traceSteps };
        }
      });
      cadeiaExecucao.push(...foRes.branchEntries);
      if (foRes.joinAgent) {
        eloAnteriorSlug = "fanout_join";
        currentAgent = foRes.joinAgent;
        currentPayload = foRes.mergedPayload;
        continue;
      }
      currentAgent = null;
      continue;
    }
    const proximoSlugDaFila = filaProximosSlugs.shift();
    if (proximoSlugDaFila) {
      const nextRes = await pool
        .query(`SELECT * FROM ai_agents WHERE LOWER(slug) = LOWER($1) AND is_active = true LIMIT 1;`, [
          proximoSlugDaFila
        ])
        .catch(() => ({ rows: [] as any[] }));

      if (nextRes.rows.length > 0) {
        const etapasAcumuladas = [
          ...(Array.isArray(currentPayload?.etapasAnteriores) ? currentPayload.etapasAnteriores : []),
          {
            especialista: `${currentAgent.name} (${currentAgent.slug})`,
            resultado: stepOutput
          }
        ];

        currentAgent = nextRes.rows[0];
        const argsDelegados = argsDelegacaoPorSlug.get(String(currentAgent.slug || '').toLowerCase()) || {};
        currentPayload = {
          ...currentPayload,
          ...argsDelegados,
          previousAgent: cadeiaExecucao[cadeiaExecucao.length - 1].agentSlug,
          previousOutput: stepOutput,
          etapasAnteriores: etapasAcumuladas,
          task_details:
            typeof stepOutput === 'string'
              ? `${userPrompt}\n\n[Dados obtidos na etapa anterior por ${eloAnteriorSlug}]: ${stepOutput}`
              : JSON.stringify(stepOutput),
          userPrompt
        };
        continue;
      }
    }

    currentAgent = null;
  }

  return cadeiaExecucao;
}

export const executeSpecialistPipeline = executarEsteiraEspecialistas;
export const executeSpecialistNode = executarEsteiraEspecialistas;
export const executeAgentChain = executarEsteiraEspecialistas;

export default {
  executarEsteiraEspecialistas,
  executeSpecialistPipeline,
  executeSpecialistNode,
  executeAgentChain
};
