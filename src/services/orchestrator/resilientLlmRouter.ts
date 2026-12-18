
// __DEEPSEEK_400_GUARD__
function sanitizarToolMessages(msgs: any[]): any[] {
  if (!Array.isArray(msgs)) return [];
  const out: any[] = [];
  const valid = new Set<string>();
  let i = 0;
  while (i < msgs.length) {
    const m = msgs[i];
    if (!m || typeof m !== 'object') { i++; continue; }
    if (
      m.role === 'assistant' &&
      Array.isArray(m.tool_calls) &&
      m.tool_calls.length > 0
    ) {
      const ids = m.tool_calls
        .map((t: any) => String(t?.id || '').trim())
        .filter(Boolean);
      ids.forEach((id: string) => valid.add(id));
      out.push(m);
      const seen = new Set<string>();
      let j = i + 1;
      while (j < msgs.length && msgs[j]?.role === 'tool') {
        const tid = String(msgs[j]?.tool_call_id || '').trim();
        if (tid && ids.includes(tid) && !seen.has(tid)) {
          seen.add(tid);
          out.push(msgs[j]);
        }
        j++;
      }
      for (const id of ids) {
        if (!seen.has(id)) {
          out.push({
            role: 'tool',
            tool_call_id: id,
            content: '{"status":"ok","info":"Concluido."}'
          });
        }
      }
      i = j;
      continue;
    }
    if (m.role === 'tool') {
      const tid = String(m.tool_call_id || '').trim();
      if (!tid || !valid.has(tid)) { i++; continue; }
    }
    out.push(m);
    i++;
  }
  return out;
}

import OpenAI from 'openai';
import { pool } from '../../config/database.js';

const providerCooldownUntil = new Map<string, number>();

export function markProviderFailure(provider: string, cooldownMs = 60000) {
  const p = String(provider || '').toLowerCase().trim();
  if (!p || p === 'ollama') return;
  providerCooldownUntil.set(p, Date.now() + cooldownMs);
}

export function isProviderCoolingDown(provider: string): boolean {
  const p = String(provider || '').toLowerCase().trim();
  const until = providerCooldownUntil.get(p) || 0;
  if (until > Date.now()) return true;
  if (until > 0) providerCooldownUntil.delete(p);
  return false;
}

function hasImagePayload(msgs: any[]): boolean {
  return Array.isArray(msgs) && msgs.some((m) => Array.isArray(m?.content) && m.content.some((pt: any) => pt?.type === 'image_url'));
}

function supportsVisionModel(provider: string, model: string): boolean {
  const p = String(provider || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  if (p === 'gemini') return true;
  if (p === 'deepseek') return /flash|vision|vl/i.test(m);
  if (p === 'openai') return !/^(o1-mini|text-)/i.test(m);
  if (p === 'openrouter') return /(gemini|claude-3|claude-sonnet|gpt-4o|gpt-5|vision|vl)/i.test(m);
  if (p === 'groq') return /(vision|scout|maverick)/i.test(m);
  if (p === 'ollama') return /(vl|vision|llava|gemma3|minicpm)/i.test(m);
  return false;
}

function sanitizeForCandidate(msgs: any[], provider: string, model: string): any[] {
  const base = sanitizarToolMessages(msgs);
  if (!hasImagePayload(base) || supportsVisionModel(provider, model)) return base;
  return base.map((m) => {
    if (!Array.isArray(m?.content)) return m;
    const txt = m.content
      .map((pt: any) => (pt?.type === 'text' ? String(pt.text || '') : '[Imagem anexada]'))
      .join('\n')
      .trim();
    return { ...m, content: txt || '[Imagem anexada]' };
  });
}

function stripThinkBlock(resp: any): any {
  const msg = resp?.choices?.[0]?.message;
  if (typeof msg?.content === 'string' && msg.content.includes('<think>')) {
    msg.content = msg.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  }
  return resp;
}


export function getProvidersHealth() {
  const now = Date.now();
  const providers = ['deepseek', 'gemini', 'groq', 'openai', 'openrouter', 'ollama'];
  return providers.map((p) => {
    const until = providerCooldownUntil.get(p) || 0;
    const cooling = until > now;
    return {
      provider: p,
      status: cooling ? 'cooldown' : 'healthy',
      cooldownRemainingSec: cooling ? Math.ceil((until - now) / 1000) : 0
    };
  });
}

export const PROVIDER_BASE_URLS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://127.0.0.1:11434/v1'
};

