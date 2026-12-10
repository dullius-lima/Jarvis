// src/frontend/composables/useMemoryOrbs.ts
// Desenha as bolinhas azuis de memória e gerencia o estado luminoso do agente e das tools acionadas no 3D
import { ref } from 'vue';

export const liveTrace3D = ref<any[]>([]);
export const liveMemoryTrace3D = ref<any[]>([]);
export const storedCognitiveMemories = ref<any[]>([]);
export const showMemories3D = ref<boolean>(true);

const LAYER_META: Record<string, { label: string; color: string }> = {
  curto_prazo: { label: 'Curto Prazo', color: '#38bdf8' },
  medio_prazo: { label: 'Médio Prazo', color: '#f59e0b' },
  longo_prazo: { label: 'Longo Prazo (RAG)', color: '#10b981' },
  grafo: { label: 'Grafo Relacional', color: '#a855f7' },
  conduta: { label: 'Lição de Conduta', color: '#eab308' }
};

function normalizeCognitiveList(json: any): any[] {
  const out: any[] = [];
  const seen = new Set<string>();
  const pushItem = (raw: any, fallbackLayer: string) => {
    if (!raw) return;
    const layer = String(raw.layer || fallbackLayer || 'curto_prazo');
    const meta = LAYER_META[layer] || LAYER_META.curto_prazo;
    const title = String(raw.title || raw.titulo || raw.entity_name || raw.regra || raw.content || raw.conteudo || 'Memória').trim().slice(0, 44);
    const content = String(raw.content || raw.conteudo || raw.regra || (raw.properties ? JSON.stringify(raw.properties) : '') || title);
    const id = String(raw.id || `${layer}_${title.slice(0, 16)}`);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      layer,
      layerLabel: raw.layerLabel || meta.label,
      color: raw.color || meta.color,
      title,
      content,
      agentName: `${raw.layerLabel || meta.label} · ${title}`,
      role: raw.layerLabel || meta.label,
      prompt: title,
      response: content,
      text: content,
      created_at: raw.created_at || raw.updated_at || raw.expires_at || new Date().toISOString(),
      isNew: Boolean(raw.isNew)
    });
  };

  const cm = json?.cognitiveMemories;
  if (Array.isArray(cm)) {
    cm.forEach((m: any) => pushItem(m, m.layer || 'medio_prazo'));
  } else if (cm && typeof cm === 'object') {
    (cm.episodic || cm.medio_prazo || []).forEach((m: any) => pushItem({ ...m, id: `mp_${m.id}` }, 'medio_prazo'));
    (cm.longTerm || cm.longo_prazo || cm.rag || []).forEach((m: any) => pushItem({ ...m, id: `lp_${m.id}` }, 'longo_prazo'));
    (cm.graph || cm.grafo || cm.nodes || []).forEach((m: any) => pushItem({ ...m, id: `kg_${m.id}` }, 'grafo'));
    (cm.conduct || cm.conduta || []).forEach((m: any) => pushItem({ ...m, id: `cd_${m.id}` }, 'conduta'));
    (cm.shortTerm || cm.curto_prazo || []).forEach((m: any) => pushItem({ ...m, id: `cp_${m.id}` }, 'curto_prazo'));
  }

  const chatRows = Array.isArray(json?.chatHistory) ? json.chatHistory : Array.isArray(json?.data) ? json.data : [];
  chatRows.forEach((row: any, idx: number) => {
    const txt = String(row.content || row.message || row.prompt || row.response || '').trim();
    if (!txt) return;
    pushItem({
      id: `cp_chat_${row.id || idx}`,
      title: txt.slice(0, 38),
      content: txt,
      created_at: row.created_at
    }, 'curto_prazo');
  });
  return out;
}


export interface MemoryOrb3D {
  id: number;
  angle: number;
  radius: number;
  yOffset: number;
  speed: number;
  size: number;
  isNew: boolean;
}

export interface PipelineBranchItem {
  branchId: string; index: number; subRequest: string; agentSlug: string;
  agentName: string; agentType: string; mode: 'parallel' | 'sequential';
  status: 'running' | 'ok' | 'error' | 'timeout'; previewText?: string; durationMs: number; executedTools: string[]; steps: any[];
}
export interface AgentTriggerTelemetry {
  executionTrace?: any[];
  memoryTrace?: any[];
  rotaCompleta?: string;
  pipelineBranches?: PipelineBranchItem[];
  agentName: string;
  agentSlug: string;
  nodeType: string;
  success: boolean;
  executionTimeMs: number;
  memoryStored: boolean;
  memoryCount: number;
  timestamp: string;
}

