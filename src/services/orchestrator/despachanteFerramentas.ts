import { emitPipelineEvent } from "../brainSocketService.js";
function normalizeSlugSuffix(name: string): string {
  return String(name || '').trim().toLowerCase().replace(/_(agent|agente|tool|ferramenta|fn|v\d+)$/i, '');
}
import { executarRegistroGrafoConhecimento, executarRegistroConduta } from "./brainMetaTools.js";
import { callWebMcpTool, ensureActiveWebMcpTools } from "../webMcpService.js";
// src/services/orchestrator/despachanteFerramentas.ts
import { sanitizeToolName } from './brainConfigAndUtils.js';
import {
  createOrUpdateToolFromBrain,
  deleteToolConnectorFromBrain,
  updateAgentOrJarvisPersona,
  executeHackerSecuritySuite, executarGerenciamentoPropostasHacker,
  executarDelegacaoSubagente,
  executarGerenciamentoMemoria
} from './brainMetaTools.js';
import { saveToDatabase } from './catalogAndDatabase.js';
import {
  callOpenAICompatibleLLM,
  executeBoundTool,
  executeSpecialistPipeline
} from './llmAndPipelineRunner.js';
import { executeProtocolOrIntegration } from '../integrationAndProtocolService.js';
import { executeSshCommand, readRemoteFileViaSshToRag } from '../sshService.js';
import { runPreToolUseHooks, runPostToolUseHooks } from './toolHooksMiddleware.js';
import { extractJsonActionBlocks } from '../jsonActionInterceptor.js';