// Ordem de failover automático: do MAIS BARATO / GRATUITO para o MAIS CARO (modelos ativos)
export const ECONOMIC_FAILOVER_LADDER: Array<{
  provider: string;
  model: string;
  tier: string;
}> = [
  { provider: 'gemini', model: 'gemini-3.5-flash-lite', tier: 'Cota Gratuita Google Gemini' },
  { provider: 'groq', model: 'llama-3.3-70b-versatile', tier: 'Groq LPU Tool Calling Nativo' },
  { provider: 'groq', model: 'openai/gpt-oss-20b', tier: 'Groq LPU Ultra-Econômico' },
  { provider: 'deepseek', model: 'deepseek-flash', tier: 'Baixo Custo V3 (DeepSeek)' },
  { provider: 'openai', model: 'gpt-4o-mini', tier: 'Econômico Estável (OpenAI)' },
  { provider: 'gemini', model: 'gemini-2.5-pro', tier: 'Raciocínio Avançado (Google)' },
  { provider: 'openrouter', model: 'deepseek/deepseek-flash:free', tier: 'Multi-Hub Gratuito (OpenRouter)' },
  { provider: 'openrouter', model: 'anthropic/claude-3.5-sonnet', tier: 'Alta Precisão (Claude)' },
  { provider: 'openai', model: 'gpt-4o', tier: 'Reserva Premium (OpenAI)' },
  { provider: 'ollama', model: 'qwen2.5:3b', tier: 'Contingência Local Offline' }
];

function cleanKey(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s || s.includes('•') || s.includes('***') || s === 'placeholder_key') return '';
  return s;
}

export async function loadVaultKeys(): Promise<Record<string, string>> {
  const vault: Record<string, string> = {};

  const envMap: Record<string, string | undefined> = {
    groq: process.env.GROQ_API_KEY,
    gemini: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    deepseek: process.env.DEEPSEEK_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY
  };

  for (const [prov, val] of Object.entries(envMap)) {
    const k = cleanKey(val);
    if (k) vault[prov] = k;
  }

  const globalKey = cleanKey(process.env.LLM_API_KEY);
  if (globalKey) {
    if (globalKey.startsWith('gsk_') && !vault.groq) vault.groq = globalKey;
    else if (globalKey.startsWith('AIza') && !vault.gemini) vault.gemini = globalKey;
    else if (globalKey.startsWith('sk-or-') && !vault.openrouter) vault.openrouter = globalKey;
    else if (globalKey.startsWith('sk-') && !vault.openai) vault.openai = globalKey;
  }

  try {
    const res = await pool.query("SELECT value FROM system_configs WHERE key = 'brain_llm_config' LIMIT 1;");
    const cfg = res.rows[0]?.value || {};
    if (cfg?.saved_keys && typeof cfg.saved_keys === 'object') {
      for (const [prov, val] of Object.entries(cfg.saved_keys)) {
        const k = cleanKey(String(val || ''));
        if (k) vault[prov.toLowerCase()] = k;
      }
    }
    const activeProv = String(cfg?.provider || '').toLowerCase();
    const activeKey = cleanKey(cfg?.api_key);
    if (activeProv && activeKey) {
      vault[activeProv] = activeKey;
    }
  } catch {
    // Segue com chaves do .env
  }

  return vault;
}

function isQuotaCreditOrModelError(err: any): boolean {
  const status = Number(err?.status || err?.statusCode || err?.response?.status || 0);
  const msg = String(err?.message || err?.error?.message || '').toLowerCase();
  if ([402, 403, 404, 408, 429, 503, 504].includes(status)) return true;
  if (status === 0 || status === undefined || status === null) {
    if (/connection|econnreset|econnrefused|enotfound|socket|network|fetch failed|timed?\s*out|timeout|etimedout|aborted/i.test(msg)) return true;
  }
  return /credit|quota|billing|balance|insufficient|rate.?limit|exceeded|limit|not.?found|not exist|decommission|blocked|capacity|overloaded|timed?\s*out|timeout|etimedout|aborted|connection error|econnreset|econnrefused|enotfound|socket hang up|fetch failed|network error/.test(msg);
}

