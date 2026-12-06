import { executeDeterministicCode } from './codeRuntimeSdk.js';

export function sanitizarCodigoDeterministico(rawCode: string): string {
  if (!rawCode || typeof rawCode !== 'string') return '';
  let clean = rawCode.trim();

  // Remove cercas markdown ```js ... ```
  clean = clean.replace(/^```(?:js|javascript|ts|typescript)?\s*/i, '').replace(/\s*```$/i, '').trim();

  // Remove wrapper externo "async function(payload, env) { ... }" ou arrow function "(payload, env) => { ... }"
  const fnWrap = clean.match(/^\s*(?:async\s+)?function\s*[a-zA-Z0-9_]*\s*\([^)]*\)\s*\{\s*([\s\S]*)\}\s*$/i);
  if (fnWrap) {
    clean = fnWrap[1].trim();
  } else {
    const arrowWrap = clean.match(/^\s*(?:async\s+)?\([^)]*\)\s*=>\s*\{\s*([\s\S]*)\}\s*$/i);
    if (arrowWrap) clean = arrowWrap[1].trim();
  }

  clean = clean.replace(/^Const\s+/gm, 'const ');
  return clean;
}

export async function validarETestarSubagenteAntesDeSalvar(agentData: {
  name: string;
  slug: string;
  agent_type?: string;
  code_snippet?: string;
  system_prompt?: string;
  endpoint_url?: string;
  tools?: any[];
}): Promise<{ aprovado: boolean; codeSanitizado?: string; sampleOutput?: any; erro?: string; latenciaMs: number }> {
  const t0 = Date.now();
  const tipo = String(agentData.agent_type || 'llm').toLowerCase();

  if (tipo === 'code') {
    const code = sanitizarCodigoDeterministico(agentData.code_snippet || '');
    if (!code) {
      return { aprovado: false, erro: 'code_snippet vazio para agente do tipo code.', latenciaMs: Date.now() - t0 };
    }
    if (/\brequire\s*\(|\bimport\s+[\w{*]|child_process|process\.exit/.test(code)) {
      return {
        aprovado: false,
        erro: 'Uso de require/import/child_process/process.exit detectado. Escreva apenas o corpo JS usando fetch() nativo e o SDK env (env.state, env.sendWhatsApp, env.notifyChat, env.callConnector, env.nowCampoGrande).',
        latenciaMs: Date.now() - t0
      };
    }

    try {
      const execPromise = executeDeterministicCode(
        code,
        { __sandbox_preflight: true, test: true, query: 'teste_validacao', prompt: 'teste_validacao' },
        { BASE_URL: 'http://127.0.0.1:3333' },
        true
      );
      const timeoutPromise = new Promise((_, rej) =>
        setTimeout(() => rej(new Error('Timeout (>6000ms) no pré-teste Sandbox')), 6000)
      );
      const out = await Promise.race([execPromise, timeoutPromise]);

      if (out === undefined || out === null) {
        return {
          aprovado: false,
          erro: 'O script executou mas retornou undefined/null (faltou return { ... } ou texto).',
          latenciaMs: Date.now() - t0
        };
      }

      return { aprovado: true, codeSanitizado: code, sampleOutput: out, latenciaMs: Date.now() - t0 };
    } catch (err: any) {
      return {
        aprovado: false,
        erro: `Falha no pré-teste Sandbox: ${err?.message || String(err)}`,
        latenciaMs: Date.now() - t0
      };
    }
  }

  if (tipo === 'api' || tipo === 'mcp') {
    if (!agentData.endpoint_url || !String(agentData.endpoint_url).trim()) {
      return {
        aprovado: false,
        erro: `Agente do tipo ${tipo.toUpperCase()} exige endpoint_url válido.`,
        latenciaMs: Date.now() - t0
      };
    }
  }

  return { aprovado: true, latenciaMs: Date.now() - t0 };
}
