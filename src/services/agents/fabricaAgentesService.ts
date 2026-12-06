import { pool } from '../../config/database.js';
import { getCentralBrainConfig, sanitizeToolName } from '../orchestrator/brainConfigAndUtils.js';
import { callOpenAICompatibleLLM } from '../orchestrator/llmAndPipelineRunner.js';
import { validarETestarSubagenteAntesDeSalvar } from './sandboxPreFlightValidator.js';

const CONFIG_TRAVAS = {
  LIMITE_HORARIO_CRAVADO: 3,
  LIMITE_DIARIO_CRAVADO: 8,
  HORA_INICIO_BLOQUEIO_NOTURNO: 22,
  HORA_FIM_BLOQUEIO_NOTURNO: 7,
  PERMITIR_CRIACAO_POR_CRON_OU_WATCHDOG: false
};

export interface ParametrosFabricaAgente {
  intencaoUsuario: string;
  origemChamada?: 'usuario_direto' | 'cron' | 'watchdog' | 'jarvis_orquestrador';
  forcarCriacao?: boolean;
}

let fabricaSchemaReady = false;
async function ensureFabricaColumns() {
  if (fabricaSchemaReady) return;
  await pool.query(`ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS schedules JSONB DEFAULT '[]'::jsonb;`).catch(() => {});
  await pool.query(`ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS schedule_enabled BOOLEAN DEFAULT FALSE;`).catch(() => {});
  await pool.query(`ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS cron_expression TEXT;`).catch(() => {});
  await pool.query(`ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS schedule_prompt TEXT;`).catch(() => {});
  await pool.query(`ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS next_agent_slug TEXT;`).catch(() => {});
  await pool.query(`ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS next_agent_slugs JSONB DEFAULT '[]'::jsonb;`).catch(() => {});
  fabricaSchemaReady = true;
}

function getHoraCampoGrande(): number {
  const cg = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Campo_Grande' }));
  return cg.getHours();
}

async function validarTravasDeCriacao(origem: string = 'usuario_direto'): Promise<{ permitido: boolean; motivo?: string }> {
  const horaAtual = getHoraCampoGrande();

  const emHorarioNoturno = horaAtual >= CONFIG_TRAVAS.HORA_INICIO_BLOQUEIO_NOTURNO || horaAtual < CONFIG_TRAVAS.HORA_FIM_BLOQUEIO_NOTURNO;
  if (emHorarioNoturno && origem !== 'usuario_direto') {
    return {
      permitido: false,
      motivo: `[TRAVA NOTURNA ATIVADA] Criações autônomas bloqueadas entre 22:00 e 07:00 em Campo Grande (Horário atual: ${horaAtual}h).`
    };
  }

  if (!CONFIG_TRAVAS.PERMITIR_CRIACAO_POR_CRON_OU_WATCHDOG && (origem === 'cron' || origem === 'watchdog')) {
    return {
      permitido: false,
      motivo: '[TRAVA DE ORIGEM] Criação automática rejeitada: disparos de rotina agendada ou auto-cura não têm permissão para criar agentes.'
    };
  }

  const [checagemHora, checagemDia] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM ai_agents WHERE created_at >= NOW() - INTERVAL '1 hour';`).catch(() => ({ rows: [{ total: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS total FROM ai_agents WHERE created_at >= NOW() - INTERVAL '24 hours';`).catch(() => ({ rows: [{ total: 0 }] }))
  ]);

  if (checagemHora.rows[0].total >= CONFIG_TRAVAS.LIMITE_HORARIO_CRAVADO) {
    return {
      permitido: false,
      motivo: `[TRAVA DE QUOTA HORÁRIA] Já foram criados ${checagemHora.rows[0].total} agentes na última hora (Máximo: ${CONFIG_TRAVAS.LIMITE_HORARIO_CRAVADO}).`
    };
  }
  if (checagemDia.rows[0].total >= CONFIG_TRAVAS.LIMITE_DIARIO_CRAVADO) {
    return {
      permitido: false,
      motivo: `[TRAVA DE QUOTA DIÁRIA] Já foram criados ${checagemDia.rows[0].total} agentes nas últimas 24h (Máximo: ${CONFIG_TRAVAS.LIMITE_DIARIO_CRAVADO}).`
    };
  }

  return { permitido: true };
}

