import { assertSafeOutboundUrl } from './ssrfGuard.js';
import { ensureActiveWebMcpTools, callWebMcpTool } from './webMcpService.js';

export interface McpServerRequestPayload {
  serverUrl: string;
  toolName?: string;
  method?: string;
  params?: Record<string, any>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  slug?: string;
}

const TOOLS_CACHE_TTL_MS = 5 * 60 * 1000;
const toolsCache = new Map<string, { tools: any[]; expiresAt: number }>();
const sessionIds = new Map<string, string>();
let rpcSeq = 1;

function isWebMcpTarget(serverUrl?: string, slug?: string): boolean {
  const s = String(slug || '').toLowerCase();
  const u = String(serverUrl || '').toLowerCase();
  return s.includes('webmcp') || u.includes('/api/v1/webmcp');
}

function parseStreamableMcpText(rawText: string, expectedId?: number): any {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return {};
  if (!trimmed.includes('data:')) {
    try { return JSON.parse(trimmed); } catch { return { raw: trimmed }; }
  }
  const candidates: any[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.replace(/^data:\s*/, '').trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const obj = JSON.parse(payload);
      if (expectedId !== undefined && obj?.id === expectedId) return obj;
      candidates.push(obj);
    } catch {}
  }
  return candidates[candidates.length - 1] || { raw: trimmed };
}

async function rawMcpRpc(
  serverUrl: string,
  method: string,
  params: Record<string, any> | undefined,
  headers: Record<string, string>,
  timeoutMs: number,
  isNotification = false
): Promise<{ status: number; ok: boolean; parsed: any; rawText: string }> {
  const safeUrl = assertSafeOutboundUrl(serverUrl);
  const id = isNotification ? undefined : ++rpcSeq;
  const reqHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...headers
  };
  const sid = sessionIds.get(safeUrl);
  if (sid && !reqHeaders['Mcp-Session-Id']) {
    reqHeaders['Mcp-Session-Id'] = sid;
  }

  const body: Record<string, any> = { jsonrpc: '2.0', method };
  if (id !== undefined) body.id = id;
  if (params !== undefined) body.params = params;

  const res = await fetch(safeUrl, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });

  const returnedSid = res.headers.get('mcp-session-id');
  if (returnedSid) sessionIds.set(safeUrl, returnedSid);

  const rawText = await res.text();
  const parsed = parseStreamableMcpText(rawText, id);
  return { status: res.status, ok: res.ok, parsed, rawText };
}

async function initializeMcpSession(serverUrl: string, headers: Record<string, string>, timeoutMs: number): Promise<void> {
  const initRes = await rawMcpRpc(
    serverUrl,
    'initialize',
    {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'jarvis-mcp-client', version: '2.0.0' }
    },
    headers,
    Math.min(timeoutMs, 8000)
  );
  if (initRes.ok && !initRes.parsed?.error) {
    await rawMcpRpc(serverUrl, 'notifications/initialized', undefined, headers, 4000, true).catch(() => {});
  }
}

async function sendMcpWithSessionRetry(
  serverUrl: string,
  method: string,
  params: Record<string, any>,
  headers: Record<string, string>,
  timeoutMs: number
) {
  let out = await rawMcpRpc(serverUrl, method, params, headers, timeoutMs);
  const errStr = `${out.parsed?.error?.message || ''} ${out.rawText.slice(0, 200)}`.toLowerCase();
  const needsInit =
    !out.ok ||
    Boolean(out.parsed?.error) &&
    (out.status === 400 || out.status === 404 || /session|initializ/i.test(errStr));

  if (needsInit && /session|initializ|bad request|missing/i.test(errStr)) {
    sessionIds.delete(serverUrl);
    await initializeMcpSession(serverUrl, headers, timeoutMs).catch(() => {});
    out = await rawMcpRpc(serverUrl, method, params, headers, timeoutMs);
  }

  if (!out.ok) {
    throw new Error(`[MCP HTTP ${out.status}]: ${out.parsed?.error?.message || out.rawText.slice(0, 220)}`);
  }
  if (out.parsed?.error) {
    throw new Error(`[MCP RPC Error]: ${out.parsed.error.message || JSON.stringify(out.parsed.error)}`);
  }
  return out.parsed;
}

export function invalidateMcpToolsCache(serverUrl?: string) {
  if (serverUrl) toolsCache.delete(serverUrl);
  else toolsCache.clear();
}

export async function listMcpServerTools(
  serverUrl: string,
  headers: Record<string, string> = {},
  timeoutMs = 10000,
  slug?: string,
  bypassCache = false
): Promise<any[]> {
  if (isWebMcpTarget(serverUrl, slug)) {
    return await ensureActiveWebMcpTools(300);
  }
  const cacheKey = serverUrl.trim();
  const cached = toolsCache.get(cacheKey);
  if (!bypassCache && cached && Date.now() < cached.expiresAt) {
    return cached.tools;
  }
  try {
    const data = await sendMcpWithSessionRetry(cacheKey, 'tools/list', {}, headers, timeoutMs);
    const tools = Array.isArray(data?.result?.tools) ? data.result.tools : [];
    toolsCache.set(cacheKey, { tools, expiresAt: Date.now() + TOOLS_CACHE_TTL_MS });
    return tools;
  } catch (err) {
    toolsCache.delete(cacheKey);
    throw err;
  }
}

export async function callMcpServer({
  serverUrl,
  toolName,
  method = 'tools/call',
  params = {},
  headers = {},
  timeoutMs = 15000,
  slug
}: McpServerRequestPayload): Promise<any> {
  if (isWebMcpTarget(serverUrl, slug)) {
    if (method === 'tools/list') return { tools: await ensureActiveWebMcpTools(300) };
    if (!toolName) throw new Error('Nome da ferramenta WebMCP obrigatório.');
    return await callWebMcpTool(toolName, params, Math.min(timeoutMs, 6000));
  }

  const rpcParams = method === 'tools/call' ? { name: toolName, arguments: params } : params;
  const data = await sendMcpWithSessionRetry(serverUrl.trim(), method, rpcParams, headers, timeoutMs);
  const result = data?.result;

  if (result?.isError) {
    const msg = Array.isArray(result.content)
      ? result.content.map((c: any) => c.text || '').filter(Boolean).join('\n')
      : JSON.stringify(result);
    throw new Error(`[MCP Tool Error]: ${msg || 'Erro reportado pelo servidor MCP'}`);
  }

  if (result && Array.isArray(result.content)) {
    const textPieces = result.content
      .filter((item: any) => item.type === 'text' && item.text)
      .map((item: any) => item.text);
    if (textPieces.length > 0) return textPieces.join('\n');
  }

  return result !== undefined ? result : data;
}
