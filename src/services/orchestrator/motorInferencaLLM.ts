import { executeWithEconomicFailover, isProviderCoolingDown, markProviderFailure, loadVaultKeys } from "./resilientLlmRouter.js";
import { runCpuBoundTask } from '../cpuArbitrator.js';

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

// [WEBMCP_TOOLCALL_PARSER_START]
function _converterXmlToolCallsParaNativo(completion: any, permitirTools: boolean) {
  const msg = completion?.choices?.[0]?.message;
  const rawContent = typeof msg?.content === 'string' ? msg.content : '';
  if (!rawContent || !rawContent.includes('<tool_call>')) return completion;

  const rx = /<tool_call>([\s\S]*?)<\/tool_call>/gi;
  const parsedCalls: any[] = [];
  let m: RegExpExecArray | null;

  while ((m = rx.exec(rawContent)) !== null) {
    const inner = String(m[1] || '').trim();
    let fnName = '';
    let fnArgsObj: Record<string, any> = {};

    if (inner.startsWith('{')) {
      try {
        const obj = JSON.parse(inner);
        fnName = String(obj.name || obj.tool || obj.tool_name || obj.function || '').trim();
        const rawA = obj.arguments ?? obj.args ?? obj.params ?? obj.parameters ?? {};
        fnArgsObj = typeof rawA === 'string' ? JSON.parse(rawA) : (rawA || {});
      } catch {}
    } else {
      const braceIdx = inner.indexOf('{');
      if (braceIdx !== -1) {
        fnName = inner.slice(0, braceIdx).trim().replace(/\(.*$/, '').trim();
        const jsonPart = inner.slice(braceIdx).replace(/\)\s*$/, '').trim();
        try {
          fnArgsObj = JSON.parse(jsonPart);
        } catch {}
      } else {
        fnName = inner.replace(/\(\s*\)\s*$/, '').trim();
      }
    }

    if (fnName) {
      parsedCalls.push({
        id: `call_wmcp_${Date.now()}_${parsedCalls.length}`,
        type: 'function',
        function: {
          name: fnName,
          arguments: JSON.stringify(fnArgsObj)
        }
      });
    }
  }

  if (permitirTools && parsedCalls.length > 0) {
    msg.tool_calls = [...(Array.isArray(msg.tool_calls) ? msg.tool_calls : []), ...parsedCalls];
  }
  msg.content = rawContent.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim();
  return completion;
}
// [WEBMCP_TOOLCALL_PARSER_END]
// src/services/orchestrator/motorInferencaLLM.ts
import OpenAI from 'openai';
import { resolveProviderCredentials } from './brainConfigAndUtils.js';

function _stripThinkTags(completion: any) {
  const msg = completion?.choices?.[0]?.message;
  if (typeof msg?.content === 'string' && msg.content.includes('<think>')) {
    msg.content = msg.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  }
  return completion;
}

export function normalizarTexto(str: string): string {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, ' ')
    .trim();
}

/**
 * Higieniza chaves de API removendo máscaras e garantindo que 'ollama' não vaze para APIs em nuvem
 */
