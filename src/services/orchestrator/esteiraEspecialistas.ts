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
  if (/(detector|sensor|estado|state|leitura|ler_|consultar|status)/.test(k) && !/(acionar|control|disparar|executar|comando)/.test(k)) {
    return {
      entity_id: { type: 'string', description: 'Opcional: entity_id exatos separados por virgula para leitura.' },
      query: { type: 'string', description: 'Opcional: filtro por comodo ou nome (ex: cozinha, sala).' },
      domain_filter: { type: 'string', description: 'Opcional: filtrar por dominio (switch, light, climate, sensor).' }
    };
  }
  if (/(home_assistant|ha_|dispositivo|luz|clima)/.test(k)) {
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
  options?: { singleNodeOnly?: boolean; preVisitedSlugs?: string[]; parentSlug?: string }
) {
  let currentAgent = initialAgent;
  let currentPayload: any = {
    ...taskArgs,
    sessionId,
    identityToken,
    etapasAnteriores: Array.isArray(taskArgs?.etapasAnteriores) ? [...taskArgs.etapasAnteriores] : []
  };
  let hopCount = 0;
  const visitedSlugsInChain = new Set<string>((options?.preVisitedSlugs || []).map((sl) => String(sl || '').toLowerCase()));
  const _agoraEsteira = new Date();
  const _ctxTempoEsteira = `\n[CONTEXTO TEMPORAL ATUAL DO SISTEMA]:\n- Data e Hora Atual do Servidor: ${_agoraEsteira.toLocaleString('pt-BR', { timeZone: 'America/Campo_Grande' })}\n- ISO 8601: ${_agoraEsteira.toISOString()}\n- Fuso Horário Local: America/Campo_Grande (UTC-4)`;
  const _assegurarTempoEsteira = (sp: string) =>
    String(sp || '').includes('[CONTEXTO TEMPORAL ATUAL DO SISTEMA]') ? String(sp || '') : `${sp || ''}\n${_ctxTempoEsteira}`;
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
  let eloAnteriorSlug = options?.parentSlug || 'jarvis_core';

  const __chamadasExecutadasNoTurno = new Set<string>();
  const __contagemPorToolNoTurno = new Map<string, number>(); // __DEDUP_TOOL_LOOP__
  while (currentAgent && hopCount < MAX_HOPS) {
    if (visitedSlugsInChain.has(String(currentAgent.slug || '').toLowerCase())) {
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
    visitedSlugsInChain.add(String(currentAgent.slug || '').toLowerCase());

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
          const codeToolSlug = `code:${currentAgent.slug}`;
      resultadosBrutosFerramentas.push({ tool: codeToolSlug, args: {}, result: stepOutput });
      trilhaCadeiaGlobal.push({
        step: trilhaCadeiaGlobal.length + 1,
        kind: 'tool',
        slug: codeToolSlug,
        name: 'Script JS (Zero Tokens)',
        parentSlug: currentAgent.slug,
        mode: 'sequential',
        wave: 1,
        status: stepOutput?.error ? 'error' : 'ok'
      });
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
      const apiToolSlug = `api:${currentAgent.slug}`;
      resultadosBrutosFerramentas.push({ tool: apiToolSlug, args: {}, result: stepOutput });
      trilhaCadeiaGlobal.push({
        step: trilhaCadeiaGlobal.length + 1,
        kind: 'tool',
        slug: apiToolSlug,
        name: `REST ${currentAgent.http_method || 'GET'}`,
        parentSlug: currentAgent.slug,
        mode: 'sequential',
        wave: 1,
        status: rawApiResult?.error || rawApiResult?.success === false ? 'error' : 'ok'
      });
    }
    // Rota 3: Especialista Cognitivo LLM (Multi-turn Tool Calling com Contrato Universal)
    else {
      const _precisaAgenda = /(whatsapp|gmail|email|mail|calendar|agenda|contato|contact|sql|postgres|mensagem|recado)/i.test(
        `${currentAgent.slug || ''} ${currentAgent.name || ''} ${JSON.stringify(currentAgent.tools || [])}`
      );
      const _precisaMemPessoal = /(whatsapp|calendar|agenda|pessoal|assistente|memor|saude|rotina|tarefa|docs|drive|financ|gasto|reuni)/i.test(`${currentAgent.slug || ''} ${currentAgent.name || ''} ${JSON.stringify(currentAgent.tools || [])}`);
      const [specMemRes, agendaRes, epSubRes, lpSubRes] = await Promise.all([
        pool
          .query(
            `SELECT context_data FROM specialist_context_memory 
             WHERE session_id = $1 AND specialist_slug = $2 
             ORDER BY id DESC LIMIT 2;`,
            [sessionId, currentAgent.slug]
          )
          .catch(() => ({ rows: [] as any[] })),
        _precisaAgenda
          ? pool.query(`SELECT nome, telefone, apelidos FROM contatos_agenda WHERE LOWER(nome) IN ('matheus','mae','amor','estefana','clair','amanda','jorginho') OR EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(translate(LOWER($1),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc'),'[^a-z0-9]+')) w WHERE length(w)>=3 AND (translate(LOWER(nome),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%'||w||'%' OR translate(LOWER(COALESCE(array_to_string(apelidos,' '),'')),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%'||w||'%')) ORDER BY nome ASC LIMIT 15;`, [String(promptText || userPrompt)]).catch(() => ({ rows: [] as any[] }))
          : Promise.resolve({ rows: [] as any[] }),
        pool
          .query(`SELECT categoria, titulo, LEFT(conteudo, 280) AS conteudo FROM jarvis_episodic_memory WHERE expires_at > NOW() ORDER BY created_at DESC LIMIT 4;`)
          .catch(() => ({ rows: [] as any[] })),
        pool
          .query(`SELECT title, LEFT(content, 280) AS content FROM vector_documents WHERE category = 'permanente' ORDER BY id DESC LIMIT 4;`)
          .catch(() => ({ rows: [] as any[] }))
      ]);

      const resumoContatosSubagente = agendaRes.rows
        .map((c: any) => `${c.nome}: ${c.telefone} (${(c.apelidos || []).join(', ')})`)
        .join(' | ');

      const resumoMemoriaTecnica = specMemRes.rows
        .reverse()
        .map((r: any) => JSON.stringify(r.context_data).slice(0, 350))
        .join('\n');

      const _promptJaTemEtapas = String(promptText || '').includes('[DADOS OBTIDOS NAS ETAPAS ANTERIORES');
      const contextoEtapasAnteriores =
        !_promptJaTemEtapas && Array.isArray(currentPayload?.etapasAnteriores) && currentPayload.etapasAnteriores.length > 0
          ? '\n\n[DADOS JÁ COLETADOS PELOS AGENTES ANTERIORES NESTA CADEIA]:\n' +
            currentPayload.etapasAnteriores
              .map((e: any, i: number) => `${i + 1}. ${e.especialista}: ${(typeof e.resultado === 'string' ? e.resultado : JSON.stringify(e.resultado)).slice(0, 2000)}`)
              .join('\n')
          : '';

      const contextoEnriquecidoSubagente = [
        currentAgent.system_prompt || `Você é o especialista ${currentAgent.name}.`,
        contextoEtapasAnteriores,
        resumoContatosSubagente ? `\n[CONTACTOS SALVOS NA AGENDA]: ${resumoContatosSubagente}` : '',
        resumoMemoriaTecnica ? `\n[SUAS ÚLTIMAS EXECUÇÕES NESTA SESSÃO]:\n${resumoMemoriaTecnica}` : '',
        (_precisaMemPessoal && (epSubRes?.rows || []).length) ? `\n[MEMÓRIA DE MÉDIO PRAZO]:\n` + (epSubRes?.rows || []).slice(0, 4).map((e: any) => `- [${e.categoria}] ${e.titulo}: ${String(e.conteudo || '').slice(0, 180)}`).join('\n') : '',
        (_precisaMemPessoal && (lpSubRes?.rows || []).length) ? `\n[MEMÓRIA DE LONGO PRAZO]:\n` + (lpSubRes?.rows || []).slice(0, 4).map((d: any) => `- [${d.title || 'Fato'}] ${String(d.content || '').slice(0, 180)}`).join('\n') : '',
        `\n[DATA/HORA LOCAL]: ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Campo_Grande', dateStyle: 'short', timeStyle: 'short' })} (UTC-4)`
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
1. [FERRAMENTAS AUTORIZADAS]: [${enabledTools.map((tId: string) => sanitizeToolName(tId)).join(', ') || 'nenhuma'}]
   Escolha SEMPRE a ferramenta cuja descrição corresponde exatamente à ação pedida (ex: leitura/sensor vs. acionamento/envio).
2. Se você for o Especialista SQL / MCP PostgreSQL, passe sempre consultas SQL válidas no parâmetro "sql" (ex: SELECT nome, telefone, apelidos FROM contatos_agenda;).
3. Utilize os dados em [DADOS JÁ COLETADOS PELOS AGENTES ANTERIORES NESTA CADEIA] ou [CONTACTOS SALVOS NA AGENDA] sempre que disponíveis.
4. PARALELISMO DE FERRAMENTAS: Quando a tarefa exigir múltiplas consultas ou ações independentes nas suas ferramentas autorizadas (vários dispositivos, sensores, ativos ou buscas), emita TODAS as tool_calls no mesmo turno para execução paralela em ondas; só aguarde o turno seguinte quando uma ferramenta depender do resultado da outra.
5. NUNCA exiba código JSON cru na resposta final ao utilizador. Responda sempre em português natural, claro e direto.`
        },
        ...conversationThread.slice(currentPayload?.__isMultiBranch ? -2 : -4),
        {
          role: 'user',
          content: currentPayload?.__isMultiBranch ? `[ESCOPO ESTRITO DESTE RAMO]: Execute EXCLUSIVAMENTE a tarefa abaixo e ignore tarefas de outros especialistas.

Sua tarefa agora: ${typeof promptText === 'string' ? promptText : JSON.stringify(promptText)}` : `Solicitação original integral do utilizador:
"${userPrompt}"

Tarefa específica para você agora: ${
            typeof promptText === 'string' ? promptText : JSON.stringify(promptText)
          }`
        }
      ];

      const MAX_TOOL_TURNS = provAgente === 'ollama' ? 2 : 4;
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

        // __TOOL_WAVE_PIPELINE_V2__
        const _allowedPre = new Set(enabledTools.map((t: string) => sanitizeToolName(t)));
        const _TOOL_TIMEOUT_MS = Number(process.env.JARVIS_TOOL_TIMEOUT_MS || 25000);
        const _runToolPool = async <T>(
          tasks: Array<() => Promise<T>>,
          lim = 4
        ): Promise<PromiseSettledResult<T>[]> => {
          const out: PromiseSettledResult<T>[] = new Array(tasks.length);
          let cur = 0;
          await Promise.all(
            Array.from({ length: Math.min(lim, Math.max(tasks.length, 1)) }, async () => {
              while (cur < tasks.length) {
                const idx = cur++;
                try {
                  out[idx] = { status: 'fulfilled', value: await tasks[idx]() };
                } catch (reason) {
                  out[idx] = { status: 'rejected', reason };
                }
              }
            })
          );
          return out;
        };

        const _execOneTool = async (
          tc: any,
          execMode: 'parallel' | 'sequential' = 'sequential',
          wave = 1
        ) => {
          const tToolStart = Date.now();
          const fnName = sanitizeToolName(tc.function?.name || '');
          let fnArgs: Record<string, any> = {};
          try {
            const rawA = tc.function?.arguments;
            fnArgs = typeof rawA === 'string' ? JSON.parse(rawA || '{}') : (rawA || {});
          } catch {
            fnArgs = { query: tc.function?.arguments || userPrompt };
          }

          if (currentPayload?.symbol && !fnArgs.symbol) fnArgs.symbol = currentPayload.symbol;

          const sigChamada = currentAgent.slug + '::' + fnName + '::' + JSON.stringify(fnArgs);
          if (__chamadasExecutadasNoTurno.has(sigChamada)) {
            return {
              tcId: tc.id,
              fnName,
              fnArgs,
              skipped: true,
              resultadoTool: {
                status: 'skipped_duplicate',
                message: 'A ferramenta ' + fnName + ' já foi executada com os mesmos parâmetros neste turno. Use o resultado anterior.'
              }
            };
          }
          __chamadasExecutadasNoTurno.add(sigChamada);
        const _toolLimitKey = currentAgent.slug + '::' + fnName;
        const _toolCallsSoFar = (__contagemPorToolNoTurno.get(_toolLimitKey) || 0) + 1;
        __contagemPorToolNoTurno.set(_toolLimitKey, _toolCallsSoFar);
        const _maxCallsForTool = /(gmail|email|mail|calendar|agenda|busca_web|tavily|clima)/i.test(fnName) ? 2 : 3;
        if (_toolCallsSoFar > _maxCallsForTool) {
          return {
            tcId: tc.id,
            fnName,
            fnArgs,
            skipped: true,
            resultadoTool: {
              status: 'limit_reached',
              message: 'Limite de chamadas para ' + fnName + ' atingido (' + _maxCallsForTool + 'x). NAO rechame esta ferramenta; responda com os dados ja obtidos.'
            }
          };
        }

          // Guarda de Risco Crítico: bloqueia SQL destrutivo sem confirmação explícita
          const sqlText = String(fnArgs?.sql || fnArgs?.arguments?.sql || '');
          if (sqlText) {
            const sqlDestrutivo =
              /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i.test(sqlText) ||
              (/\bdelete\s+from\b/i.test(sqlText) && !/\bwhere\b/i.test(sqlText));
            const confirmouSql = /\b(confirmo\s+risco|autorizo\s+risco|pode\s+apagar\s+tudo)\b/i.test(userPrompt);
            if (sqlDestrutivo && !confirmouSql) {
              return {
                tcId: tc.id,
                fnName,
                fnArgs,
                skipped: false,
                resultadoTool: {
                  status: 'error',
                  blocked_system_risk: true,
                  error: 'SQL destrutivo bloqueado por proteção do banco de dados. Solicite confirmação explícita de Matheus.'
                }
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
              metadata: { agentSlug: currentAgent.slug, toolName: fnName, mode: execMode, wave, status: 'executing' }
            } as any);
          } catch {}

          const subagenteAlvoRes =
            !map.has(fnName) && !_allowedPre.has(fnName)
              ? await pool
                  .query(
                    `SELECT * FROM ai_agents WHERE is_active = true AND (LOWER(slug) = LOWER($1) OR REPLACE(LOWER(slug), '-', '_') = LOWER($1)) LIMIT 1;`,
                    [fnName]
                  )
                  .catch(() => ({ rows: [] as any[] }))
              : { rows: [] as any[] };

          let resultadoTool: any;
          if (subagenteAlvoRes.rows.length > 0 && subagenteAlvoRes.rows[0].slug !== currentAgent.slug && !map.has(fnName)) {
            const subAlvo = subagenteAlvoRes.rows[0];
              const subKey = String(subAlvo.slug || '').toLowerCase();
              if (!visitedSlugsInChain.has(subKey) && !filaProximosSlugs.some((sl) => sl.toLowerCase() === subKey)) {
                filaProximosSlugs.push(subAlvo.slug);
              }
              argsDelegacaoPorSlug.set(subKey, { ...(argsDelegacaoPorSlug.get(subKey) || {}), ...fnArgs });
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
              try {
                resultadoTool = await Promise.race([
                  executarFerramentaVinculada(
                    fnName,
                    fnArgs,
                    typeof promptText === 'string' ? promptText : userPrompt,
                    map,
                    serverBaseUrl
                  ),
                  new Promise<never>((_, rej) =>
                    setTimeout(() => rej(new Error(`Timeout (${Math.round(_TOOL_TIMEOUT_MS / 1000)}s) na ferramenta ${fnName}`)), _TOOL_TIMEOUT_MS)
                  )
                ]);
              } catch (toolErr: any) {
                const errStr = String(toolErr?.message || 'Falha inesperada na ferramenta');
                resultadoTool = {
                  status: 'error',
                  timeout: /Timeout/i.test(errStr),
                  error: errStr
                };
              }
            }

            const durToolMs = Date.now() - tToolStart;
            const _isToolTimeout =
              Boolean(resultadoTool?.timeout) || /Timeout/i.test(String(resultadoTool?.error || ''));
            const _isToolErr = Boolean(
              resultadoTool?.error ||
              resultadoTool?.success === false ||
              resultadoTool?.ok === false ||
              resultadoTool?.blocked_by_hook ||
              resultadoTool?.blocked_system_risk ||
              resultadoTool?.silent_failure_detected
            );
            const _toolStatus = _isToolTimeout ? 'timeout' : _isToolErr ? 'error' : 'ok';

            // Auto-reparo guiado (1 chance de correção de parâmetros se for erro recuperável)
            if (
              _isToolErr &&
              !resultadoTool?.blocked_by_hook &&
              !resultadoTool?.blocked_system_risk &&
              turnoAtual < MAX_TOOL_TURNS &&
              resultadoTool &&
              typeof resultadoTool === 'object' &&
              !resultadoTool._retry_hint
            ) {
              resultadoTool = {
                ...resultadoTool,
                _retry_hint:
                  'A ferramenta retornou erro real. Se o erro for parâmetro ou nome de entidade incorreto, corrija os argumentos e tente 1 única vez; se for falha externa ou bloqueio, reporte o erro real sem inventar sucesso.'
              };
            }

            const _connMeta = buscarConectorResiliente(fnName, map);
            trilhaCadeiaGlobal.push({
              step: trilhaCadeiaGlobal.length + 1,
              kind: 'tool',
              slug: fnName,
              name: _connMeta?.name || fnName,
              parentSlug: currentAgent.slug,
              mode: execMode,
              wave,
              durationMs: durToolMs,
              status: _toolStatus
            });

            try {
              emitBrainLinkEvent({
                axon_id: `axon_${currentAgent.slug}_${fnName}_done`,
                source_dendrite: fnName,
                target_dendrite: currentAgent.slug,
                source: fnName,
                target: currentAgent.slug,
                direction: 'BACKWARD',
                neurotransmitter_type: _toolStatus === 'ok' ? 'DOPAMINA' : 'ADRENALINA',
                intensity: _toolStatus === 'ok' ? 0.85 : 1.0,
                metadata: { agentSlug: currentAgent.slug, toolName: fnName, mode: execMode, wave, durationMs: durToolMs, status: _toolStatus }
              } as any);
            } catch {}
          }
          return { tcId: tc.id, fnName, fnArgs, skipped: false, resultadoTool };
        };

        const _execBatchToolsInWaves = async (calls: any[]) => {
          if (calls.length === 0) return [];
          if (calls.length === 1) return [await _execOneTool(calls[0], 'sequential', 1)];

          const focoTexto = typeof promptText === 'string' ? promptText : userPrompt;
          const _temConectorSeqTool = /\b(depois|em seguida|ap[oó]s|ent[aã]o|com base nisso|usando o resultado)\b/i.test(focoTexto);
          const _ehToolSaidaDep = (tc: any) =>
            /(whatsapp|evolution|send_message|gmail|email|outlook|mail|docs|drive|sheets|delete|remove|trash|write_file|ssh)/i.test(
              sanitizeToolName(tc?.function?.name || '')
            );

          const ordered: any[] = new Array(calls.length);
          const _runIndexed = async (items: Array<{ tc: any; idx: number }>, lim: number, mode: 'parallel' | 'sequential', wave: number) => {
            const settled = await _runToolPool(
              items.map((it) => () => _execOneTool(it.tc, mode, wave)),
              lim
            );
            items.forEach((it, k) => {
              const s = settled[k];
              if (s.status === 'fulfilled') {
                ordered[it.idx] = s.value;
              } else {
                const fn = sanitizeToolName(it.tc?.function?.name || '');
                ordered[it.idx] = {
                  tcId: it.tc?.id,
                  fnName: fn,
                  fnArgs: {},
                  skipped: false,
                  resultadoTool: { status: 'error', error: String((s as PromiseRejectedResult).reason?.message || 'Erro no pool de ferramentas') }
                };
              }
            });
          };

          const allIndexed = calls.map((tc, idx) => ({ tc, idx }));
          if (_temConectorSeqTool) {
            await _runIndexed(allIndexed, 1, 'sequential', 1);
            return ordered;
          }

          const onda1 = allIndexed.filter((it) => !_ehToolSaidaDep(it.tc));
          const onda2 = allIndexed.filter((it) => _ehToolSaidaDep(it.tc));

          if (onda1.length > 0 && onda2.length > 0) {
            await _runIndexed(onda1, 4, 'parallel', 1);
            await _runIndexed(onda2, 1, 'sequential', 2);
          } else {
            await _runIndexed(allIndexed, 4, 'parallel', 1);
          }
          return ordered;
        };

        if (toolCallsRecebidas.length > 0) {
          mensagensEspecialista.push({
            role: 'assistant',
            content: specChoice.content || '',
            tool_calls: toolCallsRecebidas
          });

          const _toolOutcomes = await _execBatchToolsInWaves(toolCallsRecebidas);

          for (const oc of _toolOutcomes) {
            if (!oc.skipped) {
              resultadosBrutosFerramentas.push({ tool: oc.fnName, args: oc.fnArgs, result: oc.resultadoTool });
            }
            mensagensEspecialista.push({
              role: 'tool',
              tool_call_id: oc.tcId,
              name: oc.fnName,
              content: (() => { const _s = JSON.stringify(oc.resultadoTool); const _lim = /(detector|sensor|estado|state|home_assistant)/i.test(oc.fnName) ? 8000 : 3500; return _s.length > _lim ? _s.slice(0, _lim) + '... [truncado]' : _s; })()
            });
          }
          const _somenteDelegacao = _toolOutcomes.length > 0 && _toolOutcomes.every((oc: any) => oc?.resultadoTool?.status === 'delegated_to_subagent');
          if (_somenteDelegacao && filaProximosSlugs.length > 0) {
            respostaTextualEspecialista = String(specChoice.content || '').trim() || `Encaminhando para ${filaProximosSlugs.join(', ')}.`;
            break;
          }
          continue;
        }

        // Fallback: bloco JSON em texto tentando invocar uma tool (com as mesmas travas e pool)
        const textoConteudo = String(specChoice.content || '').trim();
        const blocosJson = extractJsonActionBlocks(textoConteudo);
        if (blocosJson.length > 0 && enabledTools.length > 0 && turnoAtual === 1) {
          const _fbCalls = blocosJson.map((bloco: any, bi: number) => {
            const bObj: any = (bloco as any)?.parsed || bloco;
            const toolAlvo = sanitizeToolName(bObj.slug || bObj.tool || bObj.name || enabledTools[0]);
            const argsBloco = bObj.payload || bObj.params || bObj.arguments || bObj;
            return {
              id: `fb_tool_${Date.now()}_${bi}`,
              type: 'function',
              function: {
                name: toolAlvo,
                arguments: JSON.stringify(argsBloco || {})
              }
            };
          });
          const _fbOutcomes = await _execBatchToolsInWaves(_fbCalls);
          for (const oc of _fbOutcomes) {
            if (!oc.skipped) {
              resultadosBrutosFerramentas.push({ tool: oc.fnName, args: oc.fnArgs, result: oc.resultadoTool });
            }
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
        [sessionId, currentAgent.slug, JSON.stringify({ lastInput: String(promptText || '').slice(0, 220), lastOutput: (typeof stepOutput === 'string' ? stepOutput : JSON.stringify(stepOutput)).slice(0, 450) })]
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
        !visitedSlugsInChain.has(cleanCand.toLowerCase()) &&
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
          const sub = await executarEsteiraEspecialistas(branchAg, branchPay, sessionId, identityToken, conversationThread, serverBaseUrl, userPrompt, brainConfig, map, { singleNodeOnly: true, parentSlug: currentAgent.slug, preVisitedSlugs: Array.from(visitedSlugsInChain).filter((sl) => sl.toLowerCase() !== String(branchAg.slug).toLowerCase()) });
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
        const _saidaAnteriorStr = (typeof stepOutput === 'string' ? stepOutput : JSON.stringify(stepOutput)).slice(0, 2800);
        const _basePayloadSemBranch = { ...currentPayload };
        delete _basePayloadSemBranch.__isMultiBranch;
        const _instrucaoDelegada = argsDelegados?.task_details ? String(argsDelegados.task_details) : userPrompt;
        currentPayload = {
          ..._basePayloadSemBranch,
          ...argsDelegados,
          previousAgent: cadeiaExecucao[cadeiaExecucao.length - 1].agentSlug,
          previousOutput: stepOutput,
          etapasAnteriores: etapasAcumuladas,
          task_details: `${_instrucaoDelegada}\n\n[Dados obtidos na etapa anterior por ${eloAnteriorSlug}]: ${_saidaAnteriorStr}`,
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