async function obterInventarioEExemplos() {
  const [conectoresRes, agentesRes, fewShotCodeRes] = await Promise.all([
    pool.query(`SELECT provider_key, name, category, description FROM external_connectors WHERE is_enabled = true ORDER BY category ASC, name ASC;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT id, name, slug, agent_type, description, tools, schedule_enabled, cron_expression FROM ai_agents WHERE is_active = true ORDER BY id ASC;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT name, slug, description, LEFT(COALESCE(code_snippet, ''), 700) AS snippet FROM ai_agents WHERE is_active = true AND agent_type = 'code' AND LENGTH(COALESCE(code_snippet, '')) > 60 AND slug <> 'fabrica_agentes' ORDER BY updated_at DESC LIMIT 2;`).catch(() => ({ rows: [] as any[] }))
  ]);
  return {
    conectoresDisponiveis: conectoresRes.rows,
    agentesAtuais: agentesRes.rows,
    exemplosCode: fewShotCodeRes.rows
  };
}

function parseJsonSeguro(raw: string): any | null {
  const clean = String(raw || '').replace(/```json|```/gi, '').trim();
  const s = clean.indexOf('{');
  const e = clean.lastIndexOf('}');
  if (s === -1 || e <= s) return null;
  try {
    return JSON.parse(clean.slice(s, e + 1));
  } catch {
    return null;
  }
}