export function limparMascaraChave(rawKey?: any, provider?: string): string {
  if (!rawKey) return '';
  let k = String(rawKey)
    .trim()
    .replace(/^Bearer\s+/i, '')
    .replace(/^["']+|["']+$/g, '')
    .replace(/[•*]/g, '')
    .trim();

  const prov = (provider || '').toLowerCase().trim();
  if (
    !k ||
    k === 'undefined' ||
    k === 'null' ||
    k.length < 5 ||
    (k.toLowerCase() === 'ollama' && prov !== 'ollama')
  ) {
    return '';
  }

  if (/^gsk_/i.test(k)) k = 'gsk_' + k.slice(4);
  else if (/^aiza/i.test(k)) k = 'AIza' + k.slice(4);
  else if (/^sk-or-/i.test(k)) k = 'sk-or-' + k.slice(6);

  return k;
}

export function obterChaveContingenciaEnv(provider: string): string {
  const p = (provider || 'groq').toLowerCase().trim();
  const generic = limparMascaraChave(process.env.LLM_API_KEY, p);
  const belongsToOther =
    (p !== 'groq' && generic.startsWith('gsk_')) ||
    (p !== 'gemini' && generic.startsWith('AIza')) ||
    (p !== 'openrouter' && generic.startsWith('sk-or-'));
  const safeGeneric = belongsToOther ? '' : generic;

  if (p === 'groq') return limparMascaraChave(process.env.GROQ_API_KEY, p) || safeGeneric;
  if (p === 'gemini') return limparMascaraChave(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY, p) || safeGeneric;
  if (p === 'openrouter') return limparMascaraChave(process.env.OPENROUTER_API_KEY, p) || safeGeneric;
  if (p === 'deepseek') return limparMascaraChave(process.env.DEEPSEEK_API_KEY, p) || safeGeneric;
  if (p === 'openai') return limparMascaraChave(process.env.OPENAI_API_KEY, p) || safeGeneric;
  return '';
}

export async function chamarLLMCompativelOpenAI(options: {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl: string;
  messages: any[];
  tools?: any[];
  temperature?: number;
}): Promise<any> {
  const creds = resolveProviderCredentials(
    options.provider,
    options.apiKey,
    options.baseUrl,
    options.model
  );

  let provider = creds.provider.toLowerCase().trim();
  let apiKey =
    limparMascaraChave(creds.apiKey, provider) ||
    limparMascaraChave(options.apiKey, provider) ||
    obterChaveContingenciaEnv(provider);

  if (!apiKey && provider !== 'ollama') {
    throw new Error(
      `Chave de API ausente para o provedor ${provider.toUpperCase()}. Cole sua chave no painel de configurações ou declare no arquivo .env.`
    );
  }

  if (Array.isArray(options.tools) && options.tools.length > 0) {
    const _v = new Set<string>();
    options.tools = options.tools.filter((t: any) => {
      const n = t?.function?.name;
      if (!n || _v.has(n)) return false;
      _v.add(n);
      return true;
    });
  }
  const temTools = Array.isArray(options.tools) && options.tools.length > 0;

  // 0. AUTO-ROTEADOR DE VISÃO: se o modelo principal for somente-texto (ex: deepseek-chat),
  // desvia automaticamente turnos com imagem para a melhor chave multimodal do Cofre.
  const temImagemNoTurno = Array.isArray(options.messages) && options.messages.some(
    (m: any) => Array.isArray(m?.content) && m.content.some((pt: any) => pt?.type === 'image_url')
  );
  const modeloSuportaVisao =
    provider === 'gemini' ||
    (provider === 'openai' && !/^(o1-mini|text-)/i.test(String(creds.model || ''))) ||
    (provider === 'openrouter' && /(gemini|claude|gpt-4o|gpt-5|vision|vl)/i.test(String(creds.model || ''))) ||
    (provider === 'ollama' && /(vl|vision|llava|gemma3|minicpm)/i.test(String(creds.model || '')));

  if (temImagemNoTurno && !modeloSuportaVisao) {
    try {
      const vaultVis = await loadVaultKeys();
      if (vaultVis.gemini) {
        console.log('👁️ [Auto-Roteador Visão] Desviando turno com imagem para Gemini (gemini-2.5-flash).');
        provider = 'gemini';
        apiKey = vaultVis.gemini;
        creds.model = 'gemini-2.5-flash';
      } else if (vaultVis.openai) {
        console.log('👁️ [Auto-Roteador Visão] Desviando turno com imagem para OpenAI (gpt-4o-mini).');
        provider = 'openai';
        apiKey = vaultVis.openai;
        creds.baseURL = 'https://api.openai.com/v1';
        creds.model = 'gpt-4o-mini';
      }
    } catch {}
  }

  // 1. SUPORTE GOOGLE GEMINI NATIVO
  if (provider === 'gemini') {
    if (isProviderCoolingDown('gemini')) {
      console.warn('⚡ [Circuit Breaker] GEMINI em cooldown — desviando para Failover Econômico.');
      try {
        const fbGem = await executeWithEconomicFailover({
          provider: 'gemini',
          model: creds.model || options.model || 'gemini-2.5-flash',
          apiKey,
          messages: options.messages,
          tools: options.tools,
          temperature: options.temperature,
          skipProviders: ['gemini']
        });
        return _stripThinkTags(_converterXmlToolCallsParaNativo(fbGem, Boolean(temTools)));
      } catch {}
    }
    const rawGemModel = (creds.model || options.model || 'gemini-2.5-flash').trim();
    const modeloPrimario = !rawGemModel.startsWith('gemini') ? 'gemini-2.5-flash' : rawGemModel;

    const sysTexts: string[] = [];
    const contentsGemini: any[] = [];
    const toolIdToName = new Map<string, string>();
    for (const msg of sanitizarToolMessages(options.messages)) {
      if (msg.role === 'system') {
        sysTexts.push(typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content));
        continue;
      }
      if (msg.role === 'assistant') {
        const parts: any[] = [];
        if (typeof msg.content === 'string' && msg.content.trim()) parts.push({ text: msg.content });
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            const fnNm = String(tc?.function?.name || '').trim();
            if (!fnNm) continue;
            if (tc.id) toolIdToName.set(String(tc.id), fnNm);
            let fnArgs: any = {};
            try { fnArgs = JSON.parse(tc?.function?.arguments || '{}'); } catch {}
            parts.push({ functionCall: { name: fnNm, args: fnArgs } });
          }
        }
        if (parts.length > 0) contentsGemini.push({ role: 'model', parts });
        continue;
      }
      if (msg.role === 'tool') {
        const fnNm = String(msg.name || toolIdToName.get(String(msg.tool_call_id || '')) || 'tool_result');
        let respObj: any = {};
        try {
          const parsed = typeof msg.content === 'string' ? JSON.parse(msg.content) : msg.content;
          respObj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { result: parsed };
        } catch {
          respObj = { result: String(msg.content || '') };
        }
        contentsGemini.push({ role: 'user', parts: [{ functionResponse: { name: fnNm, response: respObj } }] });
        continue;
      }
      const parts: any[] = [];
      if (Array.isArray(msg.content)) {
        for (const pt of msg.content) {
          if (pt.type === 'text') parts.push({ text: pt.text });
          else if (pt.type === 'image_url' && pt.image_url?.url) {
            const base64Limpo = pt.image_url.url.replace(/^data:image\/\w+;base64,/, '');
            parts.push({ inline_data: { mime_type: 'image/jpeg', data: base64Limpo } });
          }
        }
      } else if (msg.content) {
        parts.push({ text: String(msg.content) });
      }
      if (parts.length > 0) contentsGemini.push({ role: 'user', parts });
    }

    const geminiToolsPayload = temTools
      ? [
          {
            functionDeclarations: options.tools!
              .filter((t: any) => t?.function?.name)
              .map((t: any) => ({
                name: t.function.name,
                description: t.function.description || 'Ferramenta ' + t.function.name,
                parameters: (() => {
                  const pr = JSON.parse(JSON.stringify(t.function.parameters || { type: 'object', properties: {} }));
                  delete pr.additionalProperties;
                  delete pr.$schema;
                  if (!pr.properties || Object.keys(pr.properties).length === 0) {
                    pr.properties = { confirmar: { type: 'boolean' } };
                  }
                  return pr;
                })()
              }))
          }
        ]
      : undefined;

    const urlGemini = 'https://generativelanguage.googleapis.com/v1beta/models/' + modeloPrimario + ':generateContent?key=' + apiKey;
    const payloadGemini: any = {
      contents: contentsGemini.length > 0 ? contentsGemini : [{ role: 'user', parts: [{ text: 'Olá' }] }],
      generationConfig: { temperature: options.temperature ?? 0.2 }
    };
    if (sysTexts.length > 0) {
      payloadGemini.systemInstruction = { parts: [{ text: sysTexts.join('\n\n') }] };
    }

    if (geminiToolsPayload) payloadGemini.tools = geminiToolsPayload;

    let gemErrMsg = '';
    try {
      const resp = await fetch(urlGemini, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadGemini),
        signal: AbortSignal.timeout(90000)
      });

      if (resp.ok) {
        const data: any = await resp.json();
        const candidateParts = data?.candidates?.[0]?.content?.parts || [];
        const fnCallParts = candidateParts.filter((pt: any) => pt.functionCall);

        if (fnCallParts.length > 0) {
          return {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: fnCallParts.map((pt: any, idx: number) => ({
                    id: 'call_' + Date.now() + '_' + idx,
                    type: 'function',
                    function: {
                      name: pt.functionCall.name,
                      arguments: JSON.stringify(pt.functionCall.args || {})
                    }
                  }))
                }
              }
            ]
          };
        }

        const contentText = candidateParts.map((pt: any) => pt.text || '').join('\n').trim();
        return _stripThinkTags({ choices: [{ message: { content: contentText, role: 'assistant' } }] });
      }

      const erroTxt = await resp.text();
      gemErrMsg = `HTTP ${resp.status}: ${erroTxt.slice(0, 180)}`;
      if ([402, 403, 408, 429, 500, 502, 503, 504].includes(resp.status)) {
        markProviderFailure('gemini');
      }
    } catch (gErr: any) {
      gemErrMsg = String(gErr?.message || gErr).slice(0, 180);
      markProviderFailure('gemini');
    }

    console.warn(`💸 [Auto-Failover Gemini] ${modeloPrimario} falhou (${gemErrMsg}) ➔ acionando cascata...`);
    try {
      const fbGem = await executeWithEconomicFailover({
        provider: 'gemini',
        model: modeloPrimario,
        apiKey,
        messages: options.messages,
        tools: options.tools,
        temperature: options.temperature,
        skipProviders: ['gemini']
      });
      return _stripThinkTags(_converterXmlToolCallsParaNativo(fbGem, Boolean(temTools)));
    } catch {
      throw new Error('Gemini (' + modeloPrimario + ') indisponível: ' + gemErrMsg);
    }
  }

  // 2. SUPORTE GROQ, OPENROUTER, DEEPSEEK, OPENAI E OLLAMA
  if (provider !== 'ollama' && isProviderCoolingDown(provider)) {
    console.warn(`⚡ [Circuit Breaker] ${provider.toUpperCase()} em cooldown — desviando para Failover Econômico.`);
    try {
      const fbCool = await executeWithEconomicFailover({
        provider,
        model: creds.model || options.model || '',
        apiKey,
        messages: options.messages,
        tools: options.tools,
        temperature: options.temperature,
        skipProviders: [provider]
      });
      return _stripThinkTags(_converterXmlToolCallsParaNativo(fbCool, Boolean(temTools)));
    } catch {}
  }
  const resolvedBaseURL =
    provider === 'deepseek' && !creds.baseURL.includes('deepseek.com')
      ? 'https://api.deepseek.com/v1'
      : creds.baseURL || 'https://api.groq.com/openai/v1';

  const defaultHeaders: Record<string, string> =
    provider === 'openrouter'
      ? { 'HTTP-Referer': 'https://jarvis.local', 'X-Title': 'JARVIS Neural Core' }
      : {};

  const client = new OpenAI({
    apiKey: apiKey || 'ollama',
    baseURL: resolvedBaseURL,
    defaultHeaders,
    timeout: provider === 'ollama' ? 35000 : 45000
  });

  let modeloAlvo = creds.model;
  if (provider === 'groq' && !modeloAlvo) {
    modeloAlvo = 'openai/gpt-oss-20b';
  } else if (provider === 'deepseek' && (!modeloAlvo || !modeloAlvo.startsWith('deepseek'))) {
    modeloAlvo = 'deepseek-chat';
  }

  const modelosCandidatos = [modeloAlvo];

  let ultimoErro: any = null;
  for (const modelo of modelosCandidatos) {
    if (!modelo) continue;
    try {
      const payload: any = { model: modelo, messages: options.messages };
      const semTemperatura = /^(o1|o3|o4|gpt-5)/i.test(modelo) || /deepseek-reasoner|\br1\b/i.test(modelo);
      const semTools = modelo === 'deepseek-reasoner';

      if (!semTemperatura) payload.temperature = options.temperature ?? 0.2;
      if (options.tools && options.tools.length > 0 && !semTools) {
        payload.tools = options.tools;
        payload.tool_choice = 'auto';
      }

      const execCreate = () => client.chat.completions.create({ ...payload, messages: sanitizarToolMessages(payload.messages) });
      const rawResp = provider === 'ollama' ? await runCpuBoundTask('ollama', execCreate) : await execCreate();
      const respLLM = _stripThinkTags(_converterXmlToolCallsParaNativo(
        rawResp,
        Boolean(temTools || payload?.tools?.length)
      ));
      console.log('🧠 [LLM Real] Provedor: ' + provider.toUpperCase() + ' | Solicitado: ' + modelo + ' | Respondido: ' + (respLLM?.model || modelo));
      return respLLM;
    } catch (err: any) {
      ultimoErro = err;
      const errStatus = Number(err?.status || err?.statusCode || 0);
      const errMsg = String(err?.message || err?.error?.message || err || '');
      console.warn('[LLM Falhou]', provider, modelo, errStatus || '', errMsg.slice(0, 220));

      const ehErroInfraOuCota =
        [402, 403, 404, 408, 429, 500, 502, 503, 504].includes(errStatus) ||
        /credit|quota|balance|rate.?limit|overloaded|timeout|timed.?out|connection|fetch failed|decommission|not.?found/i.test(errMsg);

      if (ehErroInfraOuCota && provider !== 'ollama') {
        markProviderFailure(provider);
        try {
          console.warn(`💸 [Auto-Failover ${provider.toUpperCase()}] Acionando cascata econômica preservando tools...`);
          const fbEco = await executeWithEconomicFailover({
            provider,
            model: modelo,
            apiKey,
            messages: options.messages,
            tools: options.tools,
            temperature: options.temperature,
            skipProviders: [provider]
          });
          return _stripThinkTags(_converterXmlToolCallsParaNativo(fbEco, Boolean(temTools)));
        } catch (fbErr: any) {
          ultimoErro = fbErr;
        }
      } else if (options.tools && options.tools.length > 0 && errStatus === 400) {
        try {
          return await client.chat.completions.create({ model: modelo, messages: sanitizarToolMessages(options.messages) });
        } catch (innerErr: any) {
          ultimoErro = innerErr;
        }
      }
    }
  }

  if (process.env.ALLOW_SILENT_GROQ_FALLBACK === 'true' && provider !== 'groq') {
    const groqBackupKey = obterChaveContingenciaEnv('groq');
    if (groqBackupKey) {
      try {
        const groqClient = new OpenAI({ apiKey: groqBackupKey, baseURL: 'https://api.groq.com/openai/v1', timeout: 30000 });
        const backupPayload: any = { model: 'openai/gpt-oss-20b', messages: options.messages, temperature: options.temperature ?? 0.2 };
        if (options.tools && options.tools.length > 0) {
          backupPayload.tools = options.tools;
          backupPayload.tool_choice = 'auto';
        }
        return await groqClient.chat.completions.create(({ ...backupPayload, messages: sanitizarToolMessages(backupPayload.messages) }));
      } catch {}
    }
  }
  throw ultimoErro || new Error(`Falha na comunicação com o provedor ${provider.toUpperCase()}`);
}

export const callOpenAICompatibleLLM = chamarLLMCompativelOpenAI;
