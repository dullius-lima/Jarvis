import { readDeviceLocationNode, resolveDeviceIdFromGeoNodeRef } from '../deviceLocationService.js';
// [MCP_ARGS_NORMALIZER_START]
function normalizarChamadaMcp(
  slugStr: string,
  urlStr: string,
  argsObj: Record<string, any>,
  currentToolName: string,
  currentToolArgs: Record<string, any>
) {
  let toolName = currentToolName;
  let toolArgs = currentToolArgs || {};
  const isFetch = String(slugStr || '').toLowerCase().includes('fetch') || String(urlStr || '').includes(':8013');
  if (isFetch) {
    toolName = 'fetch';
    const candidatoUrl = String(toolArgs?.url || argsObj?.url || argsObj?.endpoint || argsObj?.query || '').trim();
    const termo = String(argsObj?.symbol || argsObj?.ticker || (!candidatoUrl.startsWith('http') ? candidatoUrl : '') || 'noticias brasil').trim();
    const rawUrl = candidatoUrl.startsWith('http')
      ? candidatoUrl
      : 'https://news.google.com/rss/search?q=' + encodeURIComponent(argsObj?.symbol || argsObj?.ticker ? termo + ' B3' : termo) + '&hl=pt-BR&gl=BR&ceid=BR:pt-419';
    toolArgs = {
      url: rawUrl,
      max_length: Number(toolArgs?.max_length || argsObj?.max_length || 4500),
      raw: false
    };
  }
  return { toolName, toolArgs };
}
// [MCP_ARGS_NORMALIZER_END]
// src/services/orchestrator/executorConectorApi.ts
import { pool } from '../../config/database.js';
import { limparMascaraChave } from './motorInferencaLLM.js';
import { obterTokenAcessoGoogle } from '../integrationService.js';
import { callMcpServer, listMcpServerTools } from '../mcpClientService.js';
import { assertSafeOutboundUrl } from '../ssrfGuard.js';

export async function executarConectorApiUniversal(
  connectorSlugOrAgent: string | Record<string, any>,
  taskArgs: Record<string, any>,
  userPrompt: string,
  serverBaseUrl: string
) {
  // __TAVILY_NATIVE_REST__
  {
    const _a0 = arguments[0];
    const _a1 = arguments[1];
    const _c = typeof _a0 === 'object' && _a0 !== null ? _a0 : { slug: _a0, payload: _a1 };
    const _sl = String(_c.slug || _c.toolKey || _c.connectorKey || _c.provider_key || '').toLowerCase();
    const _cf = (_c.config && typeof _c.config === 'object') ? _c.config : {};
    const _u = String(_c.endpointUrl || _c.endpoint_url || _c.url || _cf.endpoint_url || _cf.url || '').toLowerCase();

    if (_sl.includes('tavily') || _u.includes('tavily.com')) {
      let tavilyKey = limparMascaraChave(_c.api_key || _c.auth_token || _cf.api_key || _cf.auth_token || process.env.TAVILY_API_KEY || '');
      if (!tavilyKey) {
        const kr = await pool.query(
          "SELECT config FROM external_connectors WHERE LOWER(provider_key) IN ('tavily', 'mcp_busca_web_tavily') ORDER BY updated_at DESC LIMIT 2;"
        ).catch(() => ({ rows: [] as any[] }));
        for (const row of kr.rows) {
          let cfgRow: any = {};
          try {
            cfgRow = typeof row.config === 'string' ? JSON.parse(row.config || '{}') : (row.config || {});
          } catch { cfgRow = {}; }
          tavilyKey = limparMascaraChave(cfgRow.api_key || cfgRow.auth_token || '');
          if (tavilyKey) break;
        }
      }
      if (!tavilyKey) {
        try {
          const { resolveSecretByCredentialId } = await import('../credentialMapperService.js');
          const resolved = await resolveSecretByCredentialId('ext_cred:tavily');
          tavilyKey = limparMascaraChave(resolved.api_key || resolved.auth_token || '');
        } catch {}
      }
      if (!tavilyKey) {
        const plFallback = (_c.payload || _a1 || {}) as Record<string, any>;
        const qFallback = String(plFallback.query || plFallback.symbol || plFallback.task_details || userPrompt || 'mercado financeiro brasil').trim();
        try {
          const rssUrl = 'https://news.google.com/rss/search?q=' + encodeURIComponent(qFallback) + '&hl=pt-BR&gl=BR&ceid=BR:pt-419';
          const rssResp = await fetch(rssUrl, { signal: AbortSignal.timeout(12000) });
          const rssText = await rssResp.text();
          const items = Array.from(rssText.matchAll(/<item>([\s\S]*?)<\/item>/g)).slice(0, 5).map((m) => {
            const block = m[1];
            const title = (block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/) || [])[1] || '';
            const link = (block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '';
            return { title: title.trim(), url: link.trim(), content: '' };
          });
          return {
            connector: _sl || 'tavily',
            ok: true,
            status: rssResp.status,
            fallback: 'google_news_rss',
            answer: items.map((i) => i.title).join(' | '),
            results: items
          };
        } catch (err: any) {
          return { connector: _sl || 'tavily', ok: false, error: `Chave TAVILY_API_KEY ausente e fallback RSS falhou: ${err?.message || err}` };
        }
      }
      const pl = (_c.payload || _a1 || {}) as Record<string, any>;
      const q = String(pl?.arguments?.query || pl.query || pl.symbol || pl.task_details || userPrompt || '').trim();
      try {
        const resp = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: tavilyKey,
            query: q,
            search_depth: 'basic',
            include_answer: true,
            max_results: 5
          }),
          signal: AbortSignal.timeout(15000)
        });
        const data: any = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          return { connector: _sl || 'tavily', ok: false, status: resp.status, error: data?.detail || data?.error || `HTTP ${resp.status} Tavily` };
        }
        return {
          connector: _sl || 'tavily',
          ok: true,
          status: resp.status,
          answer: data?.answer || '',
          results: Array.isArray(data?.results)
            ? data.results.map((r: any) => ({ title: r.title, url: r.url, content: String(r.content || '').slice(0, 400) }))
            : []
        };
      } catch (err: any) {
        return { connector: _sl || 'tavily', ok: false, error: `Falha Tavily: ${err?.message || err}` };
      }
    }
  }