export function useMemoryOrbs() {
  const memoryOrbs = ref<MemoryOrb3D[]>([]);
  const lastTelemetry = ref<AgentTriggerTelemetry | null>(null);
  const highlightedAgentSlug = ref<string | null>(null);
  const highlightedStatusColor = ref<string>('#22c55e');

  // [NOVO] Conjunto reativo com os identificadores normalizados das ferramentas em execução
  const highlightedToolSlugs = ref<Set<string>>(new Set());
  let clearHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleTraceCleanup(ms = 9500) {
    if (clearHighlightTimer) clearTimeout(clearHighlightTimer);
    clearHighlightTimer = setTimeout(() => {
      highlightedAgentSlug.value = null;
      highlightedToolSlugs.value.clear();
      liveTrace3D.value = []; liveMemoryTrace3D.value = [];
    }, ms);
  }
  let _st:any=null;
function playStepTrace(tr:any[],mt:any[],sl:string,ok:boolean){
if(_st)clearInterval(_st);liveMemoryTrace3D.value=[...mt];highlightedStatusColor.value=ok?"#22c55e":"#ef4444";
if(!tr.length){highlightedAgentSlug.value=sl!=="jarvis_core"?sl:null;scheduleTraceCleanup(8500);return;}
let i=1;const run=(n:number)=>{const a=tr.slice(0,n),c=a[a.length-1];liveTrace3D.value=a;
highlightedAgentSlug.value=c?.kind==="agent"?c.slug:(sl!=="jarvis_core"?sl:null);
highlightedToolSlugs.value=new Set(a.filter((x:any)=>x.kind==="tool").map((x:any)=>String(x.slug||"").toLowerCase().replace(/[^a-z0-9]/g,"")).filter(Boolean));};
run(1);if(tr.length>1)_st=setInterval(()=>{if(++i<=tr.length)run(i);else clearInterval(_st);},600);
scheduleTraceCleanup(Math.max(9500,tr.length*900+5000));
}
let _pipeWs: WebSocket | null = null;
  function connectPipelineSocket(onPartialReply?: (txt: string, agentTitle: string) => void) {
    if (typeof window === 'undefined' || (_pipeWs && _pipeWs.readyState <= 1)) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    _pipeWs = ws;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg?.type !== 'pipeline_update') return;
        if (msg.phase === 'start' && Array.isArray(msg.branches)) {
          lastTelemetry.value = {
            agentName: `Orquestração Multi-Agente (${msg.branches.length} em andamento)`,
            agentSlug: 'fanout_parallel',
            nodeType: 'core',
            success: true,
            executionTimeMs: 0,
            memoryStored: false,
            memoryCount: memoryOrbs.value.length,
            timestamp: new Date().toLocaleTimeString(),
            pipelineBranches: msg.branches,
            executionTrace: msg.branches.map((b: any, i: number) => ({
              step: i + 1, branchId: b.branchId, kind: 'agent', slug: b.agentSlug, name: b.agentName, parentSlug: 'jarvis_core', status: 'ok'
            }))
          };
          liveTrace3D.value = lastTelemetry.value.executionTrace || []; liveMemoryTrace3D.value = (lastTelemetry.value as any)?.memoryTrace || [];
          highlightedStatusColor.value = '#38bdf8';
        } else if (msg.phase === 'branch_done' && msg.branch && lastTelemetry.value?.pipelineBranches) {
          const list = [...lastTelemetry.value.pipelineBranches];
          const idx = list.findIndex((b: any) => b.branchId === msg.branch.branchId || b.agentSlug === msg.branch.agentSlug);
          if (idx >= 0) list[idx] = { ...list[idx], ...msg.branch };
          else list.push(msg.branch);
          lastTelemetry.value = { ...lastTelemetry.value, pipelineBranches: list };
          const allTools = list.flatMap((b: any) => b.executedTools || []).map((t: string) => String(t).toLowerCase().replace(/[^a-z0-9]/g, ''));
          highlightedToolSlugs.value = new Set(allTools);
          const readyLines = list.filter((b: any) => b.status === 'ok' && b.previewText).map((b: any) => `• ${b.agentName}: ${b.previewText}`);
          if (readyLines.length > 0 && onPartialReply) {
            onPartialReply(readyLines.join('\n'), `⚡ Tempo real (${readyLines.length}/${list.length} concluídos)`);
          }
        }
      } catch {}
    };
    ws.onclose = () => { _pipeWs = null; setTimeout(() => connectPipelineSocket(onPartialReply), 4000); };
  }

  function replayLastTrace() {
    const tel = lastTelemetry.value;
    if (!tel || !Array.isArray(tel.executionTrace) || tel.executionTrace.length === 0) return;
    liveTrace3D.value = [...tel.executionTrace]; liveMemoryTrace3D.value = Array.isArray((tel as any)?.memoryTrace) ? [...(tel as any).memoryTrace] : [];
    const tools = tel.executionTrace.filter((s: any) => s.kind === 'tool').map((s: any) => String(s.slug || '').toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
    highlightedToolSlugs.value = new Set(tools);
    highlightedAgentSlug.value = tel.agentSlug !== 'jarvis_core' ? tel.agentSlug : null;
    highlightedStatusColor.value = tel.success ? '#22c55e' : '#ef4444';
    scheduleTraceCleanup(9500);
  }

  // Inicializa ou sincroniza a quantidade de bolinhas azuis com o histórico da sessão
  function syncMemoryOrbsCount(count: number) {
    const total = Math.min(Math.max(count || 8, 6), 65);
    const list: MemoryOrb3D[] = [];
    for (let i = 0; i < total; i++) {
      list.push({
        id: i,
        angle: (i / total) * Math.PI * 2 + (i % 5) * 0.2,
        radius: 90 + (i % 4) * 16,
        yOffset: ((i % 7) - 3) * 14,
        speed: 0.0035 + (i % 4) * 0.0012,
        size: 3.2 + (i % 3) * 1.1,
        isNew: false
      });
    }
    memoryOrbs.value = list;
  }

  // Busca no banco quantas memórias existem na sessão ativa
  async function fetchSessionMemoryOrbs(sessionId: string) {
    try {
      const res = await fetch(`/api/v1/memory/sessions/${encodeURIComponent(sessionId)}`);
      if (!res.ok) {
        syncMemoryOrbsCount(12);
        return;
      }
      const data = await res.json();
      const _cog = normalizeCognitiveList(data);
      if (_cog.length > 0) storedCognitiveMemories.value = _cog;
      const totalMsgs = Array.isArray(data.chatHistory) ? data.chatHistory.length : 12;
      syncMemoryOrbsCount(totalMsgs);
    } catch {
      syncMemoryOrbsCount(12);
    }
  }

  // Faz nascer uma nova bolinha azul brilhante quando o JARVIS grava memória
  function spawnBlueMemoryOrb() {
    const orbId = Date.now();
    memoryOrbs.value.push({
      id: orbId,
      angle: Math.random() * Math.PI * 2,
      radius: 102,
      yOffset: (Math.random() - 0.5) * 45,
      speed: 0.007,
      size: 6.8,
      isNew: true
    });

    setTimeout(() => {
      const target = memoryOrbs.value.find((o) => o.id === orbId);
      if (target) {
        target.isNew = false;
        target.size = 4.0;
        target.speed = 0.004;
      }
    }, 3500);
  }

  // Registra o retorno do webhook/orquestrador, acende o agente acionado e as tools exclusivas
  function registerAgentExecution(apiResponse: any) {
    const payload = apiResponse?.data || apiResponse || {};
    const _memTrace: any[] = Array.isArray(payload?.memoryTrace)
      ? payload.memoryTrace
      : Array.isArray(apiResponse?.memoryTrace)
      ? apiResponse.memoryTrace
      : [];
    liveMemoryTrace3D.value = _memTrace;
    if (_memTrace.length > 0) {
      const writes = _memTrace.filter((m: any) => m && m.action === 'write');
      for (const w of writes) {
        const meta = LAYER_META[w.layer] || LAYER_META.medio_prazo;
        const newItem = {
          id: String(w.id || `w_${Date.now()}`),
          layer: w.layer || 'medio_prazo',
          layerLabel: w.layerLabel || meta.label,
          color: w.color || meta.color,
          title: String(w.title || 'Nova Memória').slice(0, 44),
          content: String(w.content || w.title || 'Memória recém-gravada'),
          agentName: `${w.layerLabel || meta.label} · ${String(w.title || 'Nova Memória').slice(0, 36)}`,
          role: 'Memória Criada',
          prompt: String(w.title || 'Nova Memória'),
          response: String(w.content || w.title || 'Memória recém-gravada'),
          text: String(w.content || w.title || 'Memória recém-gravada'),
          created_at: new Date().toISOString(),
          isNew: true
        };
        storedCognitiveMemories.value = [
          newItem,
          ...storedCognitiveMemories.value.filter((x: any) => x.id !== newItem.id)
        ].slice(0, 1500);
      }
    }
    const slug = payload.agentId || payload.agentSlug || payload.slug || 'jarvis_core';
    const name = payload.agent || payload.agentName || (slug === 'jarvis_core' ? 'JARVIS (Núcleo Central)' : slug);
    const ok = apiResponse?.success !== false && payload.triggeredSuccess !== false;

    // [NOVO] Extrai e normaliza as tools efetivamente chamadas neste ciclo
    const rawTools: string[] = payload.executedTools || apiResponse?.executedTools || [];
    const normalizedTools = rawTools
      .map((t: string) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, ''))
      .filter(Boolean);

    highlightedToolSlugs.value = new Set(normalizedTools);

    const rawTrace = Array.isArray(payload.executionTrace)
      ? payload.executionTrace
      : Array.isArray(apiResponse?.executionTrace)
      ? apiResponse.executionTrace
      : [];
    const fallbackTrace = rawTrace.length > 0
      ? rawTrace
      : (slug && slug !== 'jarvis_core'
          ? [
              { step: 1, kind: 'agent', slug, name, parentSlug: 'jarvis_core', status: ok ? 'ok' : 'error' },
              ...rawTools.map((t: string, idx: number) => ({
                step: idx + 2,
                kind: 'tool',
                slug: t,
                name: t,
                parentSlug: slug,
                status: ok ? 'ok' : 'error'
              }))
            ]
          : []);

    liveTrace3D.value = fallbackTrace;

    lastTelemetry.value = {
      
      agentName: name,
      agentSlug: slug,
      nodeType: payload.nodeType || 'llm',
      success: ok,
      executionTimeMs: Number(payload.executionTimeMs || 0),
      memoryStored: payload.memoryStored !== false,
      memoryCount: Number(payload.memoryCount || memoryOrbs.value.length + 1),
      memoryTrace: _memTrace,
      timestamp: new Date().toLocaleTimeString()
    ,
      executionTrace: fallbackTrace,
      rotaCompleta: payload.rotaCompleta || apiResponse?.rotaCompleta || '',
      pipelineBranches: Array.isArray(payload.pipelineBranches) ? payload.pipelineBranches : (Array.isArray(apiResponse?.pipelineBranches) ? apiResponse.pipelineBranches : [])
    };

    if (payload.memoryStored !== false) {
      spawnBlueMemoryOrb();
    }

    playStepTrace(fallbackTrace,_memTrace,slug,ok);
  }

  // Desenha as bolinhas azuis no Canvas 2D/3D a cada frame
  function drawMemoryOrbsOnCanvas(
    ctx: CanvasRenderingContext2D,
    centerX: number,
    centerY: number,
    rotationY = 0,
    coreRadius = 54
  ) {
    const baseBand = coreRadius * 1.46;

    for (const orb of memoryOrbs.value) {
      orb.angle += orb.speed;
      const effectiveAngle = orb.angle + rotationY * 0.45;
      const bandRadius = baseBand + (orb.id % 3) * 6;

      const x3d = Math.cos(effectiveAngle) * bandRadius;
      const z3d = Math.sin(effectiveAngle) * bandRadius;
      const y3d = (orb.yOffset * 0.45) + Math.sin(orb.angle * 2) * 4;

      const perspective = 560 / (560 + z3d);
      const screenX = centerX + x3d * perspective;
      const screenY = centerY + y3d * perspective;
      const radius = Math.max(1.4, (orb.isNew ? 4.2 : 2.1) * perspective);

      ctx.save();
      ctx.beginPath();
      ctx.arc(screenX, screenY, radius, 0, Math.PI * 2);
      ctx.fillStyle = orb.isNew ? '#67e8f9' : '#38bdf8';
      ctx.shadowColor = orb.isNew ? '#22d3ee' : '#0284c7';
      ctx.shadowBlur = orb.isNew ? 14 : 6;
      ctx.globalAlpha = z3d > 0 ? 0.25 : orb.isNew ? 0.95 : 0.65;
      ctx.fill();
      ctx.restore();
    }
  }

  return {
    memoryOrbs,
    lastTelemetry,
    highlightedAgentSlug,
    highlightedStatusColor,
    highlightedToolSlugs, // Exposto para o Canvas 3D
    fetchSessionMemoryOrbs,
    spawnBlueMemoryOrb,
    registerAgentExecution,
    drawMemoryOrbsOnCanvas,
    showMemories3D,
    storedCognitiveMemories,
    liveMemoryTrace3D,
    replayLastTrace,
    connectPipelineSocket
  };
}