export async function construirOuEvoluirSubagente(dados: ParametrosFabricaAgente) {
  const { intencaoUsuario, origemChamada = 'jarvis_orquestrador' } = dados;
  await ensureFabricaColumns();

  const trava = await validarTravasDeCriacao(origemChamada);
  if (!trava.permitido) {
    console.warn(`🛡️ [Fábrica de Agentes] Ação bloqueada: ${trava.motivo}`);
    return { sucesso: false, bloqueadoPorTrava: true, mensagem: trava.motivo };
  }

  const { conectoresDisponiveis, agentesAtuais, exemplosCode } = await obterInventarioEExemplos();

  const resumoConectores = conectoresDisponiveis
    .map((c: any) => `- "${c.provider_key}" (${c.name} | ${c.category}): ${c.description || ''}`)
    .join('\n');

  const resumoAgentes = agentesAtuais
    .map((a: any) => `- "${a.name}" (slug: "${a.slug}" | tipo: ${a.agent_type} | tools: ${JSON.stringify(a.tools || [])}${a.schedule_enabled ? ` | cron: ${a.cron_expression}` : ''}): ${a.description || ''}`)
    .join('\n');

  const blocoExemplos = exemplosCode.length > 0
    ? `\n[MOLDE REAL DE AGENTES CODE QUE JÁ RODAM COM SUCESSO NESTA VM]:\n` +
      exemplosCode.map((ex: any) => `### ${ex.name} (${ex.slug}):\n${ex.snippet}`).join('\n\n')
    : '';

  const configCerebro = await getCentralBrainConfig();

  const promptEspecialista = `Você é o Arquiteto de Agentes Sênior 2.0, subordinado ao JARVIS. Projete ou evolua subagentes completos, prontos para produção e validados em Sandbox.

[CONEXÕES E TOOLS DISPONÍVEIS NO SERVIDOR]
${resumoConectores || 'Nenhuma ferramenta externa cadastrada.'}

[AGENTES ATIVOS NO ECOSSISTEMA]
${resumoAgentes || 'Nenhum agente ativo.'}
${blocoExemplos}

REGRAS OBRIGATÓRIAS DE ENGENHARIA:
1. SEM DUPLICIDADE: Se já existir um agente no mesmo domínio, use "acao": "ATUALIZAR" com o mesmo "slug". Slugs sempre limpos em snake_case (nunca timestamps).
2. HIERARQUIA DE CUSTO:
   - "code" (0 tokens): cálculos, monitores, alertas periódicos, APIs públicas/webhooks, filtros e automações determinísticas.
   - "api" (0 tokens): endpoint REST único parametrizado.
   - "mcp": servidor Model Context Protocol.
   - "llm": apenas quando exigir interpretação semântica/redação complexa.
3. SDK NATIVO PARA AGENT_TYPE = "code" (ESTRITO):
   - NUNCA envolva em "async function(payload, env) { ... }" — escreva APENAS o corpo da função encerrando com "return { ... };" ou "return 'texto';".
   - NUNCA use require(), import, child_process ou fs. Use fetch() nativo e o objeto "env":
     • await env.state.get(chave, defaultVal) / await env.state.set(chave, valor) / await env.state.delete(chave) -> estado persistente no PostgreSQL.
     • await env.notifyChat(texto, titulo?) -> alerta dourado direto no chat do JARVIS.
     • await env.sendWhatsApp(texto, numeroOpcional?) -> WhatsApp (se omitir número, entrega direto no chat JARVIS).
     • await env.callConnector(providerKey, params) -> reutiliza conectores autenticados.
     • env.nowCampoGrande() -> { iso, br, hour, minute, dayOfWeek } no fuso -04:00.
     • env.IS_PREFLIGHT -> true durante validação na Sandbox.
4. AUTO-AGENDAMENTO (CRON EM CAMPO GRANDE -04:00) E ENCADEAMENTO:
   - Se o usuário pedir periodicidade (ex: "a cada 30 min" -> "*/30 * * * *", "todo dia às 8h" -> "0 8 * * *", "a cada hora" -> "0 * * * *"), preencha "agendamentos" com cron_expression e schedule_prompt.
   - Para compor com especialistas existentes sem duplicar lógica, preencha "proximo_agente_slug".

Responda SOMENTE JSON puro válido no formato:
{
  "acao": "CRIAR" | "ATUALIZAR",
  "nome": "Nome do Agente",
  "slug": "identificador_snake_case",
  "tipo_agente": "code" | "api" | "mcp" | "llm",
  "descricao_gatilho": "Quando o JARVIS deve acionar este especialista",
  "prompt_sistema": "Instruções claras do agente (ou guia de extração)",
  "codigo_javascript": "Corpo JS puro terminando com return ... (apenas se tipo_agente=code)",
  "url_endpoint": "URL (apenas se api/mcp)",
  "metodo_http": "GET" | "POST",
  "modelo_ia": "${configCerebro.model || 'llama-3.3-70b-versatile'}",
  "ferramentas_selecionadas": [],
  "proximo_agente_slug": "",
  "agendamentos": [
    { "label": "Nome da rotina", "cron_expression": "*/30 * * * *", "schedule_prompt": "Ordem a executar" }
  ],
  "icone": "🤖",
  "justificativa_arquitetural": "Por que esta estrutura foi escolhida"
}`;

  const mensagens: any[] = [
    { role: 'system', content: promptEspecialista },
    { role: 'user', content: `Demanda do usuário: "${intencaoUsuario}"` }
  ];

  let planoAprovado: any = null;
  let preflightFinal: any = null;
  let tentativas = 0;
  let ultimoErro = '';

  // Loop fechado de auto-correção na Sandbox (até 3 tentativas antes de salvar)
  for (let attempt = 1; attempt <= 3; attempt++) {
    tentativas = attempt;
    const completion: any = await callOpenAICompatibleLLM({
      provider: configCerebro.provider,
      model: configCerebro.model,
      apiKey: configCerebro.api_key,
      baseUrl: configCerebro.base_url,
      messages: mensagens,
      temperature: attempt === 1 ? 0.1 : 0.2
    });

    const rawContent = String(completion?.choices?.[0]?.message?.content || '').trim();
    const plano = parseJsonSeguro(rawContent);
    if (!plano || typeof plano !== 'object') {
      ultimoErro = 'Resposta fora do formato JSON válido.';
      mensagens.push({ role: 'assistant', content: rawContent || '{}' });
      mensagens.push({ role: 'user', content: `ERRO: ${ultimoErro} Retorne APENAS o objeto JSON puro sem comentários extras.` });
      continue;
    }

    const slugCand = sanitizeToolName(plano.slug || plano.nome || 'novo_agente').slice(0, 48);
    const tipoCand = String(plano.tipo_agente || 'llm').toLowerCase().trim();
    const preflight = await validarETestarSubagenteAntesDeSalvar({
      name: String(plano.nome || slugCand),
      slug: slugCand,
      agent_type: tipoCand,
      code_snippet: tipoCand === 'code' ? String(plano.codigo_javascript || '') : undefined,
      system_prompt: String(plano.prompt_sistema || ''),
      endpoint_url: String(plano.url_endpoint || ''),
      tools: Array.isArray(plano.ferramentas_selecionadas) ? plano.ferramentas_selecionadas : []
    });

    if (preflight.aprovado) {
      if (preflight.codeSanitizado) plano.codigo_javascript = preflight.codeSanitizado;
      plano.slug = slugCand;
      plano.tipo_agente = tipoCand;
      planoAprovado = plano;
      preflightFinal = preflight;
      break;
    }

    ultimoErro = preflight.erro || 'Falha desconhecida no pré-teste Sandbox.';
    console.warn(`🧪 [Arquiteto 2.0] Tentativa ${attempt}/3 reprovada na Sandbox (${slugCand}): ${ultimoErro}`);
    mensagens.push({ role: 'assistant', content: rawContent });
    mensagens.push({
      role: 'user',
      content: `[PRÉ-TESTE SANDBOX REPROVADO — TENTATIVA ${attempt}/3]:\nErro exato: ${ultimoErro}\n\nCorrija o código/configuração mantendo o formato JSON puro (lembre: corpo JS sem wrapper function(...), sem require(), usando fetch() e env.state/env.notifyChat/env.sendWhatsApp e encerrando com return).`
    });
  }

  if (!planoAprovado) {
    return {
      sucesso: false,
      tentativas,
      mensagem: `O Arquiteto 2.0 tentou ${tentativas} vezes validar o subagente na Sandbox, mas reprovou antes de salvar: ${ultimoErro}`
    };
  }

  const slugLimpo = planoAprovado.slug;
  const toolsLimpos = Array.isArray(planoAprovado.ferramentas_selecionadas)
    ? Array.from(new Set(planoAprovado.ferramentas_selecionadas.map((t: any) => sanitizeToolName(String(t))).filter(Boolean)))
    : [];

  // Normaliza agendamentos (schedules JSONB multi-disparo)
  const rawScheds = Array.isArray(planoAprovado.agendamentos) ? planoAprovado.agendamentos : [];
  const schedulesNorm = rawScheds
    .filter((sc: any) => sc && String(sc.cron_expression || '').trim().split(/\s+/).length === 5)
    .map((sc: any, idx: number) => ({
      id: `sched_${slugLimpo}_${idx + 1}`,
      label: String(sc.label || `Disparo #${idx + 1}`).trim(),
      enabled: true,
      cron_expression: String(sc.cron_expression).trim(),
      schedule_prompt: String(sc.schedule_prompt || planoAprovado.descricao_gatilho || `Executar ${planoAprovado.nome}`).trim(),
      last_run: null
    }));

  const scheduleEnabled = schedulesNorm.length > 0;
  const primaryCron = schedulesNorm[0]?.cron_expression || null;
  const primarySchedPrompt = schedulesNorm[0]?.schedule_prompt || null;
  const nextSlug = String(planoAprovado.proximo_agente_slug || '').trim() || null;
  const nextSlugs = nextSlug ? [nextSlug] : [];

  // Backup real do prompt ANTERIOR em prompt_versions antes de sobrescrever
  const existingRes = await pool
    .query(`SELECT system_prompt, model, provider FROM ai_agents WHERE slug = $1 LIMIT 1;`, [slugLimpo])
    .catch(() => ({ rows: [] as any[] }));
  if (existingRes.rows.length > 0) {
    const prev = existingRes.rows[0];
    await pool.query(
      `INSERT INTO prompt_versions (target_slug, system_prompt, model, provider) VALUES ($1, $2, $3, $4);`,
      [slugLimpo, prev.system_prompt || '', prev.model || '', prev.provider || configCerebro.provider || 'groq']
    ).catch(() => {});
  }

  const resultadoPersistencia = await pool.query(
    `INSERT INTO ai_agents (
       name, slug, description, system_prompt, agent_type,
       code_snippet, endpoint_url, http_method, model, provider,
       tools, icon, next_agent_slug, next_agent_slugs,
       schedule_enabled, cron_expression, schedule_prompt, schedules,
       is_active, updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15,$16,$17,$18::jsonb,TRUE,NOW())
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       system_prompt = EXCLUDED.system_prompt,
       agent_type = EXCLUDED.agent_type,
       code_snippet = EXCLUDED.code_snippet,
       endpoint_url = EXCLUDED.endpoint_url,
       http_method = EXCLUDED.http_method,
       model = EXCLUDED.model,
       tools = EXCLUDED.tools,
       icon = EXCLUDED.icon,
       next_agent_slug = COALESCE(EXCLUDED.next_agent_slug, ai_agents.next_agent_slug),
       next_agent_slugs = CASE WHEN jsonb_array_length(EXCLUDED.next_agent_slugs) > 0 THEN EXCLUDED.next_agent_slugs ELSE ai_agents.next_agent_slugs END,
       schedule_enabled = CASE WHEN EXCLUDED.schedule_enabled THEN TRUE ELSE ai_agents.schedule_enabled END,
       cron_expression = COALESCE(EXCLUDED.cron_expression, ai_agents.cron_expression),
       schedule_prompt = COALESCE(EXCLUDED.schedule_prompt, ai_agents.schedule_prompt),
       schedules = CASE WHEN jsonb_array_length(EXCLUDED.schedules) > 0 THEN EXCLUDED.schedules ELSE ai_agents.schedules END,
       is_active = TRUE,
       updated_at = NOW()
     RETURNING id, name, slug, agent_type, tools, schedule_enabled, cron_expression, next_agent_slug;`,
    [
      String(planoAprovado.nome || 'Subagente Especialista').trim(),
      slugLimpo,
      String(planoAprovado.descricao_gatilho || '').trim(),
      String(planoAprovado.prompt_sistema || '').trim(),
      planoAprovado.tipo_agente,
      planoAprovado.tipo_agente === 'code' ? String(planoAprovado.codigo_javascript || '') : null,
      planoAprovado.url_endpoint || null,
      String(planoAprovado.metodo_http || 'GET').toUpperCase(),
      planoAprovado.modelo_ia || configCerebro.model || 'llama-3.3-70b-versatile',
      configCerebro.provider || 'groq',
      JSON.stringify(toolsLimpos),
      planoAprovado.icone || (planoAprovado.tipo_agente === 'code' ? '💻' : '🤖'),
      nextSlug,
      JSON.stringify(nextSlugs),
      scheduleEnabled,
      primaryCron,
      primarySchedPrompt,
      JSON.stringify(schedulesNorm)
    ]
  );

  return {
    sucesso: true,
    acaoExecutada: planoAprovado.acao || (existingRes.rows.length > 0 ? 'ATUALIZAR' : 'CRIAR'),
    validadoEmSandbox: true,
    tentativasSandbox: tentativas,
    latenciaSandboxMs: preflightFinal?.latenciaMs || 0,
    amostraSaidaSandbox: preflightFinal?.sampleOutput ?? null,
    agendamentosConfigurados: schedulesNorm.length,
    agente: resultadoPersistencia.rows[0],
    detalhes: planoAprovado.justificativa_arquitetural || 'Subagente validado na Sandbox e salvo no ecossistema.'
  };
}
