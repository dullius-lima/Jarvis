import { pool } from '../../config/database.js';
import { isSelfWhatsAppNumber, deliverToJarvisChat } from '../proactiveChatService.js';
import * as integrationMod from '../integrationService.js';

let kvTableReady = false;

async function ensureKvStateTable() {
  if (kvTableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_kv_state (
      state_key VARCHAR(180) PRIMARY KEY,
      state_value JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
  `).catch(() => {});
  kvTableReady = true;
}

async function resolveConnectorSecret(providerKey: string, envFallback = ''): Promise<string> {
  if (envFallback) return envFallback;
  try {
    const res = await pool.query(
      `SELECT config FROM external_connectors WHERE LOWER(provider_key) = LOWER($1) LIMIT 1;`,
      [providerKey]
    );
    const cfg = res.rows[0]?.config || {};
    return String(cfg.api_key || cfg.auth_token || '').trim();
  } catch {
    return '';
  }
}

export async function buildCodeRuntimeEnv(serverBaseUrl?: string, isPreflight = false) {
  const cleanBase = (serverBaseUrl || process.env.SERVER_BASE_URL || 'http://127.0.0.1:3333').replace(/\/+$/, '');
  const tavilyKey = await resolveConnectorSecret('tavily', process.env.TAVILY_API_KEY || '');
  const preflightMem = new Map<string, any>();

  return {
    BASE_URL: cleanBase,
    NODE_ENV: process.env.NODE_ENV || 'development',
    TAVILY_API_KEY: tavilyKey,
    IS_PREFLIGHT: isPreflight,

    nowCampoGrande: () => {
      const now = new Date();
      const cg = new Date(now.toLocaleString('en-US', { timeZone: 'America/Campo_Grande' }));
      return {
        iso: now.toISOString(),
        br: now.toLocaleString('pt-BR', { timeZone: 'America/Campo_Grande' }),
        hour: cg.getHours(),
        minute: cg.getMinutes(),
        dayOfWeek: cg.getDay()
      };
    },

    notifyChat: async (text: string, title = 'Alerta JARVIS') => {
      const message = String(text || '').trim();
      if (!message) return { ok: false, error: 'Mensagem vazia.' };
      if (isPreflight) {
        return { ok: true, simulated: true, title, preview: message.slice(0, 120) };
      }
      const resChat = await deliverToJarvisChat(message, { title, source: 'code_agent' });
      return { ok: true, ...resChat };
    },

    sendWhatsApp: async (text: string, number?: string) => {
      const target = String(number || '5567991289607').replace(/\D/g, '');
      const message = String(text || '').trim();
      if (!message) return { ok: false, error: 'Mensagem vazia.' };
      if (isPreflight) {
        return { ok: true, simulated: true, number: target, preview: message.slice(0, 120) };
      }
      if (!number || isSelfWhatsAppNumber(target)) {
        const resChat = await deliverToJarvisChat(message, { title: 'Alerta JARVIS', source: 'code_agent' });
        return { ok: true, status: 200, redirectedToChat: true, ...resChat };
      }
      const evoUrl = (process.env.EVOLUTION_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
      const evoKey = process.env.EVOLUTION_API_KEY || 'jarvis-evolution-secret-2026';
      const res = await fetch(`${evoUrl}/message/sendText/jarvis-whats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: evoKey },
        body: JSON.stringify({ number: target, text: message }),
        signal: AbortSignal.timeout(10000)
      });
      return { ok: res.ok, status: res.status };
    },

    enqueue: async (jobType: string, jobPayload: Record<string, any> = {}, delaySeconds = 0) => {
      if (isPreflight) {
        return { ok: true, simulated: true, jobType, delaySeconds };
      }
      const res = await fetch(`${cleanBase}/api/v1/queue/enqueue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.INTERNAL_API_KEY || '' },
        body: JSON.stringify({ jobType, payload: jobPayload, delaySeconds }),
        signal: AbortSignal.timeout(8000)
      });
      return await res.json().catch(() => ({ ok: res.ok, status: res.status }));
    },

    state: {
      get: async (key: string, defaultValue: any = null) => {
        const k = String(key || '').trim();
        if (!k) return defaultValue;
        if (isPreflight && preflightMem.has(k)) return preflightMem.get(k);
        await ensureKvStateTable();
        const r = await pool.query('SELECT state_value FROM agent_kv_state WHERE state_key = $1;', [k]).catch(() => ({ rows: [] as any[] }));
        return r.rows.length > 0 ? r.rows[0].state_value : defaultValue;
      },
      set: async (key: string, value: any) => {
        const k = String(key || '').trim();
        if (!k) return false;
        if (isPreflight) {
          preflightMem.set(k, value ?? null);
          return true;
        }
        await ensureKvStateTable();
        await pool.query(
          `INSERT INTO agent_kv_state (state_key, state_value, updated_at)
           VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (state_key) DO UPDATE SET state_value = EXCLUDED.state_value, updated_at = NOW();`,
          [k, JSON.stringify(value ?? null)]
        );
        return true;
      },
      delete: async (key: string) => {
        const k = String(key || '').trim();
        if (!k) return false;
        if (isPreflight) {
          preflightMem.delete(k);
          return true;
        }
        await ensureKvStateTable();
        await pool.query('DELETE FROM agent_kv_state WHERE state_key = $1;', [k]).catch(() => {});
        return true;
      }
    },

    callConnector: async (providerKey: string, params: Record<string, any> = {}) => {
      if (isPreflight) {
        return { success: true, simulated: true, providerKey, params };
      }
      const execFn =
        (integrationMod as any).executeExternalConnector ||
        (integrationMod as any).default?.executeExternalConnector;
      if (typeof execFn === 'function') {
        return await execFn({
          providerKey,
          action: params.action || 'execute',
          payload: params
        });
      }
      return { success: false, error: 'Conector indisponível no runtime.' };
    }
  };
}

export async function executeDeterministicCode(
  codeSnippet: string,
  payload: any,
  extraEnv: Record<string, any> = {},
  isPreflight = false
): Promise<any> {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const sdkEnv = await buildCodeRuntimeEnv(extraEnv?.BASE_URL, isPreflight);
  const mergedEnv = { ...sdkEnv, ...extraEnv };
  const guardedFetch = async (urlInput: any, init?: any) => {
    const u = String(urlInput || '');
    if (/\/message\/send(?:Text|Media)/i.test(u) && init?.body) {
      try {
        const parsed = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
        const num = String(parsed?.number || parsed?.to || '');
        if (!num || isSelfWhatsAppNumber(num)) {
          const msgTxt = String(parsed?.text || parsed?.caption || 'Novo alerta do JARVIS.').trim();
          if (!isPreflight) {
            await deliverToJarvisChat(msgTxt, { title: 'Alerta JARVIS', source: 'code_agent_intercept' });
          }
          return new Response(JSON.stringify({ ok: true, redirectedToChat: true }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          });
        }
      } catch {}
    }
    return globalThis.fetch(urlInput, init);
  };
  const runner = new AsyncFunction('payload', 'env', 'fetch', codeSnippet);
  return await runner(payload, mergedEnv, guardedFetch);
}
