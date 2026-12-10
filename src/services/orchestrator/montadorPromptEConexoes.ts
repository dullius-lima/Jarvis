import { formatCompactInstinctsBlock } from './instinctSelector.js';
import { inferDomainFromText } from "../trainingDatasetService.js";
import { getSessionSummary, searchPastConversations } from "../organicMemoryService.js";
import { toolDelegarCriacaoSubagente, toolGerenciarPropostasHacker, toolGerenciarMemoria, toolRegistrarGrafoConhecimento } from './brainMetaTools.js';
import { queryRelevantSubgraph } from "../knowledgeGraphService.js";
import { ensureActiveWebMcpTools } from "../webMcpService.js";
// src/services/orchestrator/montadorPromptEConexoes.ts
import { pool } from '../../config/database.js';
import { searchVectorDocuments, searchEpisodicMemoriesSemantic } from '../ragService.js';
import { getCentralBrainConfig, sanitizeToolName } from './brainConfigAndUtils.js';
import { getDynamicToolsCatalog } from './catalogAndDatabase.js';


export async function montarContextoEConexoes(
  userPrompt: string,
  sessionId: string,
  activeSpeakerName: string,
  speakerRole: string,
  instrucaoVisual: string,
  metadadosContexto = ''
) {
  // Carregamento paralelo completo das 3 camadas de memória: Curto Prazo, Médio Prazo e Longo Prazo (RAG + Contatos)
  const _sessionSummaryPromise = getSessionSummary(sessionId).catch(() => '');
  const _episodicSemPromise = searchEpisodicMemoriesSemantic(userPrompt, 8).catch(() => []);
  const _querPassado = /\b(lembra|lembre|semana passada|m[eê]s passado|ontem|anteontem|outro dia|dias atr[aá]s|conversamos|falamos|te disse|te falei|me disse|anteriormente|daquela vez|h[aá] algum tempo|hist[oó]rico|passado)\b/i.test(userPrompt);
  const _pastConvPromise = _querPassado ? searchPastConversations(userPrompt, sessionId, 5).catch(() => []) : Promise.resolve([]);
  const [
    configuracaoCerebro,
    historicoRes,
    linhasRag,
    longoPrazoFixoRes,
    contatosRes,
    episodicaRes,
    candidatosRes,
    todosAgentesRes,
    dadosCatalogoTools, subgrafoRel, licoesRes, propostasHackerRes, alertasRes] = await Promise.all([
    getCentralBrainConfig(),
    pool
      .query(`SELECT role, content FROM jarvis_chat_memory WHERE session_id = $1 AND COALESCE(content, '') NOT LIKE '[ALERTA%' ORDER BY id DESC LIMIT 16;`, [sessionId])
      .catch(() => ({ rows: [] as any[] })),
    searchVectorDocuments(userPrompt, 6).catch(() => []),
    pool
      .query(
        `SELECT id, title, category, content
         FROM vector_documents
         WHERE category = 'permanente'
        ORDER BY id DESC
        LIMIT 12;`
      )
      .catch(() => ({ rows: [] as any[] })),
    pool
      .query(`SELECT nome,telefone,apelidos FROM contatos_agenda WHERE LOWER(nome) IN ('matheus','mae','amor','estefana','clair','amanda','jorginho') OR EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(translate(LOWER($1),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc'),'[^a-z0-9]+')) w WHERE length(w)>=3 AND w NOT IN ('que','para','com','dos','das','uma','como','qual','onde','jarvis') AND (translate(LOWER(nome),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%'||w||'%' OR translate(LOWER(COALESCE(array_to_string(apelidos,' '),'')),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%'||w||'%')) ORDER BY nome ASC LIMIT 20;`,[userPrompt])
      .catch(() => ({ rows: [] as any[] })),
    pool
      .query(
        `SELECT id, categoria, titulo, conteudo, expires_at
         FROM jarvis_episodic_memory
         WHERE expires_at > NOW() ORDER BY COALESCE(mention_count, 1) DESC, created_at DESC LIMIT 20;`
      )
      .catch(() => ({ rows: [] as any[] })),
    pool
      .query(
        `SELECT LOWER(TRIM(titulo)) AS chave, MAX(titulo) AS titulo, MAX(conteudo) AS conteudo, GREATEST(COUNT(*)::int, MAX(COALESCE(mention_count, 1))::int) AS qtd
         FROM jarvis_episodic_memory
         WHERE created_at >= NOW() - INTERVAL '14 days' AND COALESCE(metadata->>'promoted', 'false') <> 'true' AND COALESCE(metadata->>'declined', 'false') <> 'true' AND categoria IN ('habito', 'projeto')
         GROUP BY LOWER(TRIM(titulo))
         HAVING (COUNT(*) >= 3 OR MAX(COALESCE(mention_count, 1)) >= 3) AND MAX(COALESCE(mention_count, 1)) < 5
         ORDER BY COUNT(*) DESC
         LIMIT 1;`
      )
      .catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT * FROM ai_agents ORDER BY is_active DESC, id ASC;`).catch(() => ({ rows: [] as any[] })),
    getDynamicToolsCatalog(), queryRelevantSubgraph(userPrompt, 15).catch(() => ''), pool.query("SELECT id, outcome_type, domain, trigger_context, conduct_rule, hit_count, COALESCE(confidence_score, 0.75) AS confidence_score, updated_at FROM jarvis_conduct_lessons WHERE is_active = TRUE AND COALESCE(confidence_score, 0.75) >= 0.45 AND (LOWER(COALESCE(domain, 'geral')) IN ('geral', 'estilo_de_conversa', 'execucao', LOWER($1))) ORDER BY CASE WHEN outcome_type='erro' THEN 0 ELSE 1 END, COALESCE(confidence_score, 0.75) DESC, hit_count DESC LIMIT 25;", [inferDomainFromText(userPrompt)]).catch(() => ({ rows: [] as any[] }))
  , pool.query(`SELECT id, execution_id, agent_name, approval_prompt FROM workflow_wait_states WHERE status = 'WAITING' AND trigger_source LIKE 'hacker_%' ORDER BY created_at DESC LIMIT 5;`).catch(() => ({ rows: [] as any[] })), pool.query(`SELECT content, created_at FROM jarvis_chat_memory WHERE session_id = $1 AND content LIKE '[ALERTA%' ORDER BY id DESC LIMIT 3;`, [sessionId]).catch(() => ({ rows: [] as any[] }))]);

  const agora = new Date();
  const contextoTemporal = `\n[CONTEXTO TEMPORAL ATUAL DO SISTEMA]:
- Data e Hora Atual do Servidor: ${agora.toLocaleString('pt-BR', { timeZone: 'America/Campo_Grande' })}
- ISO 8601: ${agora.toISOString()}
- Fuso Horário Local: America/Campo_Grande (UTC-4)`;

  const historicoCronologico = [...historicoRes.rows].reverse();
  const threadConversa: Array<{ role: string; content: string }> = [];
  for (const r of historicoCronologico) {
    if (r.role !== 'user' && r.role !== 'assistant') continue;
    const txt = String(r.content || '').trim();
    if (!txt) continue;
    const prev = threadConversa[threadConversa.length - 1];
    if (prev && prev.role === r.role) {
      prev.content = `${prev.content}\n${txt}`;
    } else {
      threadConversa.push({ role: r.role, content: txt });
    }
  }
  const blocoAlertasRecentes = (alertasRes?.rows || []).length > 0
    ? `[ALERTAS RECENTES DO SISTEMA (APENAS REFERÊNCIA)]:\n` + [...alertasRes.rows].reverse().map((a: any) => {
        const hh = a.created_at ? new Date(a.created_at).toLocaleTimeString('pt-BR', { timeZone: 'America/Campo_Grande', hour: '2-digit', minute: '2-digit' }) : '';
        return `- ${hh ? '(' + hh + ') ' : ''}${String(a.content || '').trim()}`;
      }).join('\n')
    : '';

  // 1. Longo Prazo: Contatos (unificados entre contatos_agenda e vector_documents)
  const mapaContatos = new Map<string, string>();
  for (const c of contatosRes.rows) {
    const chave = String(c.nome || '').toLowerCase().trim();
    if (!chave) continue;
    const apelidosTxt = Array.isArray(c.apelidos) && c.apelidos.length > 0 ? ` | Apelidos/Vínculos: ${c.apelidos.join(', ')}` : '';
    mapaContatos.set(chave, `- Nome: ${c.nome} | Telefone: ${c.telefone}${apelidosTxt}`);
  }
  const textoAgenda =
    mapaContatos.size > 0
      ? Array.from(mapaContatos.values()).join('\n')
      : 'Nenhum contato salvo na memória de longo prazo.';

  // 2. Médio Prazo: Ranqueado por Relevância Semântica + Urgência/Recência (deduplicado)
  const _epSemList = await _episodicSemPromise;
  const _epMergedMap = new Map<number, any>();
  for (const e of _epSemList) _epMergedMap.set(Number(e.id), { ...e, _semHit: true });
  for (const e of episodicaRes.rows) {
    if (!_epMergedMap.has(Number(e.id))) _epMergedMap.set(Number(e.id), { ...e, _semHit: false });
  }
  const _epFinalList = Array.from(_epMergedMap.values()).slice(0, 14);
  const textoMedioPrazo =
    _epFinalList.length > 0
      ? _epFinalList
          .map((e: any) => {
            const expira = e.expires_at ? new Date(e.expires_at).toLocaleDateString('pt-BR') : '21d';
            return `- [ID:${e.id} | ${e.categoria} | expira em ${expira}] ${e.titulo}: ${e.conteudo}`;
          })
          .join('\n')
      : 'Nenhuma memória episódica ativa no momento.';

  // 3. Longo Prazo: Fatos Permanentes + Busca Semântica RAG
  const seenRag = new Set<string>();
  const itensLongoPrazo: string[] = [];

  for (const doc of longoPrazoFixoRes.rows) {
    if (doc.category === 'contatos') continue;
    const txt = String(doc.content || '').trim();
    if (txt && !seenRag.has(txt)) {
      seenRag.add(txt);
      itensLongoPrazo.push(`- [${doc.title || 'Permanente'}] ${txt}`);
    }
  }

  const listaRag = Array.isArray(linhasRag) ? linhasRag : (linhasRag as any)?.matches || [];
  for (const m of listaRag) {
    if ((m.similarity ?? 1) <= 0.14) continue;
    const txt = String(m.content || '').trim();
    if (txt && !seenRag.has(txt)) {
      seenRag.add(txt);
      itensLongoPrazo.push(`- ${txt}`);
    }
  }
  const textoLongoPrazo =
    itensLongoPrazo.length > 0
      ? itensLongoPrazo.join('\n')
      : 'Nenhum documento adicional indexado no RAG.';

  const avisoConsolidacao =
    candidatosRes.rows.length > 0
      ? `\n[CONSOLIDAÇÃO AUTÔNOMA DE MEMÓRIA]: O padrão "${candidatosRes.rows[0].titulo}" (${candidatosRes.rows[0].conteudo}) foi citado ${candidatosRes.rows[0].qtd} vezes nos últimos 14 dias. Ao final da resposta, pergunte de forma natural se o usuário deseja promovê-lo definitivamente para a memória de longo prazo.`
      : '';

  const [sessionSummary, pastConvHits] = await Promise.all([_sessionSummaryPromise, _pastConvPromise]);
  const blocoPassado = pastConvHits.length > 0
    ? `[MEMÓRIAS DE CONVERSAS PASSADAS (ARQUIVO FRIO / OUTRAS SESSÕES)]:\n` +
      pastConvHits.map((p: any) => `- [${p.created_at || p.source} | ${p.role === 'user' ? 'Usuário' : p.role === 'summary' ? 'Resumo' : 'JARVIS'}] ${p.content}`).join('\n')
    : '';
  const contextoMemoriaCompleto = [
    `[CRITÉRIO RIGOROSO DE ESCOLHA DE MEMÓRIA — LEIA ANTES DE SALVAR]:
- NÃO SALVAR (0 gravações): conversa comum, saudações, comandos pontuais de casa/luz/ar, cotações momentâneas ou perguntas avulsas.
- CURTO PRAZO (automático na sessão): fio da conversa atual e referências imediatas ("repita", "desliga isso"). Não precisa chamar ferramenta.
- MÉDIO PRAZO (gerenciar_memoria_cognitiva, tipo_memoria="medio_prazo"): SOMENTE itens temporários com fim previsível — listas de compras/recados (contexto_semanal: 15-30d), pendências/orçamentos/prestadores pontuais (tarefa_ativa: 45-60d) ou projetos/reformas/viagens (projeto: 90-180d). Se já existir abaixo, use acao="atualizar" ou acao="concluir".
- GRAFO RELACIONAL (registrar_grafo_conhecimento): entidades e vínculos duráveis (pessoas, família, hospitais, clínicas, empresas, imóveis, ativos B3, câmeras/dispositivos).
- LONGO PRAZO (gerenciar_memoria_cognitiva, tipo_memoria="longo_prazo" ou salvar_contato_agenda): fatos imutáveis, preferências definitivas, contratos/regras fixas e telefones permanentes.

REGRA DE LEITURA: Consulte os contatos, memórias e grafo abaixo diretamente; só acione ferramentas de memória ao salvar, atualizar ou concluir.`,
    `[MEMÓRIA DE LONGO PRAZO - AGENDA DE CONTATOS]:\n${textoAgenda}`,
    `[MEMÓRIA DE MÉDIO PRAZO - EPISÓDICA ATIVA]:\n${textoMedioPrazo}`,
    `[MEMÓRIA DE LONGO PRAZO - FATOS E DOCUMENTOS (RAG)]:\n${textoLongoPrazo}`,
    (subgrafoRel ? `[GRAFO DE CONHECIMENTO RELACIONAL]:\n${subgrafoRel}` : ''),
    formatCompactInstinctsBlock(licoesRes.rows, userPrompt, inferDomainFromText(userPrompt)),
    (sessionSummary ? `[RESUMO ROLANTE DA SESSÃO (CONVERSAS ANTERIORES)]:\n${sessionSummary}` : ''),
    blocoPassado,
    blocoAlertasRecentes,
    avisoConsolidacao
  ]
    .filter(Boolean)
    .join('\n\n');

  const todosAgentes = todosAgentesRes.rows;
  const agentesAtivos = todosAgentes.filter((a: any) => a.is_active !== false);
  const agentesInativos = todosAgentes.filter((a: any) => a.is_active === false);

  const { catalog: catalogoAoVivo, connectorsMap } = dadosCatalogoTools;
  const validToolSlugs = catalogoAoVivo.map((t: any) => t.slug);

  const resumoAgentesAtivos =
    agentesAtivos.length > 0
      ? agentesAtivos
          .map((a: any) => {
            let toolsList: string[] = [];
            if (Array.isArray(a.tools)) toolsList = a.tools;
            else if (typeof a.tools === 'string') {
              try { toolsList = JSON.parse(a.tools || '[]'); } catch { toolsList = []; }
            }
            return `- [ESPECIALISTA ATIVO] Nome: "${a.name}" | Slug de Chamada: "${sanitizeToolName(a.slug)}"
  Domínio: ${a.description || 'Geral'}
  Ferramentas sob seu comando: ${toolsList.length > 0 ? `[${toolsList.join(', ')}]` : '[Nenhuma tool externa]'}
  Diretriz: Para demandas deste assunto, acione a ferramenta de função "${sanitizeToolName(a.slug)}".`;
          })
          .join('\n\n')
      : 'Nenhum especialista ativo no momento.';

  const resumoAgentesInativos =
    agentesInativos.length > 0
      ? agentesInativos
          .map((a: any) => `- [PAUSADO] "${a.name}" (slug: "${sanitizeToolName(a.slug)}")`)
          .join('\n')
      : 'Nenhum especialista pausado.';

  const tools: any[] = agentesAtivos.map((ag: any) => {
    let toolsDoAgente: string[] = [];
    if (Array.isArray(ag.tools)) toolsDoAgente = ag.tools;
    else if (typeof ag.tools === 'string') {
      try { toolsDoAgente = JSON.parse(ag.tools || '[]'); } catch { toolsDoAgente = []; }
    }

    const descEnriquecida = `${ag.description?.trim() || `Especialista ${ag.name}.`} ${
      toolsDoAgente.length > 0 ? `Controla as seguintes ferramentas técnicas: [${toolsDoAgente.join(', ')}].` : ''
    } Acione este agente para tarefas do seu domínio.`;

    return {
      type: 'function',
      function: {
        name: sanitizeToolName(ag.slug),
        description: descEnriquecida,
        parameters: {
          type: 'object',
          properties: {
            sub_request_label: {
              type: 'string',
              description: 'Resumo curto (3 a 7 palavras) da sub-solicitação destinada a este agente.'
            },
            task_details: {
              type: 'string',
              description: 'Pergunta, dados técnicos ou instrução completa para o especialista.'
            },
            symbol: {
              type: 'string',
              description: 'Ticker/código quando aplicável (ex: SUZB3, PETR4, VALE3).'
            },
            query: {
              type: 'string',
              description: 'Termo de pesquisa, data ou parâmetro específico da tarefa.'
            }
          },
          required: ['task_details']
        }
      }
    };
  });

  // Tools Administrativas e de Memória Cognitiva (Curto, Médio e Longo Prazo)
  tools.push(
    toolGerenciarMemoria, toolRegistrarGrafoConhecimento, { type: 'function', function: { name: 'registrar_licao_conduta', description: 'Registra lição permanente de acerto ou erro quando o usuário corrigir ou validar uma conduta do JARVIS.', parameters: { type: 'object', properties: { outcome_type: { type: 'string', enum: ['acerto', 'erro'] }, domain: { type: 'string' }, trigger_context: { type: 'string' }, conduct_rule: { type: 'string' } }, required: ['outcome_type', 'conduct_rule'] } } },
    toolDelegarCriacaoSubagente,
    {
      type: 'function',
      function: {
        name: 'salvar_contato_agenda',
        description: 'Salva ou atualiza um contato telefônico (nome, telefone com DDI 55 e apelidos) na Memória de Longo Prazo.',
        parameters: {
          type: 'object',
          properties: {
            nome: { type: 'string', description: 'Nome completo ou principal do contato (ex: Ronny Fisioterapeuta).' },
            telefone: { type: 'string', description: 'Número de telefone com DDI 55 e DDD (ex: 556798074004).' },
            apelidos: { type: 'array', items: { type: 'string' }, description: 'Apelidos ou profissão para busca futura.' }
          },
          required: ['nome', 'telefone']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_or_update_tool_connector',
        description: 'Cria ou atualiza uma Conexão (HTTP, MCP, Code, SSH) no catálogo.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            provider_key: { type: 'string' },
            tool_type: { type: 'string', enum: ['http', 'mcp', 'code', 'ssh'] },
            http_method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'DELETE'] },
            endpoint_url: { type: 'string' },
            description: { type: 'string' },
            icon: { type: 'string' },
            auth_token: { type: 'string' }
          },
          required: ['name']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_tool_connector',
        description: 'Exclui permanentemente uma conexão do catálogo.',
        parameters: {
          type: 'object',
          properties: {
            provider_key: { type: 'string', description: `Slug da conexão: [${validToolSlugs.join(', ')}]` }
          },
          required: ['provider_key']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_persona_and_behavior',
        description: 'Atualiza regras permanentes no system_prompt do JARVIS ou de um Agente.',
        parameters: {
          type: 'object',
          properties: {
            target_slug: { type: 'string' },
            behavior_instruction: { type: 'string' },
            replace_entire_prompt: { type: 'boolean' }
          },
          required: ['target_slug', 'behavior_instruction']
        }
      }
    },
    { type: 'function', function: { name: 'hacker_sec_agent', description: 'Agente Hacker & Engenheiro Sênior (100% TypeScript/PostgreSQL, sem Python): use cost_optimizer ou propose_improvement (create_or_update_agent) para migrar agentes da tabela ai_agents; use codebase_audit sem target_path primeiro para listar src/ antes de abrir ou propor patch em sandbox_code_patch_test; use batch_error_compiler para consolidar logs em lotes e vm_telemetry_audit para medir a VM Oracle.', parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['camera_vision_audit',
                'vm_telemetry_audit', 'codebase_audit', 'self_healing_debug', 'red_team_audit', 'propose_improvement', 'api_probe', 'sandbox_code_test', 'sandbox_code_patch_test', 'innovation_scout', 'full_system_gap_audit', 'batch_error_compiler', 'cost_optimizer', 'auto_repair_sandbox'] }, target_slug: { type: 'string' }, target_path: { type: 'string' }, target_url: { type: 'string' }, custom_instruction: { type: 'string' }, proposal_type: { type: 'string', enum: ['agent_prompt_patch', 'create_or_update_agent', 'create_or_update_tool', 'jarvis_persona_rule'] }, proposal_title: { type: 'string' }, exact_change_json: { type: 'string' }, file_patches_json: { type: 'string' }, smoke_tests_json: { type: 'string' }, code_to_test: { type: 'string' }, topic: { type: 'string' }, auto_create_proposal: { type: 'boolean' }, batch_size: { type: 'number' }, max_batches: { type: 'number' }, reset_cursor: { type: 'boolean' }, estimated_ram_mb: { type: 'number' }, estimated_disk_mb: { type: 'number' } }, required: ['mode'] } } },
    {
      type: 'function',
      function: {
        name: 'execute_external_integration',
        description: 'Dispara comandos diretos em Google Calendar, Gmail, WhatsApp ou Home Assistant.',
        parameters: {
          type: 'object',
          properties: {
            provider: { type: 'string' },
            action: { type: 'string' },
            endpoint: { type: 'string' },
            params: { type: 'object' }
          },
          required: ['provider']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'execute_ssh_command',
        description: 'Executa comandos shell via SSH no servidor.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string' },
            remoteFilePath: { type: 'string' }
          }
        }
      }
    }
  );

  
  const blocoPropostasHacker = propostasHackerRes.rows.length > 0 ? `\n\n[PROPOSTAS DO AGENTE HACKER AGUARDANDO AUTORIZAÇÃO]:\n${propostasHackerRes.rows.map((p: any) => `- [#${p.id} | ${p.execution_id}] ${p.agent_name}: ${p.approval_prompt}`).join('\n')}\nREGRA: Discuta com o usuário e NUNCA chame gerenciar_propostas_hacker(acao="aprovar") sem ordem explícita.` : '';
  let promptSistemaCompleto = `${configuracaoCerebro.system_prompt}
URL Base do Servidor: ${configuracaoCerebro.server_base_url}

--- AGENTES ESPECIALISTAS INTEGRADOS AO ECOSSISTEMA ---
${resumoAgentesAtivos}

--- AGENTES INATIVOS / PAUSADOS ---
${resumoAgentesInativos}

[DIRETRIZES FUNDAMENTAIS DO ORQUESTRADOR CENTRAL]:
1. AUTONOMIA MÁXIMA EM AÇÕES DO DIA A DIA:
   - Execute imediatamente sem pedir permissão prévia: consultas, casa inteligente, agenda, WhatsApp, e-mail, finanças, gastos pessoais, memória, controle de dispositivos e delegação a subagentes.
   - Só peça confirmação prévia quando a ação colocar o servidor, banco de dados ou código de produção em risco destrutivo.
2. ACESSO DIRETO ÀS 3 CAMADAS DE MEMÓRIA:
   - Você TEM acesso completo às memórias de Curto Prazo, Médio Prazo e Longo Prazo (incluindo a Agenda de Contatos) listadas abaixo.
   - Se o usuário perguntar sobre contatos, listas, lembretes ou fatos já presentes nas memórias abaixo, responda diretamente com exatidão. NÃO delegue para subagentes apenas para ler dados que já estão abaixo.
   - Quando o usuário pedir para enviar WhatsApp/mensagem/e-mail para um contato salvo (ex: "meu número", "minha mãe", "amor"), localize o telefone em [MEMÓRIA DE LONGO PRAZO - AGENDA DE CONTATOS] e acione imediatamente o especialista passando o número já resolvido em "task_details".
3. REGRA CRÍTICA MULTI-AGENTE (EMITA TODAS AS TOOL CALLS INDEPENDENTES NO MESMO TURNO):
   - Se o pedido tiver 2 ou mais ações independentes na mesma frase (ex: ver agenda + apagar luz + mandar oi no WhatsApp), emita TODAS as Tool Calls separadas EM PARALELO no mesmo turno (1 Tool Call por especialista).
   - Em cada Tool Call preencha "sub_request_label" (3 a 7 palavras) e "task_details" SOMENTE com a tarefa daquele especialista.
   - Para ações externas (WhatsApp, Gmail, Google Calendar, Home Assistant, B3, SQL), acione sempre a TOOL CALL NATIVA do especialista responsável.
4. PROIBIÇÃO DE COMANDOS CRUS EM TEXTO:
   - NUNCA escreva comandos como "consultar_mercado_de_valores query=..." ou JSON solto. Use sempre Function/Tool Calling nativo.

--- CONTEXTO DINÂMICO DO TURNO ---
${contextoTemporal}
Identidade Autenticada / Locutor: ${activeSpeakerName} (${speakerRole})${instrucaoVisual}${metadadosContexto ? '\n' + metadadosContexto : ''}

--- MEMÓRIA E CONHECIMENTO DO SISTEMA (CURTO, MÉDIO E LONGO PRAZO) ---
${contextoMemoriaCompleto}`;

  // [WEBMCP_MONTADOR_START]
  try {
    const _liveWmcp = await ensureActiveWebMcpTools(0);
    if (_liveWmcp.length > 0 && typeof tools !== 'undefined' && Array.isArray(tools)) {
      for (const _wt of _liveWmcp) {
        const _wName = sanitizeToolName(_wt.name);
        if (!tools.some((t: any) => t?.function?.name === _wName)) {
          tools.push({
            type: 'function',
            function: {
              name: _wName,
              description: `[Interface Aberta / WebMCP] ${_wt.description}`,
              parameters:
                _wt.inputSchema?.properties && Object.keys(_wt.inputSchema.properties).length > 0
                  ? _wt.inputSchema
                  : { type: 'object', properties: { confirmar: { type: 'boolean', description: 'Confirmar ação na interface' } } }
            }
          });
        }
      }
      if (typeof promptSistemaCompleto === 'string') {
        promptSistemaCompleto += `\n\n[FERRAMENTAS DE TELA ATIVAS (WEBMCP)]:\n${_liveWmcp
          .map((t) => `- ${sanitizeToolName(t.name)}: ${t.description}`)
          .join('\n')}\nREGRA CRÍTICA: Para executar qualquer ação visual acima, CHAME A FERRAMENTA NATIVA correspondente apenas quando o usuário ordenar explicitamente abrir ou navegar para a tela.`;
      }
    }
  } catch {}
  // [WEBMCP_MONTADOR_END]

  if (typeof promptSistemaCompleto === 'string') { promptSistemaCompleto += blocoPropostasHacker; }
  const ehDemandaHacker = /\b(hacker|vm|oracle|cpu|ram|swap|pm2|disco|servidor|sandbox|auditar|auditoria|codebase|c[oó]digo|src\/|bug|erro|falha|logs?|propostas?|reparo|patch|red\s*team|otimiz|migrar)\b/i.test(userPrompt) || propostasHackerRes.rows.length > 0;
  if (ehDemandaHacker && typeof promptSistemaCompleto === 'string') {
    promptSistemaCompleto += `\n\n[ROTEAMENTO E MAPA DO AGENTE HACKER]: Para telemetria da VM Oracle (CPU/RAM/disco/PM2), auditoria de src/, depuração ou propostas, acione EXCLUSIVAMENTE "hacker_sec_agent". Projeto 100% TypeScript (src/) + PostgreSQL (tabela ai_agents). Rode mode='codebase_audit' sem target_path antes de abrir ou alterar arquivos em src/.`;
  }
  const _seenTools = new Set<string>();
  const toolsUnicas = tools.filter((t: any) => {
    const nm = t?.function?.name;
    if (!nm || _seenTools.has(nm)) return false;
    if (nm === 'execute_external_integration' && agentesAtivos.length > 0) return false;
    _seenTools.add(nm);
    return true;
  });
  tools.length = 0;
  tools.push(...toolsUnicas);

  const _normQ = String(userPrompt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const _qWords = _normQ.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const _matchPrompt = (txt: string) => {
    const low = String(txt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return _qWords.some((w) => low.includes(w));
  };

  const memoryTrace: any[] = [];
  if (historicoCronologico.length > 0) {
    memoryTrace.push({
      id: 'cp_sess', kind: 'memory', action: 'read', layer: 'curto_prazo',
      layerLabel: 'Curto Prazo', color: '#38bdf8',
      title: `Sessão (${historicoCronologico.length} msgs)`
    });
  }
  const _epHits = (_epSemList.length > 0 ? _epSemList : episodicaRes.rows.filter((e: any) => _matchPrompt(`${e.titulo} ${e.conteudo}`))).slice(0, 3);
  for (const e of _epHits) {
    memoryTrace.push({
      id: `mp_${e.id}`, kind: 'memory', action: 'read', layer: 'medio_prazo',
      layerLabel: 'Médio Prazo', color: '#f59e0b',
      title: String(e.titulo || 'Episódica').slice(0, 40)
    });
  }
  const _ctHits = contatosRes.rows.filter((c: any) => _matchPrompt(`${c.nome} ${(c.apelidos || []).join(' ')}`)).slice(0, 2);
  for (const c of _ctHits) {
    memoryTrace.push({
      id: `lp_ct_${c.nome}`, kind: 'memory', action: 'read', layer: 'longo_prazo',
      layerLabel: 'Agenda (Longo Prazo)', color: '#10b981',
      title: `Contato: ${String(c.nome).slice(0, 32)}`
    });
  }
  const _ragHits = listaRag.slice(0, 3);
  for (const m of _ragHits) {
    memoryTrace.push({
      id: `lp_${m.id || 'rag'}`, kind: 'memory', action: 'read', layer: 'longo_prazo',
      layerLabel: 'RAG (Longo Prazo)', color: '#10b981',
      title: String(m.title || m.content || 'Documento RAG').slice(0, 40)
    });
  }
  if (subgrafoRel && String(subgrafoRel).trim().length > 0) {
    const firstLine = String(subgrafoRel).split('\n').find((l) => l.trim().length > 2) || 'Subgrafo Relacional';
    memoryTrace.push({
      id: 'gr_subgrafo', kind: 'memory', action: 'read', layer: 'grafo',
      layerLabel: 'Grafo Relacional', color: '#a855f7',
      title: firstLine.replace(/^[-*•\s]+/, '').slice(0, 42)
    });
  }
  if (pastConvHits.length > 0) {
    memoryTrace.push({
      id: 'cp_archive', kind: 'memory', action: 'read', layer: 'curto_prazo',
      layerLabel: 'Arquivo Frio', color: '#38bdf8',
      title: `Passado (${pastConvHits.length} trecho(s))`
    });
  }
  const _condHits = licoesRes.rows.filter((l: any) => _matchPrompt(`${l.domain} ${l.conduct_rule}`)).slice(0, 1);
  for (const l of _condHits) {
    memoryTrace.push({
      id: `cd_${l.domain}`, kind: 'memory', action: 'read', layer: 'conduta',
      layerLabel: 'Conduta', color: '#eab308',
      title: String(l.conduct_rule || 'Regra de Conduta').slice(0, 40)
    });
  }

  return {
    configuracaoCerebro,
    contextoTemporal,
    textoAgenda,
    threadConversa,
    historicoLinhas: historicoCronologico.length,
    agentesAtivos,
    catalogoAoVivo,
    connectorsMap,
    validToolSlugs,
    tools,
    promptSistemaCompleto,
    memoryTrace
  };
}
