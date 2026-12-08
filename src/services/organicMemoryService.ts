import { pool } from '../config/database.js';
import { getCentralBrainConfig } from './orchestrator/brainConfigAndUtils.js';
import { callOpenAICompatibleLLM } from './orchestrator/llmAndPipelineRunner.js';
import { executarGerenciamentoMemoria } from './orchestrator/brainMetaTools.js';
import { upsertKnowledgeTriplet } from './knowledgeGraphService.js';
import { recordConductLesson } from './conductMemoryService.js';

let schemaEnsured = false;
const lastExtractAtBySession = new Map<string, number>();
const summaryInFlight = new Set<string>();

export async function ensureOrganicMemorySchema(): Promise<void> {
  if (schemaEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jarvis_session_summaries (
      session_id VARCHAR(120) PRIMARY KEY,
      summary_text TEXT NOT NULL DEFAULT '',
      last_message_id BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `).catch(() => {});
  schemaEnsured = true;
}

export async function getSessionSummary(sessionId: string): Promise<string> {
  if (!sessionId) return '';
  try {
    await ensureOrganicMemorySchema();
    const res = await pool.query(
      `SELECT summary_text FROM jarvis_session_summaries WHERE session_id = $1 LIMIT 1;`,
      [sessionId]
    );
    return String(res.rows[0]?.summary_text || '').trim();
  } catch {
    return '';
  }
}

function shouldRunOrganicExtraction(userPrompt: string, executedTools: string[]): boolean {
  const txt = String(userPrompt || '').trim();
  const ehCorrecaoCurta = /\b(n[aã]o me chame|prefiro que|errou|errado|corrigindo|n[aã]o fa[cç]a|nunca fa[cç]a|sempre responda|seja mais|fale mais|mais direto|mais resumido)\b/i.test(txt);
  if ((txt.length < 22 && !ehCorrecaoCurta) || txt.length < 10 || txt.length > 1500) return false;

  // Se o turno já chamou qualquer ferramenta de memória/grafo/persona, não duplica
  const memTools = new Set([
    'gerenciar_memoria_cognitiva',
    'registrar_grafo_conhecimento',
    'salvar_contato_agenda',
    'salvar_memoria_permanente',
    'update_persona_and_behavior',
    'registrar_licao_conduta'
  ]);
  if (executedTools.some((t) => memTools.has(String(t || '').toLowerCase()))) return false;

  // Ignora comandos operacionais triviais (luz, ar, hora, cotação avulsa, saudação)
  const ehComandoTrivial = /^(oi|ol[aá]|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|tudo bem|que horas|lig[ae]|deslig[ae]|apag[ae]|acend[ae]|aument[ae]|diminu[ae]|abr[ae]\s+o\s+|cota[cç][aã]o)/i.test(txt);
  if (ehComandoTrivial && txt.length < 65) return false;

  // Sinais orgânicos de médio prazo (projetos, compras, pendências, hábitos) ou grafo (pessoas/locais/vínculos)
  const sinalOrganico = /\b(vou|vamos|preciso|tenho que|estou fazendo|estou planejando|projeto|reforma|viagem|or[cç]amento|comprar|lista de compras|consulta|exame|m[eé]dic[oa]|dentista|cl[ií]nica|hospital|escola|trabalho|empresa|escrit[oó]rio|minha esposa|meu filho|minha filha|minha m[aã]e|meu pai|meu irm[aã]o|minha irm[aã]|alergia|rotina|h[aá]bito|treino|toda semana|todo dia|prefiro|gosto de|moro em|endere[cç]o|carro|im[oó]vel|apartamento|casa nova)\b/i.test(txt);
  return ehCorrecaoCurta || sinalOrganico;
}

function extractFirstJsonObject(raw: string): any | null {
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

/**
 * Extrator silencioso pós-turno (0 ms de impacto na resposta ao usuário).
 */
export async function extractOrganicMemoryPostTurn(params: {
  sessionId: string;
  userPrompt: string;
  assistantResponse: string;
  executedTools?: string[];
  brainConfig?: any;
}): Promise<void> {
  const { sessionId, userPrompt, assistantResponse, executedTools = [], brainConfig } = params;
  if (!shouldRunOrganicExtraction(userPrompt, executedTools)) return;

  const now = Date.now();
  const last = lastExtractAtBySession.get(sessionId) || 0;
  if (now - last < 12000) return;
  lastExtractAtBySession.set(sessionId, now);

  try {
    const cfg = brainConfig || await getCentralBrainConfig();
    if (!cfg?.api_key && cfg?.provider !== 'ollama') return;

    const out: any = await callOpenAICompatibleLLM({
      provider: cfg.provider,
      model: cfg.model,
      apiKey: cfg.api_key,
      baseUrl: cfg.base_url,
      temperature: 0.1,
      messages: [
        {
          role: 'system',
          content: `Você é o extrator silencioso de memória do JARVIS. Analise APENAS o que o USUÁRIO afirmou de fato.
Retorne SOMENTE JSON válido no formato:
{"episodic":[{"titulo":"...","conteudo":"...","categoria":"contexto_semanal|tarefa_ativa|projeto|habito","dias_validade":21}],"graph":[{"source":"...","sourceType":"pessoa|empresa|ativo|imovel|dispositivo|saude|conceito","relation":"RELACAO_EM_MAIUSCULO","target":"...","targetType":"pessoa|empresa|ativo|imovel|dispositivo|saude|conceito"}],"conduct":[{"outcome_type":"erro|acerto","domain":"geral|financas|casa|agenda|comunicacao|saude|sistema","conduct_rule":"regra clara e permanente"}]}

REGRAS ESTRITAS:
- Na dúvida, retorne listas vazias {"episodic":[],"graph":[]}.
- NÃO salve perguntas comuns, comandos de automação, cotações pontuais nem suposições.
- "episodic": máximo 1 item, apenas pendências reais, listas, projetos ou hábitos explícitos.
- "graph": máximo 2 triplas, apenas entidades/vínculos duráveis explicitamente afirmados pelo usuário.`
        },
        {
          role: 'user',
          content: `Fala do usuário: "${userPrompt}"\nResposta do JARVIS (apenas contexto): "${String(assistantResponse || '').slice(0, 300)}"`
        }
      ]
    });

    const parsed = extractFirstJsonObject(out?.choices?.[0]?.message?.content || '');
    if (!parsed || typeof parsed !== 'object') return;

    const episodicList = Array.isArray(parsed.episodic) ? parsed.episodic.slice(0, 1) : [];
    for (const ep of episodicList) {
      const titulo = String(ep?.titulo || '').trim();
      const conteudo = String(ep?.conteudo || '').trim();
      if (titulo.length < 3 || conteudo.length < 6) continue;
      await executarGerenciamentoMemoria({
        acao: 'salvar',
        tipo_memoria: 'medio_prazo',
        titulo: titulo.slice(0, 120),
        conteudo: conteudo.slice(0, 600),
        categoria: String(ep?.categoria || 'contexto_semanal'),
        dias_validade: Number(ep?.dias_validade) || undefined,
        session_id: sessionId
      }).catch(() => {});
      console.log(`🧠 [Memória Orgânica] Médio prazo capturado: "${titulo}"`);
    }

    const graphList = Array.isArray(parsed.graph) ? parsed.graph.slice(0, 2) : [];
    for (const g of graphList) {
      const source = String(g?.source || '').trim();
      const relation = String(g?.relation || '').trim();
      const target = String(g?.target || '').trim();
      if (source.length < 2 || relation.length < 2 || target.length < 2) continue;
      await upsertKnowledgeTriplet({
        source,
        sourceType: g?.sourceType || 'conceito',
        relation,
        target,
        targetType: g?.targetType || 'conceito',
        metadata: { origem: 'organic_post_turn', sessionId }
      }).catch(() => {});
      console.log(`🕸️ [Memória Orgânica] Grafo atualizado: ${source} -[${relation}]-> ${target}`);
    }

    const conductList = Array.isArray(parsed.conduct) ? parsed.conduct.slice(0, 1) : [];
    for (const c of conductList) {
      const regra = String(c?.conduct_rule || '').trim();
      if (regra.length < 8) continue;
      await recordConductLesson({
        outcome_type: c?.outcome_type === 'acerto' ? 'acerto' : 'erro',
        domain: String(c?.domain || 'geral'),
        trigger_context: userPrompt.slice(0, 140),
        conduct_rule: regra.slice(0, 300)
      }).catch(() => {});
      console.log(`🎓 [Memória Orgânica] Conduta aprendida (${c?.outcome_type || 'erro'}): "${regra.slice(0, 80)}"`);
    }
  } catch (err: any) {
    console.warn('⚠️ [Memória Orgânica] Aviso silencioso:', err?.message || err);
  }
}

/**
 * Resumo rolante de sessão: compacta mensagens antigas (fora da janela ativa de 16 turnos)
 * antes que se percam ou sejam podadas pelo Memory Janitor.
 */
export async function maybeRefreshSessionSummary(
  sessionId: string,
  brainConfig?: any,
  force = false
): Promise<boolean> {
  if (!sessionId || summaryInFlight.has(sessionId)) return false;
  if (!force && !['sess_main_admin', 'main_neural_session'].includes(sessionId) && !sessionId.startsWith('canal_')) {
    return false;
  }

  summaryInFlight.add(sessionId);
  try {
    await ensureOrganicMemorySchema();
    const curRes = await pool.query(
      `SELECT summary_text, last_message_id FROM jarvis_session_summaries WHERE session_id = $1 LIMIT 1;`,
      [sessionId]
    );
    const prevSummary = String(curRes.rows[0]?.summary_text || '').trim();
    const lastId = Number(curRes.rows[0]?.last_message_id || 0);

    // Pega o corte da janela ativa (16 mensagens reais mais recentes ficam fora do resumo)
    const activeWinRes = await pool.query(
      `SELECT id FROM jarvis_chat_memory
       WHERE session_id = $1 AND role IN ('user', 'assistant') AND COALESCE(content, '') NOT LIKE '[ALERTA%'
       ORDER BY id DESC LIMIT 16;`,
      [sessionId]
    );
    if (activeWinRes.rows.length < 16) return false;
    const minActiveId = Number(activeWinRes.rows[activeWinRes.rows.length - 1].id);

    const pendingRes = await pool.query(
      `SELECT id, role, content FROM jarvis_chat_memory
       WHERE session_id = $1 AND role IN ('user', 'assistant')
         AND COALESCE(content, '') NOT LIKE '[ALERTA%'
         AND id > $2 AND id < $3
       ORDER BY id ASC LIMIT 30;`,
      [sessionId, lastId, minActiveId]
    );

    const minBatch = force ? 6 : 14;
    if (pendingRes.rows.length < minBatch) return false;

    const cfg = brainConfig || await getCentralBrainConfig();
    if (!cfg?.api_key && cfg?.provider !== 'ollama') return false;

    const dialogo = pendingRes.rows
      .map((r: any) => `${r.role === 'user' ? 'Usuário' : 'JARVIS'}: ${String(r.content || '').replace(/\s+/g, ' ').slice(0, 260)}`)
      .join('\n');

    const resLlm: any = await callOpenAICompatibleLLM({
      provider: cfg.provider,
      model: cfg.model,
      apiKey: cfg.api_key,
      baseUrl: cfg.base_url,
      temperature: 0.15,
      messages: [
        {
          role: 'system',
          content: 'Atualize o resumo contínuo da conversa do JARVIS com o usuário em português do Brasil. Seja denso e objetivo (máximo 900 caracteres, em tópicos curtos): preserve apenas assuntos em aberto, decisões tomadas, nomes/preferências citados e contexto útil para retomar a conversa depois. Descarte saudações e comandos já concluídos.'
        },
        {
          role: 'user',
          content: `${prevSummary ? `[RESUMO ANTERIOR]:\n${prevSummary}\n\n` : ''}[NOVAS MENSAGENS QUE SAÍRAM DA JANELA ATIVA]:\n${dialogo}\n\nRetorne apenas o novo resumo consolidado.`
        }
      ]
    });

    const newSummary = String(resLlm?.choices?.[0]?.message?.content || '').trim().slice(0, 1200);
    if (!newSummary) return false;

    const newestSummarizedId = Number(pendingRes.rows[pendingRes.rows.length - 1].id);
    await pool.query(
      `INSERT INTO jarvis_session_summaries (session_id, summary_text, last_message_id, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (session_id) DO UPDATE
       SET summary_text = EXCLUDED.summary_text,
           last_message_id = EXCLUDED.last_message_id,
           updated_at = NOW();`,
      [sessionId, newSummary, newestSummarizedId]
    );
    console.log(`📜 [Resumo Rolante] Sessão ${sessionId} compactada (+${pendingRes.rows.length} msgs, até ID ${newestSummarizedId}).`);
    if (force && pendingRes.rows.length >= 30) {
      summaryInFlight.delete(sessionId);
      await maybeRefreshSessionSummary(sessionId, cfg, true).catch(() => {});
    }
    return true;
  } catch (err: any) {
    console.warn('⚠️ [Resumo Rolante] Aviso:', err?.message || err);
    return false;
  } finally {
    summaryInFlight.delete(sessionId);
  }
}
