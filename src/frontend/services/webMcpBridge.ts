export interface WebMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
  execute: (args: Record<string, any>) => Promise<any> | any;
}

const registeredTools = new Map<string, WebMcpTool>();
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;

function getStoredJwt(): string {
  try {
    const keys = ['jarvis_token', 'jarvis_jwt', 'auth_token', 'token'];
    for (const k of keys) {
      const v = String(localStorage.getItem(k) || '').trim();
      if (v && v.split('.').length === 3) return v;
    }
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const v = String(localStorage.getItem(k) || '').trim();
      if (v.startsWith('eyJ') && v.split('.').length === 3) return v;
    }
  } catch {}
  return '';
}

function getWsUrl(): string {
  const isCapacitor =
    window.location.protocol === 'capacitor:' ||
    (window.location.hostname === 'localhost' && !window.location.port);
  const base = isCapacitor
    ? 'wss://163.176.111.18.sslip.io/ws'
    : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
  const jwt = getStoredJwt();
  return jwt ? `${base}?token=${encodeURIComponent(jwt)}` : base;
}

function syncToolsWithBackend() {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const tools = Array.from(registeredTools.values()).map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema
  }));
  const jwt = getStoredJwt();
  socket.send(JSON.stringify({
    type: 'webmcp:register',
    token: jwt || undefined,
    visible: document.visibilityState === 'visible',
    url: window.location.pathname,
    tools
  }));
}

function bindLifecycleListeners() {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;

  const reannounce = () => {
    connectBridgeSocket();
    syncToolsWithBackend();
  };

  window.addEventListener('pageshow', reannounce);
  window.addEventListener('focus', reannounce);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reannounce();
  });
}

function connectBridgeSocket() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    socket = new WebSocket(getWsUrl());

    socket.onopen = () => {
      syncToolsWithBackend();
    };

    socket.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'webmcp:discover') {
          syncToolsWithBackend();
          return;
        }
        if (msg.type === 'webmcp:call' && msg.name) {
          const tool = registeredTools.get(msg.name);
          if (!tool) {
            socket?.send(JSON.stringify({
              type: 'webmcp:result',
              callId: msg.callId,
              error: `Ferramenta WebMCP '${msg.name}' não encontrada nesta tela.`
            }));
            return;
          }

          try {
            const result = await tool.execute(msg.arguments || {});
            socket?.send(JSON.stringify({
              type: 'webmcp:result',
              callId: msg.callId,
              result
            }));
          } catch (execErr: any) {
            socket?.send(JSON.stringify({
              type: 'webmcp:result',
              callId: msg.callId,
              error: execErr?.message || String(execErr)
            }));
          }
        }
      } catch (err: any) {
        console.error('[WebMCP] Falha ao processar mensagem:', err);
      }
    };

    socket.onclose = () => {
      socket = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectBridgeSocket, 2500);
    };
  } catch (err) {
    console.warn('[WebMCP] Erro ao abrir WebSocket:', err);
  }
}

export function registrarFerramentaWebMcp(tool: WebMcpTool) {
  registeredTools.set(tool.name, tool);
  bindLifecycleListeners();

  const nav = navigator as any;
  if (nav?.modelContext?.registerTool) {
    try {
      nav.modelContext.registerTool({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        execute: tool.execute
      });
    } catch {}
  }

  connectBridgeSocket();
  syncToolsWithBackend();
}