export async function processarChamadasDeFerramentas(params: {
  toolCalls: any[];
  configuracaoCerebro: any;
  contextoTemporal: string;
  textoAgenda?: string;
  agentesAtivos: any[];
  connectorsMap: Map<string, any>;
  validToolSlugs: string[];
  activeSpeakerName: string;
  sessionId: string;
  threadConversa: any[];
  userPrompt: string;
  mensagensBase: any[];
  toolsCatalogoOrquestrador?: any[];
}) {
  const trilhaExecucao: any[] = [];
  const memoryEvents: any[] = [];
  const pipelineBranches: any[] = [];
  const {
    toolCalls,
    configuracaoCerebro,
    contextoTemporal,
    textoAgenda,
    agentesAtivos,
    connectorsMap,
    validToolSlugs,
    activeSpeakerName,
    sessionId,
    threadConversa,
    userPrompt,
    toolsCatalogoOrquestrador
  } = params;

  let triggeredAgentName = configuracaoCerebro.name || 'JARVIS';
  let triggeredAgentId = 'jarvis_core';
  let triggeredNodeType = 'core';

  const toolsUsadas: string[] = [];

  const saidasFerramentasParaSintese: Array<{
    step: number;
    toolName: string;
    agentName?: string;
    responseInstruction?: string;
    result: any;
    isReadySpecialistText?: boolean;
  }> = [];

  const normalizar = (str: string) =>
    (str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');

  const toolsSubagentesParaReAct: any[] =
    Array.isArray(toolsCatalogoOrquestrador) && toolsCatalogoOrquestrador.length > 0
      ? toolsCatalogoOrquestrador
      : agentesAtivos.map((ag: any) => {
          let toolsDoAgente: string[] = [];
          if (Array.isArray(ag.tools)) toolsDoAgente = ag.tools;
          else if (typeof ag.tools === 'string') {
            try {
              toolsDoAgente = JSON.parse(ag.tools || '[]');
            } catch {
              toolsDoAgente = [];
            }
          }
          return {
            type: 'function',
            function: {
              name: sanitizeToolName(ag.slug),
              description: `${ag.description?.trim() || `Especialista ${ag.name}.`} ${
                toolsDoAgente.length > 0 ? `Ferramentas: [${toolsDoAgente.join(', ')}].` : ''
              }`,
              parameters: {
                type: 'object',
                properties: {
                  task_details: {
                    type: 'string',
                    description:
                      'Instrução detalhada do que este especialista deve fazer agora, incluindo dados obtidos nos passos anteriores.'
                  },
                  symbol: { type: 'string', description: 'Ticker quando aplicável.' },
                  query: { type: 'string', description: 'Filtro, contacto, SQL ou parâmetro.' }
                },
                required: ['task_details']
              }
            }
          };
        });

  let filaToolCallsAtual: any[] = Array.isArray(toolCalls) ? [...toolCalls] : [];
  let cicloOrquestrador = 0;
  const _inicioDespachoMs = Date.now();
  const MAX_ORCHESTRATOR_CYCLES = 3;
  let textoFinal = '';
  let autoWhatsDisparado = false;
  const assinaturasExecutadas = new Set<string>();
  const _memConsultCount = new Map<string, number>();
  let _memConsultTotal = 0;
  const limparRelatorioInterno = (txt: string) =>
    String(txt || "")
      .replace(/\n*RELAT[ÓO]RIO DE EXECU[ÇC][ÃA]O AO JARVIS:[\s\S]*$/i, "")
      .replace(/\n*SOLICITA[ÇC][ÃA]O DE DISPARO AO JARVIS:[\s\S]*$/i, "")
      .trim();

  while (filaToolCallsAtual.length > 0 && cicloOrquestrador < MAX_ORCHESTRATOR_CYCLES && (Date.now() - _inicioDespachoMs) < 62000) {
    cicloOrquestrador++;
    // __UNWRAP_DELEGATED_TOOL__
    filaToolCallsAtual = filaToolCallsAtual.map((tc: any) => {
      if (sanitizeToolName(tc?.function?.name || '') !== 'acionar_especialista') return tc;
      try {
        const rawA = tc?.function?.arguments;
        const a = typeof rawA === 'string' ? JSON.parse(rawA || '{}') : (rawA || {});
        const slugRaw = String(a.slug || a.agent_slug || a.especialista || a.agente || a.name || a.target || '').trim();
        const normT = normalizar(sanitizeToolName(slugRaw));
        let cands = normT ? agentesAtivos.filter((ag: any) => normalizar(ag.slug) === normT || normalizar(ag.name) === normT) : [];
        if (!cands.length && normT.length >= 3) cands = agentesAtivos.filter((ag: any) => normalizar(ag.slug).includes(normT) || normalizar(ag.name).includes(normT));
        if (!cands.length && /(financ|cfo|analista|b3|bolsa|invest|acao|acoes|carteira)/i.test(slugRaw)) cands = agentesAtivos.filter((ag: any) => /(cfo_buy_hold|agente_de_financas)/i.test(String(ag.slug || '')));
        cands.sort((x: any, y: any) => (String(x.agent_type || '').toLowerCase() === 'code' ? 0 : 1) - (String(y.agent_type || '').toLowerCase() === 'code' ? 0 : 1));
        const target = cands[0] ? sanitizeToolName(cands[0].slug) : sanitizeToolName(slugRaw);
        if (!target) { console.warn('[Unwrap] sem slug:', JSON.stringify(a).slice(0, 140)); return tc; }
        console.log('[Unwrap] acionar_especialista -> ' + target + ' (raw=' + slugRaw + ')');
        const { slug: _1, agent_slug: _2, especialista: _3, agente: _4, name: _5, target: _6, ...rest } = a;
        return { ...tc, function: { name: target, arguments: JSON.stringify(rest) } };
      } catch (e: any) { console.warn('[Unwrap] erro parse:', e?.message || e); return tc; }
    });

    // __FANOUT_REACT_PARALELO__
    const _temConectorSequencial = /\b(depois|em seguida|ap[oó]s|ent[aã]o|com base nisso|usando o resultado)\b/i.test(userPrompt);
    const _runPool = async <T>(tasks: Array<() => Promise<T>>, lim = 4): Promise<PromiseSettledResult<T>[]> => {
      const out: PromiseSettledResult<T>[] = new Array(tasks.length);
      let cur = 0;
      await Promise.all(Array.from({ length: Math.min(lim, tasks.length) }, async () => {
        while (cur < tasks.length) {
          const idx = cur++;
          try { out[idx] = { status: 'fulfilled', value: await tasks[idx]() }; }
          catch (reason) { out[idx] = { status: 'rejected', reason }; }
        }
      }));
      return out;
    };
    if (filaToolCallsAtual.length > 1 && !_temConectorSequencial) {
      const _pares: any[] = [];
      const _restantes: any[] = [];
      const _pedeEnvioDados = /\b(mande|manda|envie|envia|encaminhe|salve|grave)\b.*\b(isso|resultado|resumo|relat[oó]rio|dados)\b/i.test(userPrompt);
      for (const tc of filaToolCallsAtual) {
        if (tc.type !== 'function') continue;
        const fn = sanitizeToolName(tc.function?.name);
        let agArgs: Record<string, any> = {};
        try { agArgs = JSON.parse(tc.function?.arguments || '{}'); } catch { agArgs = { task_details: tc.function?.arguments }; }
        const alv = normalizar(fn);
        const ag = agentesAtivos.find((a: any) => normalizar(a.slug) === alv || normalizar(a.name) === alv);
        const _ehSaidaDep = Boolean(ag && _pedeEnvioDados && /(whatsapp|gmail|email|docs|drive|sheets)/i.test(sanitizeToolName(ag.slug)));
        if (ag && !_ehSaidaDep) {
          const subTask = String(agArgs.task_details || agArgs.query || userPrompt).trim();
          const subLabel = String(agArgs.sub_request_label || subTask).split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 72);
          agArgs.task_details = subTask;
          agArgs.query = agArgs.query || agArgs.symbol || subTask;
          agArgs.__isMultiBranch = true;
          _pares.push({ tc, ag, agArgs, subLabel });
        } else {
          _restantes.push(tc);
        }
      }
      if (_pares.length >= 2) {
        emitPipelineEvent({
          phase: 'start',
          sessionId,
          branches: _pares.map((x: any, bi: number) => ({
            branchId: `ramo_${pipelineBranches.length + bi + 1}`,
            index: pipelineBranches.length + bi + 1,
            subRequest: x.subLabel,
            agentSlug: x.ag.slug,
            agentName: x.ag.name,
            agentType: x.ag.agent_type || 'llm',
            mode: 'parallel',
            status: 'running',
            durationMs: 0,
            executedTools: [],
            steps: []
          }))
        });
        const _resParalelos = await _runPool(
          _pares.map((p: any) => async () => {
            const tB = Date.now();
          let cad: any[];
          try {
            cad = await Promise.race([
              executeSpecialistPipeline(
                { ...p.ag, system_prompt: `${p.ag.system_prompt || ''}\n${contextoTemporal}` },
                p.agArgs, sessionId, activeSpeakerName, threadConversa,
                configuracaoCerebro.server_base_url, p.agArgs.task_details, configuracaoCerebro, connectorsMap
              ),
              new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Timeout (38s) em ${p.ag.slug}`)), 38000))
            ]);
          } catch (branchErr: any) {
            const bErrMsg = String(branchErr?.message || 'Erro no ramo paralelo');
            emitPipelineEvent({
              phase: 'branch_done', sessionId,
              branch: {
                agentSlug: p.ag.slug, agentName: p.ag.name, subRequest: p.subLabel,
                status: bErrMsg.includes('Timeout') ? 'timeout' : 'error',
                durationMs: Date.now() - tB, executedTools: [], previewText: bErrMsg.slice(0, 140)
              }
            });
            throw branchErr;
          }
            const durMs = Date.now() - tB;
            const ultLive = cad[cad.length - 1];
            const prevTxt = typeof ultLive?.output === 'string'
              ? limparRelatorioInterno(ultLive.output).slice(0, 140)
              : '';
            emitPipelineEvent({
              phase: 'branch_done',
              sessionId,
              branch: {
                agentSlug: p.ag.slug,
                agentName: p.ag.name,
                subRequest: p.subLabel,
                status: 'ok',
                durationMs: durMs,
                executedTools: Array.from(new Set(cad.flatMap((e: any) => e.executedTools || []))),
                previewText: prevTxt
              }
            });
            return { cad, durationMs: durMs };
          }),
          4
        );
        _pares.forEach((p: any, idx: number) => {
          const branchId = `ramo_${pipelineBranches.length + 1}`;
          const r = _resParalelos[idx];
          const ok = r.status === 'fulfilled';
          const cad = ok ? r.value.cad : [];
          const durationMs = ok ? r.value.durationMs : 38000;
          const ult = cad[cad.length - 1];
          const errMsg = !ok ? String((r as PromiseRejectedResult).reason?.message || 'Erro') : '';
          const stBranch = ok ? 'ok' : (errMsg.includes('Timeout') ? 'timeout' : 'error');
          const out = ok ? (ult?.output ?? cad) : { error: errMsg };
          const bTools = Array.from(new Set(cad.flatMap((e: any) => e.executedTools || [])));
          toolsUsadas.push(...bTools);
          const bSteps: any[] = [];
          const rawSteps = ok && cad.length > 0
            ? cad.flatMap((elo: any) => (Array.isArray(elo.traceSteps) && elo.traceSteps.length > 0)
                ? elo.traceSteps
                : [{ kind: 'agent', slug: elo.agentSlug || p.ag.slug, name: elo.agentName || p.ag.name, nodeType: elo.agentType || 'llm', parentSlug: 'jarvis_core', status: 'ok' }])
            : [{ kind: 'agent', slug: p.ag.slug, name: p.ag.name, nodeType: p.ag.agent_type || 'llm', parentSlug: 'jarvis_core', status: stBranch }];
          for (const st of rawSteps) {
            const sObj = { ...st, step: trilhaExecucao.length + 1, branchId, subRequest: p.subLabel, mode: 'parallel' };
            trilhaExecucao.push(sObj);
            bSteps.push(sObj);
          }
          pipelineBranches.push({
            branchId, index: pipelineBranches.length + 1, subRequest: p.subLabel,
            agentSlug: p.ag.slug, agentName: p.ag.name, agentType: p.ag.agent_type || 'llm',
            mode: 'parallel', status: stBranch, durationMs, executedTools: bTools, steps: bSteps
          });
          saidasFerramentasParaSintese.push({ step: saidasFerramentasParaSintese.length + 1, toolName: p.ag.slug, agentName: `${p.ag.name} (${p.subLabel})`, result: out });
        });
        triggeredAgentName = `Orquestração Multi-Agente (${_pares.length} especialistas)`;
        triggeredAgentId = 'fanout_parallel';
        triggeredNodeType = 'core';
        filaToolCallsAtual = _restantes;
        if (filaToolCallsAtual.length === 0) {
          const _faltaEntrega = /\b(whatsapp|zap|mande|manda|envie|envia|encaminhe|google\s*docs)\b/i.test(userPrompt) && !_pares.some((p: any) => /(whatsapp|docs|drive)/i.test(p.ag.slug));
          if (!_faltaEntrega) continue;
        }
      }
    }
    const _wmcpToolsCache = await ensureActiveWebMcpTools(0).catch(() => []);
    for (const toolCall of filaToolCallsAtual) {
    // [WEBMCP_DESP_START]
    {
      const _rawFnName = String(toolCall?.function?.name || '').trim();
      const _cleanFnName = sanitizeToolName(_rawFnName);
      const _wmcpTools = _wmcpToolsCache;
      const _matchedWmcp = _wmcpTools.find(
        (wt) => wt.name === _rawFnName || sanitizeToolName(wt.name) === _cleanFnName
      );
      if (_matchedWmcp) {
        let _wmcpArgs: Record<string, any> = {};
        try {
          const _rawA = toolCall?.function?.arguments;
          _wmcpArgs = typeof _rawA === 'string' ? JSON.parse(_rawA || '{}') : (_rawA || {});
        } catch {}
        const _wmcpOut = await callWebMcpTool(_matchedWmcp.name, _wmcpArgs);
        triggeredAgentName = 'Controlador de Interface (WebMCP)';
        triggeredAgentId = _matchedWmcp.name;
        triggeredNodeType = 'api';
        toolsUsadas.push(_matchedWmcp.name);
        trilhaExecucao.push({
          step: trilhaExecucao.length + 1,
          kind: 'tool',
          slug: _matchedWmcp.name,
          name: _matchedWmcp.name,
          parentSlug: 'jarvis_core',
          status: 'ok'
        });
        const _resText =
          typeof _wmcpOut === 'string'
            ? _wmcpOut
            : _wmcpOut?.mensagem || `✅ Ação '${_matchedWmcp.name}' executada na interface.`;
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: _matchedWmcp.name,
          agentName: 'Controlador de Interface (WebMCP)',
          result: _resText,
          isReadySpecialistText: true
        });
        continue;
      }
    }
    // [WEBMCP_DESP_END]
      if (toolCall.type !== 'function') continue;

      const fnName = sanitizeToolName(toolCall.function?.name);
      console.log('⚡ [Despachante] Acionando:', fnName);
      const rawArgs = toolCall.function?.arguments || '{}';
      let argsParsed: Record<string, any> = {}
      ;
      try {
        argsParsed = JSON.parse(rawArgs);
      } catch {
        argsParsed = { task_details: rawArgs };
      }

      const assinaturaChamada = `${fnName}::${JSON.stringify(argsParsed)}`;
      if (assinaturasExecutadas.has(assinaturaChamada) && cicloOrquestrador > 1) {
        console.warn(`🛑 [Anti-Loop Orquestrador] Chamada idêntica ignorada: ${assinaturaChamada}`);
        continue;
      }
      assinaturasExecutadas.add(assinaturaChamada);
      if (fnName === 'acionar_especialista') {
        const sl = agentesAtivos.map((ag: any) => sanitizeToolName(ag.slug)).join(', ');
        saidasFerramentasParaSintese.push({ step: saidasFerramentasParaSintese.length + 1, toolName: fnName, agentName: 'Roteador', result: { status: 'error', error: 'Slug invalido em acionar_especialista. Use: ' + sl } });
        continue;
      }
      if (fnName === 'acionar_especialista') {
        const validSlugsTxt = agentesAtivos.map((ag: any) => sanitizeToolName(ag.slug)).join(', ');
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: 'acionar_especialista',
          agentName: 'Roteador de Especialistas',
          result: {
            status: 'error',
            error: 'Slug ausente ou invalido em acionar_especialista. Passe o parametro "slug" com um destes valores: ' + validSlugsTxt
          }
        });
        continue;
      }
      if (fnName === 'gerenciar_memoria_cognitiva' && String(argsParsed?.acao || '').toLowerCase() === 'consultar') {
        const _mKey = String(argsParsed?.tipo_memoria || 'all');
        const _mN = (_memConsultCount.get(_mKey) || 0) + 1;
        _memConsultCount.set(_mKey, _mN);
        _memConsultTotal++;
        if (_mN > 1 || _memConsultTotal > 2) {
          console.warn('🛑 [Anti-Loop Memoria] Consulta repetida ignorada:', _mKey);
          continue;
        }
      }

      const tickerMatch = String(userPrompt || '')
        .toUpperCase()
        .match(/\b([A-Z]{4}\d{1,2})\b/);
      if (tickerMatch && !argsParsed.symbol) {
        argsParsed.symbol = tickerMatch[1];
      }
      if (!argsParsed.task_details) {
        argsParsed.task_details = userPrompt;
      }
      if (!argsParsed.query) {
        argsParsed.query = argsParsed.symbol || userPrompt;
      }

      if (saidasFerramentasParaSintese.length > 0) {
        argsParsed.etapasAnteriores = saidasFerramentasParaSintese.map((s) => ({
          especialista: s.agentName || s.toolName,
          resultado: (typeof s.result === 'string' ? s.result : JSON.stringify(s.result)).slice(0, 2200)
        }));
        const contextoAcumuladoTexto = saidasFerramentasParaSintese
          .map((s, idx) => `[Etapa ${idx + 1} - ${s.agentName || s.toolName}]: ${(typeof s.result === "string" ? s.result : JSON.stringify(s.result)).slice(0, 2200)}`)
          .join("\n").slice(0, 5500);
        argsParsed.task_details = `${argsParsed.task_details}\n\n[DADOS OBTIDOS NAS ETAPAS ANTERIORES - USE ESTES DADOS E O CONTEÚDO ORIGINAL]:\n${contextoAcumuladoTexto}`;
      }

      // 0. Gestão Cognitiva de Memória (Curto, Médio e Longo Prazo)
      if (fnName === "registrar_licao_conduta") { const rC=await executarRegistroConduta(argsParsed).catch((e:any)=>({success:false,message:e.message})); triggeredAgentName="JARVIS (Conduta)"; triggeredAgentId="registrar_licao_conduta"; toolsUsadas.push("registrar_licao_conduta"); memoryEvents.push({ id: `cond_w_${Date.now()}`, kind: "memory", action: "write", layer: "conduta", layerLabel: "Lição de Conduta", color: "#eab308", title: String(argsParsed.regra || argsParsed.titulo || argsParsed.licao || "Lição de Conduta").slice(0, 40), status: rC?.success === false ? "error" : "ok" }); saidasFerramentasParaSintese.push({step:saidasFerramentasParaSintese.length+1,toolName:"registrar_licao_conduta",agentName:triggeredAgentName,result:rC}); continue; }
      if (fnName === "registrar_grafo_conhecimento") {
        let gArgs: any = {};
        try { gArgs = JSON.parse(toolCall.function?.arguments || "{}"); } catch {}
        const resGrafo = await executarRegistroGrafoConhecimento(gArgs).catch((e: any) => ({ success: false, message: e.message }));
        triggeredAgentName = "JARVIS (Grafo de Conhecimento)";
        triggeredAgentId = "registrar_grafo_conhecimento";
        triggeredNodeType = "core";
        toolsUsadas.push("registrar_grafo_conhecimento");
        trilhaExecucao.push({ step: trilhaExecucao.length + 1, kind: "tool", slug: "registrar_grafo_conhecimento", name: "Grafo Relacional", nodeType: "core", parentSlug: "jarvis_core", status: resGrafo.success ? "ok" : "error" });
      memoryEvents.push({ id: `kg_w_${Date.now()}`, kind: "memory", action: "write", layer: "grafo", layerLabel: "Grafo Relacional", color: "#a855f7", title: String(gArgs.source_name || gArgs.entidade || gArgs.nome || gArgs.target_name || "Nó do Grafo").slice(0, 40), status: resGrafo?.success ? "ok" : "error" });
        saidasFerramentasParaSintese.push({ step: saidasFerramentasParaSintese.length + 1, toolName: "registrar_grafo_conhecimento", agentName: "Grafo de Conhecimento Relacional", result: resGrafo.success ? resGrafo : { success: false, erro_persistencia: true, message: `FALHA AO GRAVAR NO GRAFO: ${resGrafo.message || 'erro desconhecido'}. NÃO afirme que foi gravado; informe a falha ao usuário.` } });
        continue;
      }
      if (fnName === 'gerenciar_memoria_cognitiva') {
        const tipoMem = argsParsed.tipo_memoria || 'medio_prazo';
        triggeredAgentName =
          tipoMem === 'longo_prazo'
            ? 'Memória de Longo Prazo (RAG)'
            : tipoMem === 'curto_prazo'
            ? 'Memória de Curto Prazo (Sessão)'
            : 'Memória de Médio Prazo (Episódica)';
        triggeredAgentId = 'gerenciar_memoria_cognitiva';
        triggeredNodeType = 'code';
        toolsUsadas.push('gerenciar_memoria_cognitiva');

        const resMem = await executarGerenciamentoMemoria({
          acao: argsParsed.acao || 'salvar',
          tipo_memoria: tipoMem,
          id: argsParsed.id ? Number(argsParsed.id) : undefined,
          titulo: String(argsParsed.titulo || userPrompt.slice(0, 60)),
          conteudo: String(argsParsed.conteudo || userPrompt),
          categoria: argsParsed.categoria,
          dias_validade: argsParsed.dias_validade ? Number(argsParsed.dias_validade) : undefined,
          session_id: sessionId
        });

        trilhaExecucao.push({
          step: trilhaExecucao.length + 1,
          kind: 'tool',
          slug: 'gerenciar_memoria_cognitiva',
          name: triggeredAgentName,
          parentSlug: 'jarvis_core',
          status: resMem?.success === false ? 'error' : 'ok'
        });
      memoryEvents.push({
        id: `mem_w_${tipoMem}_${Date.now()}`,
        kind: 'memory',
        action: 'write',
        layer: tipoMem,
        layerLabel: tipoMem === 'longo_prazo' ? 'Longo Prazo (RAG)' : tipoMem === 'curto_prazo' ? 'Curto Prazo' : 'Médio Prazo',
        color: tipoMem === 'longo_prazo' ? '#10b981' : tipoMem === 'curto_prazo' ? '#38bdf8' : '#f59e0b',
        title: String(argsParsed.titulo || argsParsed.conteudo || userPrompt || 'Memória').slice(0, 40),
        status: resMem?.success === false ? 'error' : 'ok'
      });

        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          agentName: triggeredAgentName,
          result: resMem
        });
        continue;
      }

      // 1. Delegação Segura para o Subagente Arquiteto
      if (fnName === 'delegar_criacao_ou_ajuste_de_subagente' || fnName === 'create_or_update_ai_agent' || fnName === 'fabrica_agentes') {
        const intencao = argsParsed.intencao_do_subagente || argsParsed.task_details || argsParsed.description || userPrompt;
        const resFabrica = await executarDelegacaoSubagente(intencao, 'usuario_direto');

        triggeredAgentName = 'Arquiteto de Agentes';
        triggeredAgentId = 'fabrica_agentes';
        triggeredNodeType = 'code';

        trilhaExecucao.push({
          step: trilhaExecucao.length + 1,
          kind: 'agent',
          slug: triggeredAgentId,
          name: triggeredAgentName,
          nodeType: 'code',
          parentSlug: 'jarvis_core',
          status: 'ok'
        });

        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          agentName: triggeredAgentName,
          result: resFabrica
        });
        continue;
      }

      // 2. Conectores e Tools Administrativas Dinâmicas
      if (fnName === 'salvar_contato_agenda') {
        triggeredAgentName = 'Agenda de Contactos';
        triggeredAgentId = 'salvar_contato_agenda';
        triggeredNodeType = 'code';
        toolsUsadas.push('salvar_contato_agenda');
        const res = await executeBoundTool(
          'salvar_contato_agenda',
          argsParsed,
          userPrompt,
          connectorsMap,
          configuracaoCerebro.server_base_url
        );
        trilhaExecucao.push({
          step: trilhaExecucao.length + 1,
          kind: 'tool',
          slug: 'salvar_contato_agenda',
          name: 'Salvar Contacto na Agenda',
          parentSlug: 'jarvis_core',
          status: 'ok'
        });
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          agentName: triggeredAgentName,
          result: res
        });
        continue;
      }

      if (fnName === 'create_or_update_tool_connector') {
        triggeredAgentName = 'JARVIS (Gestor de Conectores)';
        triggeredAgentId = 'jarvis_core';
        triggeredNodeType = 'api';
        const res = await createOrUpdateToolFromBrain(argsParsed as any);
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          result: res
        });
        continue;
      }

      if (fnName === 'delete_tool_connector') {
        triggeredAgentName = 'JARVIS (Gestor de Conectores)';
        triggeredAgentId = 'jarvis_core';
        triggeredNodeType = 'api';
        const res = await deleteToolConnectorFromBrain({ provider_key: argsParsed.provider_key });
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          result: res
        });
        continue;
      }

      if (fnName === 'update_persona_and_behavior') {
        triggeredAgentName = 'JARVIS (Memória Evolutiva)';
        triggeredAgentId = argsParsed.target_slug || 'jarvis_core';
        triggeredNodeType = 'core';
        const res = await updateAgentOrJarvisPersona({
          target_slug: argsParsed.target_slug || 'jarvis_core',
          behavior_instruction: argsParsed.behavior_instruction || userPrompt,
          replace_entire_prompt: Boolean(argsParsed.replace_entire_prompt)
        });
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          result: res
        });
        continue;
      }

    if (fnName === 'hacker_sec_agent') {
      triggeredAgentName = 'Agente Hacker'; triggeredAgentId = 'hacker_sec_agent'; triggeredNodeType = 'code'; toolsUsadas.push('hacker_sec_agent');
      const helper = async (sys: string, usr: string) => {
        const out: any = await callOpenAICompatibleLLM({ provider: configuracaoCerebro.provider, model: configuracaoCerebro.model, apiKey: configuracaoCerebro.api_key, baseUrl: configuracaoCerebro.base_url, messages: [{ role: 'system', content: sys }, { role: 'user', content: usr }], temperature: 0.15 });
        return String(out?.choices?.[0]?.message?.content || '').trim();
      };
      const res = await Promise.race([
        executeHackerSecuritySuite(argsParsed as any, helper),
        new Promise((resolve) =>
          setTimeout(() => resolve({
            success: false,
            timeout: true,
            message: 'A auditoria do Agente Hacker excedeu 42s no chat (use o botão Sandbox no HUD lateral para reparos longos). Peça um modo específico (ex: self_healing_debug ou vm_telemetry_audit).'
          }), 42000)
        )
      ]);
      saidasFerramentasParaSintese.push({ step: saidasFerramentasParaSintese.length + 1, toolName: fnName, agentName: triggeredAgentName, result: res });
      continue;
    }
    if (fnName === 'gerenciar_propostas_hacker') {
      triggeredAgentName = 'Governança Agente Hacker'; triggeredAgentId = 'gerenciar_propostas_hacker'; triggeredNodeType = 'code'; toolsUsadas.push('gerenciar_propostas_hacker');
      const res = await executarGerenciamentoPropostasHacker({ ...(argsParsed as any), decidedBy: activeSpeakerName });
      saidasFerramentasParaSintese.push({ step: saidasFerramentasParaSintese.length + 1, toolName: fnName, agentName: triggeredAgentName, result: res });
      continue;
    }

      if (fnName === 'save_to_database') {
        triggeredAgentName = 'PostgreSQL Dinâmico';
        triggeredAgentId = 'save_to_database';
        triggeredNodeType = 'code';
        toolsUsadas.push('save_to_database');
        const res = await saveToDatabase({
          collectionName: argsParsed.collectionName || 'autonomous_logs',
          documentData: argsParsed.documentData || argsParsed,
          decisionReasoning: argsParsed.decisionReasoning
        });
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          result: res
        });
        continue;
      }

      if (fnName === 'execute_external_integration') {
        triggeredAgentName = `Protocolo: ${(argsParsed.provider || 'externo').toUpperCase()}`;
        triggeredAgentId = sanitizeToolName(argsParsed.provider || 'external_api');
        triggeredNodeType = 'api';
        toolsUsadas.push(triggeredAgentId);
        const _preExt = runPreToolUseHooks({
          toolName: String(argsParsed.provider || fnName),
          args: argsParsed,
          userPrompt
        });
        const _rawExtRes = _preExt.blocked
          ? { success: false, blocked_by_hook: true, hook_rule: _preExt.ruleId, error: _preExt.reason }
          : await executeProtocolOrIntegration(argsParsed.provider, {
              protocol: argsParsed.provider,
              endpoint: argsParsed.endpoint,
              body: argsParsed.params || argsParsed,
              prompt: userPrompt
            });
        const res = _preExt.blocked
          ? _rawExtRes
          : runPostToolUseHooks({
              toolName: String(argsParsed.provider || fnName),
              args: argsParsed,
              result: _rawExtRes
            });
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          agentName: triggeredAgentName,
          result: res
        });
        continue;
      }

      if (fnName === 'execute_ssh_command') {
        triggeredAgentName = 'Terminal SSH Remoto';
        triggeredAgentId = 'executar_comando_ssh';
        triggeredNodeType = 'ssh';
        toolsUsadas.push('executar_comando_ssh');
        const _sshCmd = String(argsParsed.command || 'uptime');
        const _sshDestrutivo = /\b(rm\s+-[rf]{1,2}\s+(?:\/|~|\*)|mkfs|dd\s+if=|shutdown|reboot|poweroff|iptables\s+-F|pm2\s+delete|dropdb|chmod\s+-R\s+777\s+\/)\b|>\s*\.env\b/i.test(_sshCmd);
        const _confirmouRisco = /\b(confirmo\s+risco|autorizo\s+risco|pode\s+executar\s+mesmo\s+assim)\b/i.test(userPrompt);
        const _preSsh = runPreToolUseHooks({ toolName: 'execute_ssh_command', args: { ...argsParsed, command: _sshCmd }, userPrompt });
        const _rawSshRes = _preSsh.blocked ? { success: false, blocked_by_hook: true, hook_rule: _preSsh.ruleId, error: _preSsh.reason } : ( (!argsParsed.remoteFilePath && _sshDestrutivo && !_confirmouRisco)
          ? { success: false, blocked_system_risk: true, error: `Comando SSH potencialmente destrutivo bloqueado por segurança do servidor ("${_sshCmd}"). Peça confirmação explícita a Matheus antes de executar.` }
          : (argsParsed.remoteFilePath
            ? await readRemoteFileViaSshToRag({ remoteFilePath: String(argsParsed.remoteFilePath) })
            : await executeSshCommand(_sshCmd)));
        const res = _preSsh.blocked ? _rawSshRes : runPostToolUseHooks({ toolName: 'execute_ssh_command', args: { ...argsParsed, command: _sshCmd }, result: _rawSshRes });
        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: fnName,
          agentName: triggeredAgentName,
          result: res
        });
        continue;
      }

      
    // 3. Subagentes Especialistas Ativos (Busca Tolerante e Resiliente)
      const alvo = normalizar(fnName);

      const blk = new Set(['jarvis','agente','especialista','mcp','webmcp','tool','core','sistema']);
  const agenteCorrespondente =
    agentesAtivos.find((a: any) => normalizar(a.slug) === alvo || normalizar(a.name) === alvo) ||
    (!blk.has(alvo) ? agentesAtivos.find((a: any) => { const sl = normalizar(a.slug); return sl.length >= 6 && !blk.has(sl) && alvo.includes(sl); }) : undefined);

      if (agenteCorrespondente) {
        const _tSeqBranch = Date.now(); // __SEQ_BRANCH_TRACK__
        const _seqBranchId = `ramo_${pipelineBranches.length + 1}`;
        const _seqSubLabel = String(argsParsed.sub_request_label || argsParsed.task_details || userPrompt).split('\n')[0].trim().slice(0, 72);
        const agenteComTempo = {
          ...agenteCorrespondente,
          system_prompt: `${agenteCorrespondente.system_prompt || ''}\n${contextoTemporal}`
        };

        // __SEQ_TIMEOUT_GUARD__
        let resultadoCadeia: any[] = [];
        let _seqBranchStatus: 'ok' | 'error' | 'timeout' = 'ok';
        try {
          resultadoCadeia = await Promise.race([
            executeSpecialistPipeline(
              agenteComTempo, argsParsed, sessionId, activeSpeakerName, threadConversa,
              configuracaoCerebro.server_base_url, userPrompt, configuracaoCerebro, connectorsMap
            ),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Timeout (38s) em ${agenteCorrespondente.slug}`)), 38000))
          ]);
        } catch (seqErr: any) {
          const seqMsg = String(seqErr?.message || 'Erro no especialista');
          _seqBranchStatus = seqMsg.includes('Timeout') ? 'timeout' : 'error';
          resultadoCadeia = [{
            agentSlug: agenteCorrespondente.slug, agentName: agenteCorrespondente.name,
            agentType: agenteCorrespondente.agent_type || 'llm',
            output: { status: 'error', timeout: _seqBranchStatus === 'timeout', error: seqMsg },
            executedTools: [],
            traceSteps: [{ kind: 'agent', slug: agenteCorrespondente.slug, name: agenteCorrespondente.name, nodeType: agenteCorrespondente.agent_type || 'llm', parentSlug: 'jarvis_core', status: _seqBranchStatus }]
          }];
        }

        const ultimoElo = resultadoCadeia[resultadoCadeia.length - 1];
        triggeredAgentName = ultimoElo?.agentName || agenteCorrespondente.name;
        triggeredAgentId = ultimoElo?.agentSlug || agenteCorrespondente.slug;
        triggeredNodeType = ultimoElo?.agentType || agenteCorrespondente.agent_type || 'llm';

        const toolsDaCadeia = resultadoCadeia.flatMap((elo: any) => elo.executedTools || []);
        toolsUsadas.push(...toolsDaCadeia);
        const _seqUniqueTools = Array.from(new Set(toolsDaCadeia));
        const _seqSteps: any[] = [];
        pipelineBranches.push({
          branchId: _seqBranchId,
          index: pipelineBranches.length + 1,
          subRequest: _seqSubLabel,
          agentSlug: agenteCorrespondente.slug,
          agentName: agenteCorrespondente.name,
          agentType: agenteCorrespondente.agent_type || 'llm',
          mode: 'sequential',
          status: _seqBranchStatus,
          durationMs: Date.now() - _tSeqBranch,
          executedTools: _seqUniqueTools,
          steps: _seqSteps
        });

        for (const elo of resultadoCadeia) {
          if (Array.isArray(elo.traceSteps) && elo.traceSteps.length > 0) {
            for (const st of elo.traceSteps) {
              const _stObj = { ...st, step: trilhaExecucao.length + 1, branchId: _seqBranchId, subRequest: _seqSubLabel, mode: 'sequential' }; trilhaExecucao.push(_stObj); _seqSteps.push(_stObj);
            }
          } else {
            trilhaExecucao.push({
              step: trilhaExecucao.length + 1,
              kind: 'agent',
              slug: elo.agentSlug || agenteCorrespondente.slug,
              name: elo.agentName || agenteCorrespondente.name,
              nodeType: elo.agentType || agenteCorrespondente.agent_type || 'llm',
              parentSlug: 'jarvis_core',
              status: 'ok'
            });
            for (const tSlug of elo.executedTools || []) {
              trilhaExecucao.push({
                step: trilhaExecucao.length + 1,
                kind: 'tool',
                slug: tSlug,
                name: tSlug,
                parentSlug: elo.agentSlug || agenteCorrespondente.slug,
                status: 'ok'
              });
            }
          }
        }

        const ultimaSaida = ultimoElo?.output;
        const ehTextoLimpo =
          typeof ultimaSaida === 'string' &&
          ultimaSaida.trim().length > 0 &&
          !ultimaSaida.trim().startsWith('{') &&
          !ultimaSaida.trim().startsWith('[') &&
          extractJsonActionBlocks(ultimaSaida).length === 0;

        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: triggeredAgentId,
          agentName: triggeredAgentName,
          responseInstruction: agenteComTempo.system_prompt || undefined,
          result: ehTextoLimpo ? ultimaSaida : resultadoCadeia.map((e: any) => ({ agente: e.agentName || e.agentSlug, saida: e.output })),
          isReadySpecialistText: ehTextoLimpo && String(ultimaSaida).trim().length >= 15 && String(ultimaSaida).trim().length <= 2800 && !/CONTRATO_FALHA_REAL/i.test(String(ultimaSaida))
        });
        continue;
      }

      // 4. Conector Direto do Catálogo
      let conectorAlvo = connectorsMap.get(fnName);
      let slugConectorFinal = fnName;

      if (!conectorAlvo) {
        for (const [k, v] of connectorsMap.entries()) {
          if (normalizar(k) === alvo || normalizar(v?.name) === alvo) {
            conectorAlvo = v;
            slugConectorFinal = k;
            break;
          }
        }
      }

      if (conectorAlvo || validToolSlugs.includes(fnName)) {
        triggeredAgentName = conectorAlvo?.name || fnName;
        triggeredAgentId = slugConectorFinal;
        triggeredNodeType = 'api';

        const saidaConector = await executeBoundTool(
          slugConectorFinal,
          argsParsed,
          userPrompt,
          connectorsMap,
          configuracaoCerebro.server_base_url
        );

        trilhaExecucao.push({
          step: trilhaExecucao.length + 1,
          kind: 'tool',
          slug: slugConectorFinal,
          name: triggeredAgentName,
          parentSlug: 'jarvis_core',
          status: 'ok'
        });

        toolsUsadas.push(slugConectorFinal);

        saidasFerramentasParaSintese.push({
          step: saidasFerramentasParaSintese.length + 1,
          toolName: slugConectorFinal,
          agentName: triggeredAgentName,
          result: saidaConector
        });
      }
    }

    // 5. AVALIAÇÃO REACT DO ORQUESTRADOR (Continua até resolver todas as etapas necessárias)
    filaToolCallsAtual = [];
    if (saidasFerramentasParaSintese.length === 0) break;

    // Curto-circuito: se o especialista já devolveu texto pronto e o pedido não exige encadeamento (WhatsApp/e-mail/salvar)
    const ultimoPasso = saidasFerramentasParaSintese[saidasFerramentasParaSintese.length - 1];
    const exigeSegundaEtapa = toolCalls.length > 1 || /\b(e\s+depois|em\s+seguida|cruze|compare|atualize|registre|grafo|agende|whatsapp|zap|email|e-mail|mande|manda|envie|envia|encaminhe|salve|grave)\b/i.test(userPrompt);
    if (
      cicloOrquestrador === 1 &&
      !exigeSegundaEtapa && saidasFerramentasParaSintese.length === 1 &&
      ultimoPasso?.isReadySpecialistText &&
      typeof ultimoPasso.result === 'string' &&
      ultimoPasso.result.trim().length > 15 &&
      !/não consigo|nao consigo|não tenho acesso|nao tenho acesso|erro|indisponível/i.test(ultimoPasso.result)
    ) {
      textoFinal = limparRelatorioInterno(ultimoPasso.result);
      break;
    }

    const resumoPassosExecutados = saidasFerramentasParaSintese
      .map(
        (s, idx) =>
          `Passo ${idx + 1} [${s.agentName || s.toolName}]: ${
            typeof s.result === 'string' ? s.result : JSON.stringify(s.result)
          }`
      )
      .join('\n\n').slice(0, 12000);

    const podeChamarMaisTools = cicloOrquestrador < MAX_ORCHESTRATOR_CYCLES;
    const _precisaAgendaReAct = /\b(whatsapp|zap|mensag|recado|mand[ae]|envi[ae]|encaminh|lig[aeu]|telefon|n[uú]mero|contato|agenda|e-?mail|gmail|m[aã]e|pai|amor|esposa)\b/i.test(userPrompt);
    const _blocoAgendaReAct = (textoAgenda && _precisaAgendaReAct) ? `\n[CONTATOS]:\n${textoAgenda.slice(0, 600)}\n` : '';
    const _sysPromptReAct = podeChamarMaisTools
      ? `${String(configuracaoCerebro.system_prompt || 'Você é o JARVIS.').replace(/REGRA CRÍTICA DE EXECUÇÃO:[\s\S]*?\n\n/, '')}\n${contextoTemporal}\n${_blocoAgendaReAct}
[ORQUESTRAÇÃO REACT]:
1. Avalie o pedido ("${userPrompt}") e os passos já executados.
2. Se ainda faltar alguma etapa indispensável, emita a Tool Call nativa do especialista com os dados obtidos em "task_details". Não repita etapas já feitas nem afirme envio sem execução real.
3. Se tudo estiver concluído, responda diretamente a ${activeSpeakerName} em português natural, sem JSON nem tags de ferramenta.`
      : `${String(configuracaoCerebro.system_prompt || 'Você é o JARVIS.').replace(/REGRA CRÍTICA DE EXECUÇÃO:[\s\S]*?\n\n/, '')}\n${contextoTemporal}
[SÍNTESE FINAL OBRIGATÓRIA — SEM FERRAMENTAS]:
- Todas as chamadas de ferramentas deste turno já encerraram.
- É PROIBIDO emitir tool calls, <DSML>, <tool_call>, JSON ou comandos técnicos.
- Responda diretamente a ${activeSpeakerName} em português natural consolidando apenas os dados reais abaixo. Se alguma parte do pedido não tiver sido executada ou tiver falhado, informe isso claramente de forma breve.`;

    const _usrPromptReAct = podeChamarMaisTools
      ? `Pedido original: "${userPrompt}"\n\n[PASSOS EXECUTADOS]:\n${resumoPassosExecutados.slice(0, 6000)}\n\nSe faltar acionar outro especialista, chame a tool dele agora. Caso contrário, escreva a resposta final para ${activeSpeakerName}.`
      : `Pedido original: "${userPrompt}"\n\n[PASSOS EXECUTADOS]:\n${resumoPassosExecutados.slice(0, 6000)}\n\nEscreva agora apenas a resposta final consolidada para ${activeSpeakerName}, sem tentar chamar ferramentas.`;

    const mensagensAvaliacaoReAct = [
      { role: 'system', content: _sysPromptReAct },
      ...threadConversa.slice(-4),
      { role: 'user', content: _usrPromptReAct }
    ];

    const avaliacaoPassada: any = await callOpenAICompatibleLLM({
      provider: configuracaoCerebro.provider,
      model: configuracaoCerebro.model,
      apiKey: configuracaoCerebro.api_key,
      baseUrl: configuracaoCerebro.base_url,
      messages: mensagensAvaliacaoReAct,
      tools: podeChamarMaisTools ? toolsSubagentesParaReAct : undefined,
      temperature: configuracaoCerebro.temperature
    });

    const msgEscolhaReAct = avaliacaoPassada?.choices?.[0]?.message;
    const novasToolCalls = Array.isArray(msgEscolhaReAct?.tool_calls)
      ? msgEscolhaReAct.tool_calls
      : [];

    if (novasToolCalls.length > 0 && cicloOrquestrador < MAX_ORCHESTRATOR_CYCLES) {
      filaToolCallsAtual = novasToolCalls;
      continue;
    }

    const conteudoReAct = String(msgEscolhaReAct?.content || "").trim();
    const blocosReAct = extractJsonActionBlocks(conteudoReAct);
    if (blocosReAct.length > 0 && cicloOrquestrador < MAX_ORCHESTRATOR_CYCLES) {
      filaToolCallsAtual = blocosReAct
        .map((b: any, i: number) => ({
          id: `react_fb_${Date.now()}_${i}`,
          type: "function",
          function: {
            name: sanitizeToolName((b?.parsed || b)?.slug || (b?.parsed || b)?.tool || (b?.parsed || b)?.name || (b?.parsed || b)?.agent || ""),
            arguments: JSON.stringify((b?.parsed || b)?.payload || (b?.parsed || b)?.params || (b?.parsed || b)?.arguments || (b?.parsed || b))
          }
        }))
        .filter((tc: any) => tc.function.name);
      if (filaToolCallsAtual.length > 0) continue;
    }

    // [AUTO_CONTINUACAO_WHATSAPP] Blindado contra loop e destinatário ambíguo
    const _ehNegacaoOuPerguntaWhats = /\b(n[aã]o\s+(?:mande|manda|envie|envia)|por\s+que|porque|como\s+funciona|erro|falha|loop|cancel)\b/i.test(userPrompt);
    const pedeEnvioWhatsAppExplicito =
      !_ehNegacaoOuPerguntaWhats &&
      /\b(whatsapp|zap)\b/i.test(userPrompt) &&
      /\b(mande|manda|envie|envia|encaminhe|encaminha)\b/i.test(userPrompt);
    const jaExecutouWhatsApp =
      assinaturasExecutadas.has("__AUTO_WHATS_DISPATCHED__") ||
      toolsUsadas.some((t) => /(whatsapp|evolution|send_message|mensageiro)/i.test(t)) ||
      saidasFerramentasParaSintese.some((s) => /(whatsapp|evolution|mensageiro)/i.test(String(s.toolName) + " " + String(s.agentName || "")));
    if (pedeEnvioWhatsAppExplicito && !jaExecutouWhatsApp && cicloOrquestrador === 1) {
      const agWhats = agentesAtivos.find(
        (a) => normalizar(a.slug).includes("whatsapp") || normalizar(a.name).includes("whatsapp")
      );
      if (agWhats) {
        assinaturasExecutadas.add("__AUTO_WHATS_DISPATCHED__");
        const resumoDados = saidasFerramentasParaSintese
          .map((s, i) => "[Passo " + (i + 1) + " - " + (s.agentName || s.toolName) + "]: " + (typeof s.result === "string" ? s.result : JSON.stringify(s.result)))
          .join("\n");
        filaToolCallsAtual = [
          {
            id: "auto_whats_" + Date.now(),
            type: "function",
            function: {
              name: sanitizeToolName(agWhats.slug),
              arguments: JSON.stringify({
                task_details: "Pedido do utilizador: \"" + userPrompt + "\". REGRA ESTRITA: Só envie mensagem se o destinatário estiver EXPLICITAMENTE nomeado no pedido do utilizador e localizado na agenda; NUNCA escolha contatos aleatórios.\n\nDados coletados:\n" + resumoDados
              })
            }
          }
        ];
        continue;
      }
    }

    textoFinal = msgEscolhaReAct?.content?.trim() || '';
    break;
  }

  // __JOIN_SYNTHESIS_BARRIER__


  if (saidasFerramentasParaSintese.length > 1 && (!textoFinal || /RELAT[ÓO]RIO DE EXECU[ÇC][ÃA]O AO JARVIS/i.test(textoFinal))) {
    try {
      const resumoJoinCompleto = saidasFerramentasParaSintese
        .map((s, i) => {
          const bruto = typeof s.result === "string" ? limparRelatorioInterno(s.result) : JSON.stringify(s.result);
          return `### Ramo ${i + 1} — ${s.agentName || s.toolName}:\n${bruto}`;
        })
        .join("\n\n");

      const sinteseJoin: any = await callOpenAICompatibleLLM({
        provider: configuracaoCerebro.provider,
        model: configuracaoCerebro.model,
        apiKey: configuracaoCerebro.api_key,
        baseUrl: configuracaoCerebro.base_url,
        messages: [
          {
            role: "system",
            content: `${String(configuracaoCerebro.system_prompt || "Você é o JARVIS.").replace(/REGRA CRÍTICA DE EXECUÇÃO:[\s\S]*?\n\n/, "")}
Consolide os resultados dos especialistas em uma resposta natural, direta e fluida em português do Brasil para ${activeSpeakerName}, sem cabeçalhos internos.`
          },
          {
            role: "user",
            content: `Pedido original: "${userPrompt}"\n\nResultados paralelos recolhidos:\n${resumoJoinCompleto}`
          }
        ],
        temperature: 0.2
      });
      const outJoin = sinteseJoin?.choices?.[0]?.message?.content?.trim();
      if (outJoin) textoFinal = limparRelatorioInterno(outJoin);
    } catch {}
  }

  if (!textoFinal && saidasFerramentasParaSintese.length > 0) {
    const ultimoItem = saidasFerramentasParaSintese[saidasFerramentasParaSintese.length - 1];
    const resTxt = typeof ultimoItem.result === 'string' ? ultimoItem.result.trim() : '';
    if (resTxt.length > 0 && !resTxt.startsWith('{') && !resTxt.startsWith('[')) {
      textoFinal = resTxt;
    } else {
      try {
        const sinteseDireta: any = await callOpenAICompatibleLLM({
          provider: configuracaoCerebro.provider,
          model: configuracaoCerebro.model,
          apiKey: configuracaoCerebro.api_key,
          baseUrl: configuracaoCerebro.base_url,
          messages: [
            {
              role: 'system',
              content: `${String(configuracaoCerebro.system_prompt || 'Você é o JARVIS.').replace(/REGRA CRÍTICA DE EXECUÇÃO:[\s\S]*?\n\n/, '')}\nResponda para ${activeSpeakerName} sintetizando de forma natural e objetiva os resultados abaixo. Se houver [CONTRATO_FALHA_REAL], explique o motivo da falha sem inventar sucesso. NUNCA retorne JSON cru nem deixe a resposta vazia.`
            },
            {
              role: 'user',
              content: `Pedido original: "${userPrompt}"\n\nResultados obtidos:\n${saidasFerramentasParaSintese.map((x, i) => `Passo ${i+1} [${x.agentName || x.toolName}]: ${typeof x.result === 'string' ? x.result : JSON.stringify(x.result)}`).join('\n\n').slice(0, 14000)}`
            }
          ],
          temperature: 0.2
        });
        textoFinal = String(sinteseDireta?.choices?.[0]?.message?.content || '').trim();
      } catch {}

      if (!textoFinal) {
        const rawJson = JSON.stringify(saidasFerramentasParaSintese.map((s) => s.result));
        textoFinal =
          rawJson === '[]' || rawJson === '[""]' || rawJson === '[null]'
            ? `Concluí a execução de ${triggeredAgentName}, mas não houve dados textuais retornados.`
            : `Concluí a ação solicitada com ${triggeredAgentName}, ${activeSpeakerName}.`;
      }
    }
  }

  // __FORCE_MULTI_TITLE__
  if (pipelineBranches.length > 1) {
    triggeredAgentName = `Orquestração Multi-Agente (${pipelineBranches.length} solicitações)`;
    triggeredAgentId = 'fanout_parallel';
    triggeredNodeType = 'core';
  }
  // __antiAlucinacaoGuard: impede falso sucesso se TODAS as execuções retornaram erro real
  if (saidasFerramentasParaSintese.length > 0 && textoFinal) {
    const _isHardErr = (val: any) => {
      if (!val) return false;
      if (typeof val === 'object') {
        if (val.blocked_system_risk || val.erro_persistencia || val.ok === false || val.success === false) return true;
        if (val.status === 'error' || val.status === 'not_found' || typeof val.error === 'string') return true;
      }
      return /CONTRATO_FALHA_REAL/i.test(typeof val === 'string' ? val : JSON.stringify(val));
    };
    const _todasFalharam = saidasFerramentasParaSintese.every((s) => _isHardErr(s.result));
    const _pareceSucessoFalso = /^(pronto|feito|enviad[oa]|conclu[ií]d[oa]|realizad[oa]|agendad[oa]|ligad[oa]|desligad[oa]|salvo|gravad[oa])\b/i.test(textoFinal.trim());
    if (_todasFalharam && _pareceSucessoFalso) {
      const _motivo = saidasFerramentasParaSintese
        .map((s) => typeof s.result === 'string' ? s.result : (s.result?.error || s.result?.message || s.result?.mensagem || 'falha na ferramenta'))
        .join(' | ')
        .slice(0, 260);
      textoFinal = `Não consegui concluir a ação porque houve uma falha real na execução: ${_motivo}`;
    }
  }
  emitPipelineEvent({ phase: 'done', sessionId, agent: triggeredAgentName, branches: pipelineBranches.length });

  return {
    textoFinal,
    triggeredAgentName,
    triggeredAgentId,
    triggeredNodeType,
    executedTools: Array.from(new Set(toolsUsadas)),
    executionTrace: trilhaExecucao, memoryTrace: memoryEvents,
    pipelineBranches
  };
}
