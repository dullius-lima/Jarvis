import { pool, isPgVectorAvailable } from '../config/database.js';
import { getCentralBrainConfig } from './orchestrator/brainConfigAndUtils.js';
import { callOpenAICompatibleLLM } from './orchestrator/llmAndPipelineRunner.js';
import { loadVaultKeys } from './orchestrator/resilientLlmRouter.js';
import { executarGerenciamentoMemoria } from './orchestrator/brainMetaTools.js';
import { upsertKnowledgeTriplet } from './knowledgeGraphService.js';
import { recordConductLesson } from './conductMemoryService.js';
import {
  generateEmbeddingDetailed,
  getTurnQueryEmbedding,
  searchVectorDocuments,
  normalizeTokens
} from './ragService.js';

let schemaEnsured = false;
const lastExtractAtBySession = new Map<string, number>();
const summaryInFlight = new Set<string>();

const CORE_SESSIONS = ['sess_main_admin', 'main_neural_session', 'android-always-on'];

export async function ensureOrganicMemorySchema(): Promise<void> {
  if (schemaEnsured) return;
  await pool
    .query(`
      CREATE TABLE IF NOT EXISTS jarvis_session_summaries (
        session_id VARCHAR(120) PRIMARY KEY,
        summary_text TEXT NOT NULL DEFAULT '',
        last_message_id BIGINT NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `)
    .catch(() => {});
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

  const memTools = new Set([
    'gerenciar_memoria_cognitiva',
    'registrar_grafo_conhecimento',
    'salvar_contato_agenda',
    'salvar_memoria_permanente',
    'update_persona_and_behavior',
    'registrar_licao_conduta'
  ]);
  if (executedTools.some((t) => memTools.has(String(t || '').toLowerCase()))) return false;

  const ehComandoTrivial = /^(oi|ol[aá]|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|tudo bem|que horas|lig[ae]|deslig[ae]|apag[ae]|acend[ae]|aument[ae]|diminu[ae]|abr[ae]\s+o\s+|cota[cç][aã]o)/i.test(txt);
  if (ehComandoTrivial && txt.length < 65) return false;

  const sinalOrganico = /\b(estou planejando|novo projeto|reforma|viagem|or[cç]amento|lista de compras|consulta|exame|m[eé]dic[oa]|dentista|cl[ií]nica|hospital|escola|minha empresa|meu escrit[oó]rio|minha esposa|meu filho|minha filha|minha m[aã]e|meu pai|meu irm[aã]o|minha irm[aã]|alergia|rotina|h[aá]bito|treino|toda semana|todo dia|prefiro|gosto de|moro em|endere[cç]o|im[oó]vel|apartamento|casa nova|sou\s+al[eé]rgic|meu\s+tipo\s+sangu[ií]neo|anivers[aá]rio)\b/i.test(txt);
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

async function resolveLightBackgroundLlm(cfg: any) {
  // Respeita sempre a LLM escolhida pelo usuário no painel (só troca se JARVIS_BG_MODEL for definido no .env)
  if (process.env.JARVIS_BG_MODEL && process.env.JARVIS_BG_PROVIDER) {
    try {
      const keys = await loadVaultKeys();
      const p = process.env.JARVIS_BG_PROVIDER.toLowerCase().trim();
      const k = (keys as any)[p] || cfg.api_key;
      if (k || p === 'ollama') {
        return { provider: p, model: process.env.JARVIS_BG_MODEL.trim(), apiKey: k, baseUrl: process.env.JARVIS_BG_BASE_URL || '' };
      }
    } catch {}
  }
  return { provider: cfg.provider, model: cfg.model, apiKey: cfg.api_key, baseUrl: cfg.base_url };
}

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
    const cfg = brainConfig || (await getCentralBrainConfig());
    if (!cfg?.api_key && cfg?.provider !== 'ollama') return;

    const bgLlm = await resolveLightBackgroundLlm(cfg);
    const out: any = await callOpenAICompatibleLLM({
      provider: bgLlm.provider,
      model: bgLlm.model,
      apiKey: bgLlm.apiKey,
      baseUrl: bgLlm.baseUrl,
      temperature: 0.1,
      messages: [
        {
          role: 'system',
          content: `Você é o extrator silencioso de memória do JARVIS. Analise APENAS o que o USUÁRIO afirmou de fato.
Retorne SOMENTE JSON válido no formato:
{"episodic":[{"titulo":"...","conteudo":"...","categoria":"contexto_semanal|tarefa_ativa|projeto|habito","dias_validade":21}],"long_term":[{"titulo":"...","conteudo":"..."}],"graph":[{"source":"...","sourceType":"pessoa|empresa|ativo|imovel|dispositivo|saude|conceito","relation":"RELACAO_EM_MAIUSCULO","target":"...","targetType":"pessoa|empresa|ativo|imovel|dispositivo|saude|conceito"}],"conduct":[{"outcome_type":"erro|acerto","domain":"geral|financas|casa|agenda|comunicacao|saude|sistema","conduct_rule":"regra clara e permanente"}]}

REGRAS ESTRITAS:
- Na dúvida, retorne listas vazias {"episodic":[],"long_term":[],"graph":[],"conduct":[]}.
- NÃO salve perguntas comuns, comandos de automação, cotações pontuais nem suposições.
- "episodic": máximo 1 item, apenas pendências temporárias, listas, projetos ou hábitos explícitos.
- "long_term": máximo 1 item, SOMENTE fatos imutáveis/duráveis (alergias, endereço residencial, profissão, aniversário, preferências definitivas de vida).
- "graph": máximo 2 triplas, apenas entidades/vínculos duráveis explicitamente afirmados pelo usuário.
- "conduct": máximo 1 regra quando o usuário corrigir ou aprovar explicitamente o comportamento do JARVIS.`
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

    const longTermList = Array.isArray(parsed.long_term) ? parsed.long_term.slice(0, 1) : [];
    for (const lt of longTermList) {
      const titulo = String(lt?.titulo || '').trim();
      const conteudo = String(lt?.conteudo || '').trim();
      if (titulo.length < 3 || conteudo.length < 8) continue;
      // Deduplicação semântica antes de gravar no longo prazo
      const dupSem = await searchVectorDocuments({ queryText: `${titulo} ${conteudo}`, matchCount: 1, matchThreshold: 0.86 }).catch(() => []);
      if (dupSem.length > 0) {
        console.log(`🧠 [Memória Orgânica] Longo prazo já existente (sim=${dupSem[0].similarity}), ignorando duplicata: "${titulo}"`);
        continue;
      }
      await executarGerenciamentoMemoria({
        acao: 'salvar',
        tipo_memoria: 'longo_prazo',
        titulo: titulo.slice(0, 120),
        conteudo: conteudo.slice(0, 600),
        categoria: 'permanente',
        session_id: sessionId
      }).catch(() => {});
      console.log(`🏛️ [Memória Orgânica] Longo prazo capturado: "${titulo}"`);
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
 * Resumo rolante de sessão com vetorização em background
 */
export async function maybeRefreshSessionSummary(
  sessionId: string,
  brainConfig?: any,
  force = false
): Promise<boolean> {
  if (!sessionId || summaryInFlight.has(sessionId)) return false;
  if (!force && !CORE_SESSIONS.includes(sessionId) && !sessionId.startsWith('canal_')) {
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

    const cfg = brainConfig || (await getCentralBrainConfig());
    if (!cfg?.api_key && cfg?.provider !== 'ollama') return false;

    const dialogo = pendingRes.rows
      .map((r: any) => `${r.role === 'user' ? 'Usuário' : 'JARVIS'}: ${String(r.content || '').replace(/\s+/g, ' ').slice(0, 260)}`)
      .join('\n');

    const bgSumLlm = await resolveLightBackgroundLlm(cfg);
    const resLlm: any = await callOpenAICompatibleLLM({
      provider: bgSumLlm.provider,
      model: bgSumLlm.model,
      apiKey: bgSumLlm.apiKey,
      baseUrl: bgSumLlm.baseUrl,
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

    // Vetoriza o resumo em background para buscas cruzadas entre sessões
    (async () => {
      const emb = await generateEmbeddingDetailed(newSummary, 'RETRIEVAL_DOCUMENT');
      if (emb.model === 'empty') return;
      const hasVec = await isPgVectorAvailable();
      if (hasVec) {
        await pool.query(`UPDATE jarvis_session_summaries SET embedding = $1::vector WHERE session_id = $2;`, [`[${emb.vector.join(',')}]`, sessionId]).catch(() => {});
      }
    })().catch(() => {});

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

/**
 * Busca Unificada em Memórias Passadas:
 * 1) Arquivo Frio (jarvis_chat_archive) via pgvector HNSW + léxica
 * 2) Mensagens antigas ainda em jarvis_chat_memory (fora da janela ativa + outras sessões como android-always-on)
 * 3) Resumos rolantes de outras sessões (jarvis_session_summaries)
 */
export async function searchPastConversations(
  queryText: string,
  currentSessionId = '',
  limit = 6,
  precomputedEmbedding?: number[]
): Promise<Array<{ source: string; session_id: string; role: string; content: string; created_at: string; score: number }>> {
  const cleanQ = String(queryText || '').trim();
  if (cleanQ.length < 3) return [];

  const STOP_PAST = new Set([
    'que', 'para', 'com', 'dos', 'das', 'uma', 'como', 'qual', 'quais', 'onde', 'quem',
    'sobre', 'jarvis', 'favor', 'voce', 'lembra', 'lembre', 'falamos', 'conversamos',
    'disse', 'falei', 'ontem', 'semana', 'passada', 'passado', 'outro', 'dia', 'antes'
  ]);
  const tokens = Array.from(
    new Set(normalizeTokens(cleanQ).filter((t) => t.length >= 3 && !STOP_PAST.has(t)))
  ).slice(0, 6);

  const embRes =
    Array.isArray(precomputedEmbedding) && precomputedEmbedding.length > 0
      ? { vector: precomputedEmbedding, model: 'custom' }
      : await getTurnQueryEmbedding(cleanQ);

  const hasVec = await isPgVectorAvailable();
  const hits: Array<{ source: string; session_id: string; role: string; content: string; created_at: string; score: number }> = [];
  const seen = new Set<string>();

  const pushHit = (item: { source: string; session_id: string; role: string; content: string; created_at: any; score: number }) => {
    const txt = String(item.content || '').replace(/\s+/g, ' ').trim();
    if (txt.length < 8) return;
    const key = txt.slice(0, 90).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({
      source: item.source,
      session_id: String(item.session_id || ''),
      role: String(item.role || 'user'),
      content: txt.slice(0, 320),
      created_at: item.created_at ? new Date(item.created_at).toLocaleString('pt-BR', { timeZone: 'America/Campo_Grande' }) : '',
      score: Number(item.score.toFixed(4))
    });
  };

  // 1. Busca Vetorial no Arquivo Frio (jarvis_chat_archive)
  if (hasVec && embRes.vector.length === 1536 && embRes.model !== 'fnv1a_fallback') {
    const vecLit = `[${embRes.vector.join(',')}]`;
    const [archVec, sumVec] = await Promise.all([
      pool
        .query(
          `SELECT session_id, role, content, original_created_at AS created_at, 1 - (embedding <=> $1::vector) AS sim
           FROM jarvis_chat_archive
           WHERE embedding IS NOT NULL AND role IN ('user', 'assistant')
           ORDER BY embedding <=> $1::vector
           LIMIT 6;`,
          [vecLit]
        )
        .catch(() => ({ rows: [] as any[] })),
      pool
        .query(
          `SELECT session_id, summary_text, updated_at, 1 - (embedding <=> $1::vector) AS sim
           FROM jarvis_session_summaries
           WHERE embedding IS NOT NULL AND session_id <> $2
           ORDER BY embedding <=> $1::vector
           LIMIT 3;`,
          [vecLit, currentSessionId]
        )
        .catch(() => ({ rows: [] as any[] }))
    ]);

    for (const r of archVec.rows) {
      if (Number(r.sim || 0) >= 0.44) {
        pushHit({ source: 'arquivo_frio', session_id: r.session_id, role: r.role, content: r.content, created_at: r.created_at, score: Number(r.sim) });
      }
    }
    for (const r of sumVec.rows) {
      if (Number(r.sim || 0) >= 0.42) {
        pushHit({ source: 'resumo_sessao', session_id: r.session_id, role: 'summary', content: r.summary_text, created_at: r.updated_at, score: Number(r.sim) });
      }
    }
  }

  // 2. Busca Léxica em Arquivo Frio + Mensagens Antigas/Outras Sessões de jarvis_chat_memory
  if (tokens.length > 0) {
    const tr = "translate(LOWER(COALESCE(content, '')), 'áàãâäéèêëíìîïóòõôöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')";
    const cond = tokens.map((_, i) => `(${tr} LIKE '%' || $${i + 1} || '%')`).join(' OR ');

    const [archLex, chatOldLex] = await Promise.all([
      pool
        .query(
          `SELECT session_id, role, content, original_created_at AS created_at
           FROM jarvis_chat_archive
           WHERE role IN ('user', 'assistant') AND COALESCE(content, '') NOT LIKE '[ALERTA%' AND (${cond})
           ORDER BY original_created_at DESC NULLS LAST LIMIT 6;`,
          tokens
        )
        .catch(() => ({ rows: [] as any[] })),
      pool
        .query(
          `WITH active_win AS (
             SELECT id FROM jarvis_chat_memory
             WHERE session_id = $${tokens.length + 1} AND role IN ('user', 'assistant') AND COALESCE(content, '') NOT LIKE '[ALERTA%'
             ORDER BY id DESC LIMIT 16
           )
           SELECT session_id, role, content, created_at
           FROM jarvis_chat_memory
           WHERE role IN ('user', 'assistant')
             AND COALESCE(content, '') NOT LIKE '[ALERTA%'
             AND id NOT IN (SELECT id FROM active_win)
             AND (${cond})
           ORDER BY id DESC LIMIT 8;`,
          [...tokens, currentSessionId]
        )
        .catch(() => ({ rows: [] as any[] }))
    ]);

    const scoreLex = (txt: string) => {
      const low = String(txt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const n = tokens.filter((t) => low.includes(t)).length;
      return n > 0 ? 0.40 + (n / tokens.length) * 0.35 : 0;
    };

    for (const r of archLex.rows) {
      const sc = scoreLex(r.content);
      if (sc >= 0.45) pushHit({ source: 'arquivo_frio', session_id: r.session_id, role: r.role, content: r.content, created_at: r.created_at, score: sc });
    }
    for (const r of chatOldLex.rows) {
      const sc = scoreLex(r.content);
      if (sc >= 0.45) pushHit({ source: 'historico_passado', session_id: r.session_id, role: r.role, content: r.content, created_at: r.created_at, score: sc });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