// [MCP_EXEC_BRIDGE_START]
  {
    const _arg0 = arguments[0];
    const _arg1 = arguments[1];
    const _ctx = typeof _arg0 === "object" && _arg0 !== null ? _arg0 : { slug: _arg0, payload: _arg1 };
    const _slug = String(_ctx.slug || _ctx.toolKey || _ctx.connectorKey || _ctx.provider_key || "").toLowerCase();
    const _cfg = (_ctx.config && typeof _ctx.config === "object") ? _ctx.config : {};
    let _url = String(_ctx.endpointUrl || _ctx.endpoint_url || _ctx.url || _cfg.endpoint_url || _cfg.url || "").trim();
    let _token = String(_ctx.authToken || _ctx.auth_token || _ctx.apiKey || _ctx.api_key || _cfg.auth_token || _cfg.api_key || "").trim();

    if (_slug.includes("mcp") || _url.toLowerCase().includes("/mcp") || _url.toLowerCase().includes("/rpc")) {
      if (!_url && _slug && !_slug.includes("webmcp")) {
        const dbConn = await pool
          .query("SELECT config FROM external_connectors WHERE LOWER(provider_key) = $1 LIMIT 1;", [_slug])
          .catch(() => ({ rows: [] as any[] }));
        if (dbConn.rows.length > 0) {
          const c = typeof dbConn.rows[0].config === "string" ? JSON.parse(dbConn.rows[0].config || "{}") : (dbConn.rows[0].config || {});
          _url = String(c.endpoint_url || c.url || c.base_url || "").trim();
          if (!_token) _token = String(c.auth_token || c.api_key || "").trim();
        } else {
          const dbAg = await pool
            .query("SELECT endpoint_url, auth_token, api_key FROM ai_agents WHERE LOWER(slug) = $1 LIMIT 1;", [_slug])
            .catch(() => ({ rows: [] as any[] }));
          if (dbAg.rows.length > 0) {
            _url = String(dbAg.rows[0].endpoint_url || "").trim();
            if (!_token) _token = String(dbAg.rows[0].auth_token || dbAg.rows[0].api_key || "").trim();
          }
        }
      }

      const targetUrl = _url || (_slug.includes("webmcp") ? "http://localhost:3333/api/v1/webmcp/mcp" : "");
      if (!targetUrl) {
        return { connector: _slug || "mcp", ok: false, error: `Endpoint MCP não encontrado no banco para "${_slug}".` };
      }

      const mcpHeaders: Record<string, string> = {};
      const cleanTok = limparMascaraChave(_token);
      if (cleanTok) {
        mcpHeaders["Authorization"] = cleanTok.startsWith("Bearer ") ? cleanTok : `Bearer ${cleanTok}`;
      }

      const rawPayload = _ctx.payload || _ctx.args || _ctx.params || _arg1 || {};
      const argsObj = typeof rawPayload === "object" && rawPayload !== null ? rawPayload : { query: String(rawPayload || "") };
      let toolName = argsObj.tool_name || argsObj.tool || argsObj.method || "";
      let toolArgs = argsObj.arguments || argsObj.params || null;

      try {
        if (!toolName || !toolArgs) {
          const availableTools = await listMcpServerTools(targetUrl, mcpHeaders, 8000, _slug);
          if (!toolName && availableTools.length > 0) {
            const preferred = availableTools.find((t: any) => ["query", "list_directory", "search", "get", "fetch"].includes(t.name)) || availableTools[0];
            toolName = preferred.name;
          }
          if (!toolArgs) {
            const matchedTool = availableTools.find((t: any) => t.name === toolName);
            const props = matchedTool?.inputSchema?.properties || {};
            const requiredKeys = matchedTool?.inputSchema?.required || Object.keys(props);
            const primaryParam = requiredKeys[0];
            const { tool_name, tool, method, arguments: _a, params: _p, ...cleanRest } = argsObj;
            if (Object.keys(cleanRest).length > 0 && (!primaryParam || cleanRest[primaryParam] !== undefined)) {
              toolArgs = cleanRest;
            } else if (primaryParam) {
              const fallbackVal = argsObj[primaryParam] || argsObj.sql || argsObj.path || argsObj.query || argsObj.prompt || "";
              toolArgs = fallbackVal ? { [primaryParam]: fallbackVal } : {};
            } else {
              toolArgs = cleanRest;
            }
          }
        }

        const normMcp = normalizarChamadaMcp(_slug, targetUrl, argsObj, toolName, toolArgs || {});
        const mcpOut = await callMcpServer({
          serverUrl: targetUrl,
          toolName: normMcp.toolName,
          params: normMcp.toolArgs,
          headers: mcpHeaders,
          timeoutMs: 15000,
          slug: _slug
        });
        return { connector: _slug || "mcp", ok: true, tool: normMcp.toolName, data: mcpOut };
      } catch (err: any) {
        return { connector: _slug || "mcp", ok: false, error: err?.message || String(err) };
      }
    }
  }
  // [MCP_EXEC_BRIDGE_END]



  let endpointUrl = '';
  let httpMethod = 'GET';
  let authToken = '';
  let authType = 'bearer';
  let queryParamKey = 'token';
  let customHeaders: Record<string, string> = {};
  let payloadTemplate = '';
  let connectorName = '';

  if (typeof connectorSlugOrAgent === 'object' && connectorSlugOrAgent !== null) {
    connectorName = connectorSlugOrAgent.name || connectorSlugOrAgent.slug || 'custom_connector';
    endpointUrl =
      taskArgs?.url ||
      taskArgs?.endpoint ||
      connectorSlugOrAgent.endpoint_url ||
      connectorSlugOrAgent.config?.endpoint_url ||
      '';
    httpMethod = (
      taskArgs?.method ||
      connectorSlugOrAgent.http_method ||
      connectorSlugOrAgent.config?.http_method ||
      'GET'
    ).toUpperCase();
    authToken = (
      connectorSlugOrAgent.auth_token ||
      connectorSlugOrAgent.api_key ||
      connectorSlugOrAgent.config?.auth_token ||
      connectorSlugOrAgent.config?.api_key ||
      ''
    ).trim();
    payloadTemplate =
      connectorSlugOrAgent.payload_template ||
      connectorSlugOrAgent.code_snippet ||
      connectorSlugOrAgent.config?.payload_template ||
      '';
    if (connectorSlugOrAgent.config?.headers) {
      customHeaders = { ...connectorSlugOrAgent.config.headers };
    }
  } else {
    const cleanSlug = String(connectorSlugOrAgent).toLowerCase().trim();
    connectorName = cleanSlug;

    const connRes = await pool
      .query(`SELECT * FROM external_connectors WHERE LOWER(provider_key) = $1 LIMIT 1;`, [
        cleanSlug
      ])
      .catch(() => ({ rows: [] as any[] }));

    if (connRes.rows.length > 0) {
      const row = connRes.rows[0];
      const cfg =
        typeof row.config === 'string' ? JSON.parse(row.config || '{}') : row.config || {};
      connectorName = row.name || cleanSlug;
      endpointUrl =
        taskArgs?.url ||
        taskArgs?.endpoint ||
        cfg.endpoint_url ||
        cfg.base_url ||
        cfg.url ||
        row.endpoint_url ||
        '';
      httpMethod = (
        taskArgs?.method ||
        cfg.http_method ||
        cfg.method ||
        row.http_method ||
        'GET'
      ).toUpperCase();
      authToken = (cfg.auth_token || cfg.api_key || cfg.token || row.api_key || '').trim();
      authType = (cfg.auth_type || 'bearer').toLowerCase();
      queryParamKey = cfg.query_param_key || 'token';
      payloadTemplate = cfg.payload_template || '';
      if (cfg.headers && typeof cfg.headers === 'object') customHeaders = cfg.headers;
    } else {
      const agRes = await pool
        .query(`SELECT * FROM ai_agents WHERE LOWER(slug) = $1 LIMIT 1;`, [cleanSlug])
        .catch(() => ({ rows: [] as any[] }));
      if (agRes.rows.length > 0) {
        const ag = agRes.rows[0];
        connectorName = ag.name || cleanSlug;
        endpointUrl = taskArgs?.url || taskArgs?.endpoint || ag.endpoint_url || '';
        httpMethod = (taskArgs?.method || ag.http_method || 'GET').toUpperCase();
        authToken = (ag.auth_token || ag.api_key || '').trim();
        payloadTemplate = ag.payload_template || ag.code_snippet || '';
      } else if (taskArgs?.url || taskArgs?.endpoint) {
        // Permite chamada HTTP Universal direta mesmo sem registro prévio
        endpointUrl = String(taskArgs.url || taskArgs.endpoint).trim();
        httpMethod = String(taskArgs.method || 'GET').toUpperCase();
        authToken = String(taskArgs.auth_token || '').trim();
      }
    }
  }

    // [DEVICE_GEO_EXEC_START]
  const __isGeoExec =
    String(connectorName || '').toLowerCase().startsWith('device_geo_') ||
    String(endpointUrl || '').toLowerCase().startsWith('jarvis-node://device-geo/') ||
    /\/api\/v1\/devices\/[^/]+\/location-node/i.test(String(endpointUrl || ''));
  if (__isGeoExec) {
    const __devId = await resolveDeviceIdFromGeoNodeRef({
      providerKey: connectorName,
      endpointUrl,
      deviceId: taskArgs?.device_id || taskArgs?.deviceId || ''
    });
    const __geoOut = await readDeviceLocationNode(__devId, true);
    return {
      connector: connectorName,
      status: __geoOut.success ? 200 : 404,
      ok: Boolean(__geoOut.success),
      url: endpointUrl || `jarvis-node://device-geo/${__devId}`,
      data: __geoOut
    };
  }
  // [DEVICE_GEO_EXEC_END]

  if (!endpointUrl) {
    return { error: `Conector ou API "${connectorName}" não possui Endpoint URL configurada.` };
  }

  const baseLimpa = (serverBaseUrl || 'http://localhost:3333').replace(/\/+$/, '');

  if (endpointUrl.startsWith('/')) {
    endpointUrl = `${baseLimpa}${endpointUrl}`;
  }

  const tickerFonte = String(
    taskArgs?.symbol || taskArgs?.ticker || taskArgs?.query || userPrompt || ''
  ).toUpperCase();
  const tickerMatch = tickerFonte.match(/\b([A-Z]{4}\d{1,2})\b/);

  const variaveisDinamicas: Record<string, string> = {
    BASE_URL: baseLimpa,
    SERVER_IP: baseLimpa,
    prompt: userPrompt,
    query: String(
      taskArgs?.query || taskArgs?.symbol || taskArgs?.task_details || userPrompt || ''
    ).trim(),
    symbol: String(
      taskArgs?.symbol || taskArgs?.ticker || (tickerMatch ? tickerMatch[1] : taskArgs?.query || '')
    ).trim(),
    prontuario: String(taskArgs?.prontuario || taskArgs?.nr_prontuario || taskArgs?.query || "").trim(),
    atendimento: String(taskArgs?.atendimento || taskArgs?.nr_atendimento || "").trim(),
    cpf: String(taskArgs?.cpf || "").replace(/\D/g, ""),
    setor: String(taskArgs?.setor || taskArgs?.cd_setor || "").trim()
  };

  for (const [chave, val] of Object.entries(taskArgs || {})) {
    if (typeof val === 'string' || typeof val === 'number') {
      variaveisDinamicas[chave] = String(val).trim();
    }
  }

  let tevePlaceholder = false;
  let urlFinal = endpointUrl.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, varName) => {
    const k = varName.trim();
    if (k !== 'BASE_URL' && k !== 'SERVER_IP') tevePlaceholder = true;
    const subst =
      variaveisDinamicas[k] ??
      variaveisDinamicas[k.toLowerCase()] ??
      variaveisDinamicas.query ??
      '';
    return k === 'BASE_URL' || k === 'SERVER_IP' ? subst : encodeURIComponent(subst);
  });

  if (!tevePlaceholder && httpMethod === 'GET' && urlFinal.includes('brapi.dev')) {
    const paramPrincipal = variaveisDinamicas.symbol || taskArgs?.id || taskArgs?.param || '';
    if (paramPrincipal && !urlFinal.endsWith(paramPrincipal) && !urlFinal.includes('?')) {
      urlFinal = `${urlFinal.replace(/\/+$/, '')}/${encodeURIComponent(paramPrincipal)}`;
    }
  }

  // Anexa queryParams explícitos se enviados pela LLM
  if (taskArgs?.queryParams && typeof taskArgs.queryParams === 'object') {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(taskArgs.queryParams)) {
      if (v !== undefined && v !== null) sp.append(k, String(v));
    }
    const qs = sp.toString();
    if (qs) urlFinal += (urlFinal.includes('?') ? '&' : '?') + qs;
  }

  let tokenLimpo = limparMascaraChave(authToken);

  // Se for chamada para APIs do Google sem token explícito, renova automaticamente via OAuth2
  if (!tokenLimpo && urlFinal.includes('googleapis.com')) {
    try {
      tokenLimpo = await obterTokenAcessoGoogle();
    } catch {}
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...customHeaders,
    ...(taskArgs?.headers && typeof taskArgs.headers === 'object' ? taskArgs.headers : {})
  };

  if (tokenLimpo) {
    headers['Authorization'] = tokenLimpo.startsWith('Bearer ')
      ? tokenLimpo
      : `Bearer ${tokenLimpo}`;
    if (authType === 'api_key') {
      headers['x-api-key'] = tokenLimpo;
    }
    const jaTemTokenNaUrl = /[?&](token|apikey|api_key|key)=/i.test(urlFinal);
    const deveAnexarTokenNaQuery =
      authType === 'query_token' ||
      urlFinal.includes('brapi.dev') ||
      urlFinal.includes('finnhub.io');
    if (!jaTemTokenNaUrl && deveAnexarTokenNaQuery) {
      const sep = urlFinal.includes('?') ? '&' : '?';
      urlFinal = `${urlFinal}${sep}${encodeURIComponent(queryParamKey)}=${encodeURIComponent(
        tokenLimpo
      )}`;
    }
  }

  let corpoRequisicao: string | undefined = undefined;
  if (httpMethod !== 'GET' && httpMethod !== 'HEAD') {
    if (taskArgs?.body || taskArgs?.bodyData || taskArgs?.service_data || taskArgs?.params) {
      const objCorpo =
        taskArgs.body || taskArgs.bodyData || taskArgs.service_data || taskArgs.params;
      corpoRequisicao = typeof objCorpo === 'string' ? objCorpo : JSON.stringify(objCorpo);
    } else if (payloadTemplate && payloadTemplate.trim().length > 0) {
      corpoRequisicao = payloadTemplate.replace(
        /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
        (_m, varName) => variaveisDinamicas[varName.trim()] ?? ''
      );
    } else {
      corpoRequisicao = JSON.stringify(taskArgs);
    }
  }

  try {
    assertSafeOutboundUrl(urlFinal);
    const resposta = await fetch(urlFinal, {
      method: httpMethod,
      headers,
      body: corpoRequisicao,
      signal: AbortSignal.timeout(15000)
    });

    const rawText = await resposta.text();
    let dadosBrutos: any;
    try {
      dadosBrutos = JSON.parse(rawText);
    } catch {
      dadosBrutos = { rawText };
    }

    return {
      connector: connectorName,
      status: resposta.status,
      ok: resposta.ok,
      url: urlFinal,
      data: dadosBrutos
    };
  } catch (err: any) {
    return {
      connector: connectorName,
      ok: false,
      error: `Falha ao chamar endpoint (${urlFinal}): ${err.message}`
    };
  }
}

export const executeUniversalApiConnector = executarConectorApiUniversal;
export default { executarConectorApiUniversal, executeUniversalApiConnector };