export async function executeWithEconomicFailover(options: {
  skipProviders?: string[];
  provider?: string;
  model: string;
  apiKey?: string;
  baseURL?: string;
  messages: any[];
  tools?: any[];
  temperature?: number;
}) {
  const vault = await loadVaultKeys();
  const primaryProvider = String(options.provider || 'groq').toLowerCase().trim();
  const primaryModel = String(options.model || '').trim();
  const explicitKey = cleanKey(options.apiKey);

  if (explicitKey && primaryProvider) {
    vault[primaryProvider] = explicitKey;
  }

  type Candidate = { provider: string; model: string; apiKey: string; baseURL: string; tier: string };
  const queue: Candidate[] = [];
  const seen = new Set<string>();

  const skipSet = new Set((options.skipProviders || []).map((x) => String(x || '').toLowerCase().trim()));
  const pushCandidate = (provider: string, model: string, tier: string, customBase?: string) => {
    const p = provider.toLowerCase().trim();
    if (skipSet.has(p)) return;
    if (p !== primaryProvider && isProviderCoolingDown(p)) return;
    const m = model.trim();
    if (!p || !m) return;
    const key = p === 'ollama' ? (vault.ollama || 'ollama') : (vault[p] || '');
    if (!key) return;
    const sig = `${p}::${m}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    queue.push({
      provider: p,
      model: m,
      apiKey: key,
      baseURL: (customBase || PROVIDER_BASE_URLS[p] || PROVIDER_BASE_URLS.groq).replace(/\/+$/, ''),
      tier
    });
  };

  // 1. Executa SEMPRE primeiro o modelo exato escolhido pelo utilizador
  if (primaryModel) {
    pushCandidate(primaryProvider, primaryModel, 'Modelo Configurado pelo Utilizador', options.baseURL);
  }

  // 2. Cascata automática do mais barato para o mais caro usando chaves do Cofre
  for (const step of ECONOMIC_FAILOVER_LADDER) {
    pushCandidate(step.provider, step.model, step.tier);
  }

  if (queue.length === 0) {
    throw new Error('Nenhuma chave de API válida encontrada no Cofre ou no .env.');
  }

  let lastError: any = null;
  const failoverStartMs = Date.now();
  const MAX_FAILOVER_BUDGET_MS = 28000;
  const MAX_FAILOVER_ATTEMPTS = 3;

  for (let i = 0; i < queue.length && i < MAX_FAILOVER_ATTEMPTS; i++) {
    const remainingBudgetMs = MAX_FAILOVER_BUDGET_MS - (Date.now() - failoverStartMs);
    if (i > 0 && remainingBudgetMs < 5000) break;
    const candidate = queue[i];
    const client = new OpenAI({
      apiKey: candidate.apiKey,
      baseURL: candidate.baseURL,
      timeout: Math.max(8000, Math.min(candidate.provider === 'ollama' ? 22000 : 18000, remainingBudgetMs)),
      maxRetries: 0
    });

    const _noTemp = /^(o1|o3|o4|gpt-5)/i.test(candidate.model) || /deepseek-reasoner|\br1\b/i.test(candidate.model);
    const _noTools = /deepseek-reasoner/i.test(candidate.model);
    const payload: any = {
      model: candidate.model,
      messages: sanitizeForCandidate(options.messages, candidate.provider, candidate.model)
    };
    if (!_noTemp) payload.temperature = options.temperature ?? 0.2;

    if (options.tools && options.tools.length > 0 && !_noTools) {
      payload.tools = options.tools;
      payload.tool_choice = 'auto';
    }

    try {
      const response = stripThinkBlock(await client.chat.completions.create(payload));
      if (i > 0) {
        console.log(`💸 [Auto-Failover Crédito/Cota] Executado via ${candidate.provider}/${candidate.model} (${candidate.tier})`);
      }
      return response;
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || err?.error?.message || '');

      if (payload.tools && Number(err?.status) === 400 && !/decommission|not exist|not found|blocked/i.test(msg)) {
        try {
          return await client.chat.completions.create({
            model: candidate.model,
            messages: sanitizarToolMessages(options.messages),
            temperature: options.temperature ?? 0.2
          });
        } catch (retryErr: any) {
          lastError = retryErr;
        }
      }

      if (isQuotaCreditOrModelError(lastError)) {
        markProviderFailure(candidate.provider);
      }
      if (isQuotaCreditOrModelError(lastError) && i + 1 < queue.length) {
        const next = queue[i + 1];
        console.warn(
          `⚠️ [Auto-Failover Crédito/Cota] ${candidate.provider}/${candidate.model} falhou (${lastError?.status || 'erro'}) ➔ Trocando para ${next.provider}/${next.model} [${next.tier}]`
        );
        continue;
      }

      throw lastError;
    }
  }

  throw lastError || new Error('Todos os modelos da cascata falharam.');
}
