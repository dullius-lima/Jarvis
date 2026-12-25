import { stripJsonNoise } from './tokenCompressor.js';
// src/services/orchestrator/toolHooksMiddleware.ts
// Middleware deterministico PreToolUse / PostToolUse (0 tokens de LLM)

export interface PreToolHookInput {
  toolName: string;
  args: Record<string, any>;
  userPrompt: string;
}

export interface PreToolHookResult {
  blocked: boolean;
  ruleId?: string;
  reason?: string;
  args: Record<string, any>;
}

export interface PostToolHookInput {
  toolName: string;
  args: Record<string, any>;
  result: any;
}

const MAX_POST_TOOL_CHARS = Math.max(
  2000,
  Number(process.env.JARVIS_TOOL_MAX_CHARS || 3600)
);

const CONFIRMATION_RE =
  /\b(confirmo\s+risco|autorizo\s+risco|pode\s+apagar\s+tudo|forcar\s+execucao|forçar\s+execução)\b/i;

const DANGEROUS_SHELL_RE =
  /(rm\s+-[a-z]*r[a-z]*f\s+(\/|~|\*|\.\.?(\s|$)|\/home|\/etc|\/var)|mkfs\.|dd\s+if=|:\(\)\s*\{|chmod\s+-R\s+777\s+\/|\b(shutdown|poweroff|reboot|init\s+0)\b|(curl|wget)[^|\n]+\|\s*(ba)?sh)/i;

const SENSITIVE_PATH_RE =
  /(^|[\/\\])(\.env(\.[a-z0-9_-]+)?|id_rsa(\.pub)?|id_ed25519(\.pub)?|authorized_keys|shadow|credentials\.json|service[-_]?account.*\.json)$/i;

const SENSITIVE_SHELL_READ_RE =
  /\b(cat|head|tail|less|more|grep|sed|awk|base64)\b[^\n]*(\.env\b|id_rsa|id_ed25519|\/etc\/shadow)/i;

function safeStringify(val: any): string {
  try {
    return typeof val === 'string' ? val : JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function runPreToolUseHooks(input: PreToolHookInput): PreToolHookResult {
  const tool = String(input.toolName || '').toLowerCase();
  const args = input.args && typeof input.args === 'object' ? input.args : {};
  const prompt = String(input.userPrompt || '');
  const confirmed = CONFIRMATION_RE.test(prompt);

  // 1. Guarda de comandos destrutivos e leitura de segredos via SSH/Shell
  const shellCmd = String(args.command || args.cmd || '');
  const isShellTool = /ssh|shell|terminal|bash/.test(tool) || Boolean(shellCmd);
  if (isShellTool && shellCmd) {
    if (!confirmed && DANGEROUS_SHELL_RE.test(shellCmd)) {
      console.warn(`🛡️ [PreToolHook] Comando destrutivo bloqueado em ${tool}: ${shellCmd.slice(0, 120)}`);
      return {
        blocked: true,
        ruleId: 'PRE_BLOCK_DESTRUCTIVE_SHELL',
        reason: 'Comando shell destrutivo bloqueado por politica de seguranca da VM. Peca confirmacao explicita ("confirmo risco") antes de executar.',
        args
      };
    }
    if (SENSITIVE_SHELL_READ_RE.test(shellCmd)) {
      console.warn(`🛡️ [PreToolHook] Leitura de arquivo sensivel bloqueada em ${tool}`);
      return {
        blocked: true,
        ruleId: 'PRE_BLOCK_SECRET_READ',
        reason: 'Leitura direta de .env ou chaves privadas bloqueada por politica de seguranca.',
        args
      };
    }
  }

  // 2. Guarda de SQL destrutivo (PostgreSQL / MCP)
  const sqlText = String(args.sql || args.arguments?.sql || '');
  if (sqlText) {
    const isDropOrTruncate = /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i.test(sqlText);
    const isDeleteNoWhere = /\bdelete\s+from\b/i.test(sqlText) && !/\bwhere\b/i.test(sqlText);
    if (!confirmed && (isDropOrTruncate || isDeleteNoWhere)) {
      console.warn(`🛡️ [PreToolHook] SQL destrutivo bloqueado em ${tool}`);
      return {
        blocked: true,
        ruleId: 'PRE_BLOCK_DESTRUCTIVE_SQL',
        reason: 'SQL destrutivo (DROP/TRUNCATE ou DELETE sem WHERE) bloqueado. Solicite confirmacao explicita antes de continuar.',
        args
      };
    }
  }

  // 3. Guarda de leitura/escrita de arquivos (mcp_files / remoteFilePath)
  const targetPath = String(
    args.path || args.filePath || args.remoteFilePath || args.arguments?.path || ''
  ).trim();

  if (targetPath) {
    if (SENSITIVE_PATH_RE.test(targetPath)) {
      console.warn(`🛡️ [PreToolHook] Acesso a caminho sensivel bloqueado: ${targetPath}`);
      return {
        blocked: true,
        ruleId: 'PRE_BLOCK_SENSITIVE_FILE',
        reason: `Acesso ao arquivo sensivel "${targetPath}" bloqueado por seguranca.`,
        args
      };
    }

    // Impede gravacao acidental de arquivos .md soltos na raiz do projeto
    const hasWriteIntent =
      Boolean(args.content || args.arguments?.content) ||
      /write|create|append/i.test(String(args.tool_name || args.action || ''));
    const isRootLooseMd =
      /\.md$/i.test(targetPath) &&
      !/(^|\/)(tmp|docs|notes|obsidian)\//i.test(targetPath) &&
      /meu-n8n-backend\/[^/]+\.md$/i.test(targetPath);
    const userAskedMd = /\.md\b|markdown|salvar\s+(em\s+)?arquivo|criar\s+arquivo/i.test(prompt);

    if (hasWriteIntent && isRootLooseMd && !userAskedMd) {
      console.warn(`🛡️ [PreToolHook] Criacao de .md solto bloqueada: ${targetPath}`);
      return {
        blocked: true,
        ruleId: 'PRE_BLOCK_LOOSE_MARKDOWN',
        reason: 'Gravacao de arquivo .md solto na raiz do projeto bloqueada. Responda diretamente no chat ou use /tmp/ se necessario.',
        args
      };
    }
  }

  return { blocked: false, args };
}

function redactString(text: string): { value: string; redacted: boolean } {
  let redacted = false;
  const mark = (out: string) => {
    redacted = true;
    return out;
  };

  let s = text
    .replace(/\b(gsk_|AIza|gh[pousr]_|xox[baprs]-)[A-Za-z0-9._-]{12,}\b/g, (_m, p1) =>
      mark(`${p1}***REDACTED***`)
    )
    .replace(/\b(sk-(?:proj-|live-|test-)?)[A-Za-z0-9_-]{16,}\b/g, (_m, p1) =>
      mark(`${p1}***REDACTED***`)
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{20,}/g, (_m, p1) => mark(`${p1}***REDACTED***`))
    .replace(
      /((?:api[_-]?key|apikey|access[_-]?token|client_secret|password|passwd)\s*[:=]\s*["']?)([^\s"',&;{}]{12,})/gi,
      (m, p1, val) => (String(val).includes('REDACTED') ? m : mark(`${p1}***REDACTED***`))
    );

  return { value: s, redacted };
}

function redactDeep(val: any, depth = 0): { value: any; redacted: boolean } {
  if (depth > 8 || val === null || val === undefined) return { value: val, redacted: false };
  if (typeof val === 'string') return redactString(val);
  if (Array.isArray(val)) {
    let anyRedacted = false;
    const mapped = val.map((item) => {
      const r = redactDeep(item, depth + 1);
      if (r.redacted) anyRedacted = true;
      return r.value;
    });
    return { value: mapped, redacted: anyRedacted };
  }
  if (typeof val === 'object') {
    let anyRedacted = false;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      const r = redactDeep(v, depth + 1);
      if (r.redacted) anyRedacted = true;
      out[k] = r.value;
    }
    return { value: out, redacted: anyRedacted };
  }
  return { value: val, redacted: false };
}

function detectSilentFailure(result: any): string | null {
  if (result === null || result === undefined) return 'Retorno nulo/vazio da ferramenta';
  if (typeof result === 'string') {
    const trimmed = result.trim();
    if (
      /\b(ECONNREFUSED|ETIMEDOUT|ENOTFOUND|401 Unauthorized|403 Forbidden|500 Internal Server Error|502 Bad Gateway|503 Service Unavailable)\b/i.test(
        trimmed
      )
    ) {
      return 'Erro de rede ou HTTP detectado na resposta textual';
    }
    return null;
  }
  if (typeof result === 'object') {
    if (result.blocked_by_hook) return null;
    if (result.success === false || result.ok === false) {
      return String(result.error || result.message || 'Indicador success/ok=false');
    }
    if (typeof result.status === 'string' && /^(error|failed|failure)$/i.test(result.status)) {
      return String(result.error || result.message || `status=${result.status}`);
    }
    const httpStatus = Number(result.statusCode || (typeof result.status === 'number' ? result.status : 0));
    if (httpStatus >= 400) {
      return `HTTP ${httpStatus}: ${String(result.error || result.message || 'falha na requisicao')}`;
    }
    if (result.error && typeof result.error === 'string' && result.error.trim().length > 0) {
      return result.error.slice(0, 180);
    }
    if (Array.isArray(result.errors) && result.errors.length > 0) {
      return safeStringify(result.errors[0]).slice(0, 180);
    }
  }
  return null;
}

function prunePayload(val: any, maxChars: number): { value: any; truncated: boolean; originalChars: number } {
  const serialized = safeStringify(val);
  const originalChars = serialized.length;
  if (originalChars <= maxChars) {
    return { value: val, truncated: false, originalChars };
  }

  if (typeof val === 'string') {
    const head = val.slice(0, Math.floor(maxChars * 0.8));
    const tail = val.slice(-Math.floor(maxChars * 0.1));
    const omitted = originalChars - head.length - tail.length;
    return {
      value: `${head}\n\n[...TRUNCADO PELO POST-HOOK: ${omitted} chars omitidos — NAO rechame esta ferramenta; responda com os dados acima...]\n\n${tail}`,
      truncated: true,
      originalChars
    };
  }

  if (Array.isArray(val)) {
    const kept: any[] = [];
    let used = 0;
    const budget = Math.floor(maxChars * 0.85);
    for (const item of val) {
      const s = safeStringify(item);
      if (used + s.length > budget && kept.length > 0) break;
      kept.push(s.length > 1500 ? prunePayload(item, 1500).value : item);
      used += Math.min(s.length, 1500);
    }
    kept.push({
      _hook_truncated: true,
      total_items: val.length,
      kept_items: kept.length,
      omitted_items: Math.max(0, val.length - kept.length),
      nota: 'NAO rechame a ferramenta; sintetize os itens retornados.'
    });
    return { value: kept, truncated: true, originalChars };
  }

  if (val && typeof val === 'object') {
    const prunedObj: Record<string, any> = {};
    const entries = Object.entries(val);
    const perFieldBudget = Math.max(600, Math.floor((maxChars * 0.85) / Math.max(1, entries.length)));
    for (const [k, v] of entries) {
      const sv = safeStringify(v);
      prunedObj[k] = sv.length > perFieldBudget ? prunePayload(v, perFieldBudget).value : v;
    }
    prunedObj._hook_truncated = {
      original_chars: originalChars,
      max_chars: maxChars
    };
    return { value: prunedObj, truncated: true, originalChars };
  }

  return { value: val, truncated: false, originalChars };
}

export function runPostToolUseHooks(input: PostToolHookInput): any {
  const tool = String(input.toolName || 'unknown');

  // 1. Redacao deterministica de segredos
  const { value: safeVal, redacted } = redactDeep(input.result);
  if (redacted) {
    console.warn(`🔒 [PostToolHook] Segredo/token redigido na saida de ${tool}`);
  }

  // 2. Poda inteligente de payloads gigantes
  const _cleanVal = stripJsonNoise(safeVal);
  const _effectiveMax = /(detector|sensor|estado|state|home_assistant)/i.test(tool) ? Math.max(MAX_POST_TOOL_CHARS, 8000) : MAX_POST_TOOL_CHARS;
  const { value: prunedVal, truncated, originalChars } = prunePayload(_cleanVal, _effectiveMax);
  if (truncated) {
    console.log(`✂️ [PostToolHook] Saida de ${tool} podada (${originalChars} -> <=${MAX_POST_TOOL_CHARS} chars)`);
  }

  // 3. Detector de falso sucesso (Silent Failure Hunter)
  const failureReason = detectSilentFailure(prunedVal);
  if (failureReason) {
    console.warn(`⚠️ [PostToolHook] Falha silenciosa detectada em ${tool}: ${failureReason}`);
    if (typeof prunedVal === 'string') {
      return `[FALHA_REAL_DETECTADA_PELO_HOOK: NÃO afirme sucesso; reporte o erro real: ${failureReason}]\n${prunedVal}`;
    }
    if (prunedVal && typeof prunedVal === 'object' && !Array.isArray(prunedVal)) {
      return {
        ...prunedVal,
        _hook_audit: {
          ok: false,
          silent_failure_detected: true,
          reason: failureReason,
          directive: 'ATENCAO: Esta ferramenta retornou erro real. NAO afirme sucesso ao usuario; informe a falha.'
        }
      };
    }
  }

  return prunedVal;
}
