import { ref, Ref } from 'vue';
import { liveTrace3D, liveMemoryTrace3D, storedCognitiveMemories, showMemories3D } from './useMemoryOrbs';

interface CanvasOptions {
  neuralCanvas: Ref<HTMLCanvasElement | null>;
  dynamicAgents: Ref<any[]>;
  memoryDots: Ref<any[]>;
  getConnectionMeta: (toolId: string) => any;
  getAgentsUsingTool: (toolId: string) => any[];
  drawMemoryOrbsOnCanvas: (ctx: CanvasRenderingContext2D, cx: number, cy: number, rotY: number) => void;
  highlightedAgentSlug: Ref<string | null>;
  highlightedStatusColor: Ref<string>;
  highlightedToolSlugs?: Ref<Set<string>>;
  showAllTools?: Ref<boolean>;
  activeMemoryLayer?: Ref<string>;
  isJarvisAwake: Ref<boolean>;
  isJarvisSpeaking: Ref<boolean>;
  isProcessing: Ref<boolean>;
  onSelectAgent: (agent: any) => void;
  onSelectSubNode: (node: any) => void;
  onSelectMemory: (mem: any) => void;
  onCoreTap: () => void;
}

const EXEC_ACCENTS = ['#38bdf8', '#2dd4bf', '#818cf8', '#60a5fa', '#22d3ee', '#94a3b8'];

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function getAgentMonogram(name?: string): string {
  const clean = String(name || 'AG')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  const stop = new Set(['de', 'da', 'do', 'dos', 'das', 'e', 'o', 'a', 'agente', 'especialista', 'assistente']);
  const words = clean.split(/\s+/).filter(Boolean);
  const meaningful = words.filter((w) => !stop.has(w.toLowerCase()));
  const src = meaningful.length > 0 ? meaningful : words;
  if (src.length >= 2) return (src[0][0] + src[1][0]).toUpperCase();
  return (src[0] || 'AG').slice(0, 2).toUpperCase();
}

export function useNeuralCanvas(opts: CanvasOptions) {
  const rotationY = ref<number>(0);
  const rotationX = ref<number>(0.2);
  const cameraZoom = ref<number>(1.0);

  let targetZoom = 1.0;
  let velY = 0;
  let velX = 0;
  let isDragging = false;
  let dragMoved = false;
  let lastMouseX = 0;
  let lastMouseY = 0;
  let pinchStartDist = 0;
  let pinchStartZoom = 1.0;
  let hoveredAgentId: any = null;
  let selectedMemoryId: string | null = null;
  let camPanX = 0;
  let camPanY = 0;
  let targetPanX = 0;
  let targetPanY = 0;
  let isPanning = false;
  let lastPinchMidX = 0;
  let lastPinchMidY = 0;
  let lastTapTime = 0;
  let prevZoomForWarp = 1.0;
  let returnCoreBeacon: { x: number; y: number; r: number } | null = null;
  let animationFrameId: number | null = null;
  let flyY:number|null=null,flyX:number|null=null,lastFly:string|null=null;

  let renderedAgentsHitbox: Array<{ x: number; y: number; r: number; agent: any }> = [];
  let renderedSubNodesHitbox: Array<{ x: number; y: number; r: number; node: any }> = [];
  let renderedMemoriesHitbox: Array<{ x: number; y: number; r: number; mem: any }> = [];

  const GLOBE_NODES_COUNT = 96;
  const globeNodes: Array<{ x: number; y: number; z: number; phase: number }> = [];
  const goldenRatio = (1 + Math.sqrt(5)) / 2;
  for (let i = 0; i < GLOBE_NODES_COUNT; i++) {
    const theta = (2 * Math.PI * i) / goldenRatio;
    const phi = Math.acos(1 - (2 * (i + 0.5)) / GLOBE_NODES_COUNT);
    globeNodes.push({
      x: Math.sin(phi) * Math.cos(theta),
      y: Math.cos(phi),
      z: Math.sin(phi) * Math.sin(theta),
      phase: (i * 1.37) % (Math.PI * 2)
    });
  }
  const globeEdges: Array<[number, number]> = [];
  for (let i = 0; i < globeNodes.length; i++) {
    for (let j = i + 1; j < globeNodes.length; j++) {
      const a = globeNodes[i];
      const b = globeNodes[j];
      if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.52) globeEdges.push([i, j]);
    }
  }

  // Mantido vazio para neutralizar o ciclo antigo sem afetar o restante do renderFrame
  const starField: Array<{ x: number; y: number; z: number; size: number; alpha: number }> = [];

  const INFINITE_SPAN = 1600;
  const STAR_PALETTE = ['#e0f2fe', '#bae6fd', '#f8fafc', '#93c5fd', '#c4b5fd', '#a5f3fc'];
  const infiniteStars = Array.from({ length: 280 }, (_, i) => {
    const h1 = Math.abs(Math.sin(i * 12.9898 + 1.1) * 43758.5453) % 1;
    const h2 = Math.abs(Math.sin(i * 78.233 + 2.3) * 43758.5453) % 1;
    const h3 = Math.abs(Math.sin(i * 39.425 + 3.7) * 43758.5453) % 1;
    return {
      x: (h1 - 0.5) * INFINITE_SPAN,
      y: (h2 - 0.5) * INFINITE_SPAN,
      z: (h3 - 0.5) * INFINITE_SPAN,
      size: 0.55 + (i % 5) * 0.32,
      alpha: 0.24 + (i % 6) * 0.11,
      parallax: 0.45 + (i % 4) * 0.28,
      twinkleSpeed: 0.9 + (i % 7) * 0.35,
      phase: i * 0.91,
      color: STAR_PALETTE[i % STAR_PALETTE.length]
    };
  });

  const NEBULA_RGB = ['14, 165, 233', '56, 189, 248', '99, 102, 241', '168, 85, 247', '16, 185, 129'];
  const infiniteNebulae = Array.from({ length: 7 }, (_, i) => {
    const h1 = Math.abs(Math.sin(i * 45.12 + 4.1) * 19283.4) % 1;
    const h2 = Math.abs(Math.sin(i * 91.73 + 1.7) * 19283.4) % 1;
    const h3 = Math.abs(Math.sin(i * 23.81 + 6.2) * 19283.4) % 1;
    return {
      x: (h1 - 0.5) * INFINITE_SPAN,
      y: (h2 - 0.5) * INFINITE_SPAN,
      z: (h3 - 0.5) * INFINITE_SPAN,
      r: 240 + (i % 3) * 120,
      alpha: 0.042 + (i % 3) * 0.014,
      rgb: NEBULA_RGB[i % NEBULA_RGB.length]
    };
  });

  function drawInfiniteSpace(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    time: number,
    warpVel: number
  ) {
    const scx = width * 0.5;
    const scy = height * 0.5;
    const span = INFINITE_SPAN;
    const half = span * 0.5;
    const wrap = (v: number) => ((((v + half) % span) + span) % span) - half;

    const cosY = Math.cos(rotationY.value);
    const sinY = Math.sin(rotationY.value);
    const cosX = Math.cos(rotationX.value);
    const sinX = Math.sin(rotationX.value);
    const spaceFov = Math.min(width, height) * 0.95;

    const travelX = -camPanX * 0.85;
    const travelY = -camPanY * 0.85;
    const travelZ = (cameraZoom.value - 1.0) * 520 + time * 12;

    ctx.save();
    for (const neb of infiniteNebulae) {
      const wx = wrap(neb.x - travelX * 0.35);
      const wy = wrap(neb.y - travelY * 0.35);
      const wz = wrap(neb.z - travelZ * 0.28);
      const x1 = wx * cosY - wz * sinY;
      const z1 = wz * cosY + wx * sinY;
      const y2 = wy * cosX - z1 * sinX;
      const z2 = z1 * cosX + wy * sinX;
      const d = spaceFov + z2;
      if (d < 80) continue;
      const sc = spaceFov / d;
      const sx = scx + x1 * sc;
      const sy = scy + y2 * sc;
      const r = neb.r * sc;
      if (sx + r < 0 || sx - r > width || sy + r < 0 || sy - r > height) continue;
      const fog = Math.max(0, Math.min(1, 1 - Math.abs(z2) / (half * 1.15)));
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
      g.addColorStop(0, `rgba(${neb.rgb}, ${(neb.alpha * fog).toFixed(3)})`);
      g.addColorStop(1, `rgba(${neb.rgb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const streak = Math.min(1.6, Math.abs(warpVel) * 0.35);
    for (const st of infiniteStars) {
      const wx = wrap(st.x - travelX * st.parallax);
      const wy = wrap(st.y - travelY * st.parallax);
      const wz = wrap(st.z - travelZ * st.parallax);
      const x1 = wx * cosY - wz * sinY;
      const z1 = wz * cosY + wx * sinY;
      const y2 = wy * cosX - z1 * sinX;
      const z2 = z1 * cosX + wy * sinX;
      const d = spaceFov + z2;
      if (d < 45) continue;
      const sc = spaceFov / d;
      const sx = scx + x1 * sc;
      const sy = scy + y2 * sc;
      if (sx < -24 || sx > width + 24 || sy < -24 || sy > height + 24) continue;

      const edgeFade = Math.max(0, Math.min(1, 1 - Math.abs(z2) / (half * 1.05)));
      const twinkle = 0.72 + 0.28 * Math.sin(time * st.twinkleSpeed + st.phase);
      const alpha = Math.min(0.95, st.alpha * edgeFade * twinkle * Math.min(1.5, sc));
      if (alpha < 0.03) continue;

      const r = Math.max(0.45, Math.min(3.1, st.size * sc));
      if (streak > 0.14 && sc > 0.65) {
        const prevD = d + warpVel * 20;
        if (prevD > 45) {
          const pSc = spaceFov / prevD;
          const px = scx + x1 * pSc;
          const py = scy + y2 * pSc;
          ctx.strokeStyle = st.color;
          ctx.globalAlpha = alpha * 0.85;
          ctx.lineWidth = r * 0.9;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(sx, sy);
          ctx.stroke();
          continue;
        }
      }

      ctx.fillStyle = st.color;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function resetView() {
    targetZoom = 1.0;
    targetPanX = 0;
    targetPanY = 0;
    rotationX.value = 0.2;
    velX = 0;
    velY = 0;
    hoveredAgentId = null;
    selectedMemoryId=null;flyY=null;flyX=null;}

  function project3D(x: number, y: number, z: number, cx: number, cy: number, fov: number) {
    const cosY = Math.cos(rotationY.value);
    const sinY = Math.sin(rotationY.value);
    const x1 = x * cosY - z * sinY;
    const z1 = z * cosY + x * sinY;
    const cosX = Math.cos(rotationX.value);
    const sinX = Math.sin(rotationX.value);
    const y2 = y * cosX - z1 * sinX;
    const z2 = z1 * cosX + y * sinX;
    const rawDepth = fov + z2;
    const depth = Math.max(rawDepth, 75);
    const scale = (fov / depth) * cameraZoom.value;
    return { x: cx + x1 * scale, y: cy + y2 * scale, z: z2, scale, inFront: rawDepth > 38 };
  }

  function stopAnimationLoop() {
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
  }

  function startNeuralCanvasLoop() {
    stopAnimationLoop();
    let time = 0;

    const renderFrame = () => {
      const canvas = opts.neuralCanvas.value;
      if (!canvas) { animationFrameId = requestAnimationFrame(renderFrame); return; }
      const ctx = canvas.getContext('2d');
      if (!ctx) { animationFrameId = requestAnimationFrame(renderFrame); return; }

      const width = window.innerWidth || 360;
      const height = window.innerHeight || 640;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1.0;
      ctx.globalCompositeOperation = 'source-over';

      const isMobile = width < 768;
      camPanX += (targetPanX - camPanX) * 0.14;
      camPanY += (targetPanY - camPanY) * 0.14;
      if (Math.abs(targetPanX) < 0.5 && Math.abs(camPanX) < 0.5) camPanX = 0;
      if (Math.abs(targetPanY) < 0.5 && Math.abs(camPanY) < 0.5) camPanY = 0;
      if (targetZoom === 1.0 && Math.abs(cameraZoom.value - 1.0) < 0.002) cameraZoom.value = 1.0;
      const warpVel = (cameraZoom.value - prevZoomForWarp) * 65;
      prevZoomForWarp = cameraZoom.value;
      const cx = (width * 0.5) + camPanX;
      const cy = (height * (isMobile ? 0.44 : 0.48)) + camPanY;
      const fov = isMobile ? 560 : 720;

      cameraZoom.value += (targetZoom - cameraZoom.value) * 0.14;
      const isAwake = opts.isJarvisAwake.value;
      const isSpeaking = opts.isJarvisSpeaking.value;
      const isProcessing = opts.isProcessing.value;
      const isActiveState = isAwake || isSpeaking || isProcessing;

      time += isActiveState ? 0.032 : 0.013;
      if(isDragging){flyY=null;flyX=null;}else if(flyY!==null){const dy=((flyY-rotationY.value+Math.PI*3)%(Math.PI*2))-Math.PI;rotationY.value+=dy*0.12;if(flyX!==null)rotationX.value+=(flyX-rotationX.value)*0.12;if(Math.abs(dy)<0.012){flyY=null;flyX=null;}}else{rotationY.value+=velY+(isActiveState?0.0042:0.0018);rotationX.value=Math.max(-0.78,Math.min(0.78,rotationX.value+velX));velY*=0.92;velX*=0.9;}

      const primaryRgb = isProcessing ? '245, 158, 11' : isSpeaking ? '45, 212, 191' : isAwake ? '125, 211, 252' : '56, 189, 248';

      const bgGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.max(width, height) * 0.78);
      bgGrad.addColorStop(0, '#091526');
      bgGrad.addColorStop(0.42, '#040912');
      bgGrad.addColorStop(1, '#020408');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      const maxSafeRadius = Math.max(100, Math.min(width * 0.48 - (isMobile ? 16 : 52), height * 0.41 - (isMobile ? 28 : 48)));
      const coreRadius = Math.min(maxSafeRadius * 0.56, isMobile ? 74 : 112);
      const agentOrbitRadius = Math.min(maxSafeRadius * 1.06, isMobile ? 150 : 265);
      const sharedNodeOrbitRadius = Math.min(maxSafeRadius * 1.24, isMobile ? 166 : 318);

      const voicePulse = isSpeaking
        ? 1 + Math.sin(time * 9) * 0.065 + Math.cos(time * 15) * 0.03
        : isProcessing ? 1 + Math.sin(time * 6) * 0.045
        : isAwake ? 1 + Math.sin(time * 4.5) * 0.035
        : 1 + Math.sin(time * 1.8) * 0.014;
      const effectiveCoreR = coreRadius * voicePulse;
      const screenCoreR = effectiveCoreR * cameraZoom.value;

      ctx.save();
      for (const st of starField) {
        const sp = project3D(st.x, st.y, st.z, cx, cy, fov);
        if (sp.x < -10 || sp.x > width + 10 || sp.y < -10 || sp.y > height + 10) continue;
        const fade = Math.max(0.05, Math.min(1, (650 - sp.z) / 1100));
        ctx.fillStyle = `rgba(186, 230, 253, ${(st.alpha * fade).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, st.size * Math.min(1.4, sp.scale), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.075)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let s = 0; s <= 72; s++) {
        const a = (s / 72) * Math.PI * 2;
        const p = project3D(Math.cos(a) * agentOrbitRadius, 0, Math.sin(a) * agentOrbitRadius, cx, cy, fov);
        if (s === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();

      const projGlobe = globeNodes.map((n) => ({
        ...project3D(n.x * effectiveCoreR, n.y * effectiveCoreR, n.z * effectiveCoreR, cx, cy, fov),
        phase: n.phase
      }));

      renderedAgentsHitbox = [];
      renderedSubNodesHitbox = [];
      renderedMemoriesHitbox = [];

      const traceSteps = Array.isArray(liveTrace3D.value) ? liveTrace3D.value : [];
      const memTraceSteps = Array.isArray(liveMemoryTrace3D.value) ? liveMemoryTrace3D.value : [];
      const hasActiveExecution = Boolean(opts.highlightedAgentSlug.value) || traceSteps.length > 0 || memTraceSteps.length > 0;
      const activeToolsSet: Set<string> = opts.highlightedToolSlugs?.value || new Set();
      const normKey3D = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

      const visitedAgentStepMap = new Map<string, number>();
      traceSteps.forEach((st: any) => {
        if (st.kind === 'agent' && st.slug) visitedAgentStepMap.set(normKey3D(st.slug), st.step || 1);
      });

      const agentPositionsMap = new Map<any, { ag: any; proj: { x: number; y: number; z: number; scale: number }; color: string }>();
      const totalAgents = Math.max(opts.dynamicAgents.value.length, 1);
      const latBands = [-0.36, 0.02, 0.38];

      opts.dynamicAgents.value.forEach((ag, idx) => {
        const angle = (idx / totalAgents) * Math.PI * 2 + 0.35;
        const lat = latBands[idx % latBands.length];
        const ringR = agentOrbitRadius * Math.cos(lat * 0.68);
        const yPos = agentOrbitRadius * Math.sin(lat) + Math.sin(idx * 1.7 + time * 0.45) * (isMobile ? 5 : 9);
        const proj = project3D(Math.cos(angle) * ringR, yPos, Math.sin(angle) * ringR, cx, cy, fov);
        agentPositionsMap.set(ag.id,{ag,proj,color:EXEC_ACCENTS[idx%EXEC_ACCENTS.length]});const hl=opts.highlightedAgentSlug.value;if(!hl)lastFly=null;if(hl&&ag.slug===hl&&lastFly!==hl&&!isDragging){lastFly=hl;flyY=-Math.PI*0.5-angle;flyX=Math.max(-0.55,Math.min(0.55,-lat*0.65));targetPanX=0;targetPanY=0;}
      });

      const sortedAgents = Array.from(agentPositionsMap.values()).sort((a, b) => b.proj.z - a.proj.z);
      const backAgents = sortedAgents.filter((a) => a.proj.z >= 0);
      const frontAgents = sortedAgents.filter((a) => a.proj.z < 0);

      drawInfiniteSpace(ctx, width, height, time, warpVel);

      const LAYER_RING: Record<string, { color: string; label: string; minR: number; maxR: number }> = {
        curto_prazo: { color: '#38bdf8', label: 'Curto Prazo', minR: 165, maxR: 295 },
        conduta: { color: '#eab308', label: 'Conduta', minR: 195, maxR: 335 },
        medio_prazo: { color: '#f59e0b', label: 'Médio Prazo', minR: 235, maxR: 430 },
        grafo: { color: '#a855f7', label: 'Grafo', minR: 280, maxR: 540 },
        longo_prazo: { color: '#10b981', label: 'Longo Prazo', minR: 320, maxR: 650 }
      };

      const hashSeed = (str: string) => {
        let h = 2166136261;
        for (let k = 0; k < str.length; k++) {
          h ^= str.charCodeAt(k);
          h = Math.imul(h, 16777619);
        }
        return (h >>> 0) / 4294967295;
      };

      const cogList = storedCognitiveMemories.value || [];
      const dotList = (opts.memoryDots.value || []).map((m: any, i: number) => ({
        ...m,
        id: m.id || `dot_${i}`,
        layer: m.layer || 'curto_prazo',
        color: m.color || '#38bdf8',
        layerLabel: m.layerLabel || 'Curto Prazo',
        title: String(m.title || m.prompt || m.content || 'Memória').slice(0, 38)
      }));

      const mergedMems: any[] = [];
      const existingIds = new Set<string>();
      const addMemUnique = (m: any) => {
        if (!m) return;
        const mid = String(m.id || `m_${mergedMems.length}`);
        if (existingIds.has(mid)) return;
        existingIds.add(mid);
        mergedMems.push({ ...m, id: mid });
      };

      for (const mt of memTraceSteps) {
        addMemUnique({
          ...mt,
          id: String(mt.id || `mt_${mt.layer}_${mt.title}`),
          agentName: `${mt.layerLabel || 'Memória'} · ${mt.title || ''}`,
          role: mt.action === 'write' ? 'Memória Criada' : mt.layerLabel || 'Memória Acessada',
          content: mt.content || mt.title || 'Memória',
          isNew: mt.action === 'write'
        });
      }
      cogList.forEach(addMemUnique);
      dotList.forEach(addMemUnique);

      const activeMemIds = new Set(memTraceSteps.map((m: any) => String(m.id || '')));
      const memPosMap = new Map<string, { x: number; y: number; z: number; color: string; mem: any }>();
      const goldenAngle = 2.399963229728653;
      const radialScale = isMobile ? 0.86 : 1.15;

      const memItems = mergedMems.map((mem: any, i: number, arr: any[]) => {
        const cfg = LAYER_RING[mem.layer] || LAYER_RING.curto_prazo;
        const s1 = hashSeed(String(mem.id) + '_a');
        const s2 = hashSeed(String(mem.id) + '_r');
        const u = (i + 0.5) / Math.max(arr.length, 1);
        const phi = Math.acos(1 - 2 * u);
        const theta = i * goldenAngle + s1 * 1.8 + time * 0.025;
        const rad = (cfg.minR + s2 * (cfg.maxR - cfg.minR)) * radialScale;

        const mx = Math.sin(phi) * Math.cos(theta) * rad;
        const my = Math.cos(phi) * rad * 0.86 + Math.sin(time * 0.55 + i) * 3.0;
        const mz = Math.sin(phi) * Math.sin(theta) * rad;
        const proj = project3D(mx, my, mz, cx, cy, fov);
        const color = mem.color || cfg.color;
        if ((proj as any).inFront !== false) {
          memPosMap.set(String(mem.id), { x: proj.x, y: proj.y, z: proj.z, color, mem });
        }
        return { mem, proj, idx: i, color };
      }).sort((a, b) => b.proj.z - a.proj.z);

      const drawMemorySparks = (list: typeof memItems) => {
        if (!showMemories3D.value && memTraceSteps.length === 0 && !selectedMemoryId) return;
        const linkStride = Math.max(1, Math.ceil(memItems.length / 95));
        let proximityLabelsDrawn = 0;
        ctx.save();

        // 1. Filamentos sinápticos 3D ligando memórias ao núcleo e a vizinhas próximas
        for (let idx = 0; idx < list.length; idx++) {
          const item = list[idx];
          if ((item.proj as any).inFront === false) continue;
          const mid = String(item.mem.id);
          const isTouched = activeMemIds.has(mid);
          const isSelectedMem = selectedMemoryId === mid;
          const _ok=(opts.activeMemoryLayer?.value||"all")==="all"||item.mem.layer===opts.activeMemoryLayer?.value;if((!showMemories3D.value||!_ok)&&!isTouched&&!isSelectedMem)continue;

          const onScreen = item.proj.x >= -80 && item.proj.x <= width + 80 && item.proj.y >= -80 && item.proj.y <= height + 80;
          if (!onScreen && !isTouched && !isSelectedMem) continue;

          if (isSelectedMem) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = item.color;
            ctx.lineWidth = 2.0;
            ctx.globalAlpha = 0.88;
            ctx.shadowColor = item.color;
            ctx.shadowBlur = 12;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.quadraticCurveTo((cx + item.proj.x) * 0.5, (cy + item.proj.y) * 0.5 - 24, item.proj.x, item.proj.y);
            ctx.stroke();
            ctx.restore();
          } else if (item.idx % linkStride === 0 && !hasActiveExecution) {
            ctx.strokeStyle = item.color;
            ctx.lineWidth = 0.5;
            ctx.globalAlpha = 0.095;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(item.proj.x, item.proj.y);
            ctx.stroke();
          }

          if (idx > 0 && !hasActiveExecution && onScreen) {
            const prev = list[idx - 1];
            if (prev.mem.layer === item.mem.layer && (prev.proj as any).inFront !== false) {
              const dN = Math.hypot(prev.proj.x - item.proj.x, prev.proj.y - item.proj.y);
              const maxLinkD = (isMobile ? 90 : 130) * Math.min(1.6, Math.max(0.6, cameraZoom.value));
              if (dN < maxLinkD) {
                ctx.strokeStyle = item.color;
                ctx.lineWidth = 0.5;
                ctx.globalAlpha = 0.16 * (1 - dN / maxLinkD);
                ctx.beginPath();
                ctx.moveTo(prev.proj.x, prev.proj.y);
                ctx.lineTo(item.proj.x, item.proj.y);
                ctx.stroke();
              }
            }
          }
        }

        // 2. Pontos luminosos volumétricos das memórias + etiquetas automáticas por proximidade
        for (const item of list) {
          if ((item.proj as any).inFront === false) continue;
          const mid = String(item.mem.id);
          const isTouched = activeMemIds.has(mid);
          const isSelectedMem = selectedMemoryId === mid;
          const _ok=(opts.activeMemoryLayer?.value||"all")==="all"||item.mem.layer===opts.activeMemoryLayer?.value;if((!showMemories3D.value||!_ok)&&!isTouched&&!isSelectedMem)continue;

          if (item.proj.x < -30 || item.proj.x > width + 30 || item.proj.y < -30 || item.proj.y > height + 30) continue;

          const depthFog = Math.max(0.22, Math.min(1.0, (fov * 1.25 - item.proj.z) / (fov * 1.9)));
          const baseR = (isTouched || isSelectedMem) ? 4.2 : item.mem.isNew ? 3.4 : 2.15;
          const rDot = Math.max(1.0, Math.min(9.0, baseR * Math.min(2.2, Math.max(0.5, item.proj.scale))));

          if (isTouched || isSelectedMem || item.mem.isNew) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = item.color;
            ctx.globalAlpha = 0.72;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(item.proj.x, item.proj.y, rDot + 4.5 + Math.sin(time * 6 + item.idx) * 2.0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          ctx.globalAlpha = (isTouched || isSelectedMem) ? 1.0 : (hasActiveExecution ? 0.28 : 0.88) * depthFog * (0.72 + 0.28 * Math.sin(time * 2.0 + item.idx));
          ctx.fillStyle = item.color;
          if (isTouched || isSelectedMem || item.mem.isNew) {
            ctx.shadowColor = item.color;
            ctx.shadowBlur = 12;
          }
          ctx.beginPath();
          ctx.arc(item.proj.x, item.proj.y, rDot, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;

          // Ao mergulhar na galáxia (zoom/aproximação), revela o título das memórias mais próximas
          const showProxLabel =
            !isTouched &&
            (isSelectedMem ||
              (cameraZoom.value > 1.55 &&
                item.proj.scale > 1.65 &&
                proximityLabelsDrawn < 6 &&
                item.proj.x > 48 &&
                item.proj.x < width - 48 &&
                item.proj.y > 90 &&
                item.proj.y < height - 110));
          if (showProxLabel) {
            proximityLabelsDrawn++;
            const lbl = String(item.mem.title || item.mem.layerLabel || 'Memória').slice(0, 22);
            ctx.save();
            ctx.globalAlpha = isSelectedMem ? 0.96 : 0.78;
            ctx.font = `500 ${isMobile ? 8.5 : 9.5}px ui-sans-serif, system-ui, sans-serif`;
            const tw = ctx.measureText(lbl).width + 10;
            const th = 14;
            const ly = item.proj.y - rDot - 11;
            ctx.fillStyle = 'rgba(2, 8, 20, 0.82)';
            ctx.strokeStyle = item.color;
            ctx.lineWidth = 0.8;
            drawRoundedRect(ctx, item.proj.x - tw / 2, ly - th / 2, tw, th, th / 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#e2e8f0';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(lbl, item.proj.x, ly + 0.5);
            ctx.restore();
          }

          renderedMemoriesHitbox.push({ x: item.proj.x, y: item.proj.y, r: Math.max(10, rDot + 7), mem: item.mem });
        }
        ctx.restore();
      };

      const drawGeodesicHemisphere = (isFront: boolean) => {
        ctx.save();
        if (isFront) ctx.globalCompositeOperation = 'lighter';
        for (const [i, j] of globeEdges) {
          const p1 = projGlobe[i];
          const p2 = projGlobe[j];
          const avgZ = (p1.z + p2.z) * 0.5;
          if (isFront ? avgZ >= 0 : avgZ < 0) continue;
          const depth = Math.max(0.08, Math.min(1, (effectiveCoreR - avgZ) / (effectiveCoreR * 2)));
          ctx.strokeStyle = `rgba(${primaryRgb}, ${(isFront ? depth * 0.46 : depth * 0.14).toFixed(3)})`;
          ctx.lineWidth = isFront ? 0.65 + depth * 0.65 : 0.55;
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
        for (const pt of projGlobe) {
          if (isFront ? pt.z >= 0 : pt.z < 0) continue;
          const depth = Math.max(0.1, Math.min(1, (effectiveCoreR - pt.z) / (effectiveCoreR * 2)));
          const sz = (isFront ? 0.95 + depth * 1.2 : 0.7) * cameraZoom.value;
          const pulse = 0.65 + 0.35 * Math.sin(time * 2.6 + pt.phase);
          ctx.fillStyle = isFront && depth > 0.72 ? `rgba(240, 249, 255, ${(0.88 * pulse).toFixed(3)})` : `rgba(${primaryRgb}, ${(depth * 0.68 * pulse).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, sz, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      };

      const drawGyroRings = (isFront: boolean) => {
        const rings = [
          { tiltX: 0.58, tiltZ: 0.25, rMult: 1.24, speed: 0.45, ticks: true, alpha: 0.52 },
          { tiltX: -0.48, tiltZ: -0.42, rMult: 1.38, speed: -0.32, ticks: false, alpha: 0.34 },
          { tiltX: 0.14, tiltZ: 0.82, rMult: 1.14, speed: 0.72, ticks: false, alpha: 0.4 }
        ];
        rings.forEach((rg, rIdx) => {
          const r = effectiveCoreR * rg.rMult;
          const segs = 60;
          ctx.save();
          ctx.lineWidth = rIdx === 0 ? 1.2 : 0.85;
          for (let s = 0; s < segs; s++) {
            const a1 = (s / segs) * Math.PI * 2 + time * rg.speed;
            const a2 = ((s + 1) / segs) * Math.PI * 2 + time * rg.speed;
            const p1 = project3D(Math.cos(a1) * r, Math.sin(a1) * r * Math.sin(rg.tiltX), Math.sin(a1) * r * Math.cos(rg.tiltZ), cx, cy, fov);
            const p2 = project3D(Math.cos(a2) * r, Math.sin(a2) * r * Math.sin(rg.tiltX), Math.sin(a2) * r * Math.cos(rg.tiltZ), cx, cy, fov);
            const avgZ = (p1.z + p2.z) * 0.5;
            if (isFront ? avgZ >= 0 : avgZ < 0) continue;
            if (rIdx === 1 && s % 15 > 10) continue;
            const depth = Math.max(0.15, Math.min(1, (r - avgZ) / (r * 2)));
            ctx.strokeStyle = `rgba(${primaryRgb}, ${(rg.alpha * depth * (isActiveState ? 1.35 : 0.95)).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
            if (rg.ticks && isFront && s % 3 === 0) {
              const pOut = project3D(Math.cos(a1) * (r * 1.055), Math.sin(a1) * (r * 1.055) * Math.sin(rg.tiltX), Math.sin(a1) * (r * 1.055) * Math.cos(rg.tiltZ), cx, cy, fov);
              ctx.beginPath();
              ctx.moveTo(p1.x, p1.y);
              ctx.lineTo(pOut.x, pOut.y);
              ctx.stroke();
            }
          }
          ctx.restore();
        });
      };

      drawMemorySparks(memItems.filter((m) => m.proj.z >= 0));
      drawGyroRings(false);

      sortedAgents.forEach(({ ag, proj: agProj, color }, index) => {
        const isAgentActive = opts.highlightedAgentSlug.value === ag.slug || visitedAgentStepMap.has(normKey3D(ag.slug));
        const isHovered = hoveredAgentId === ag.id;
        const depthRatio = Math.max(0.18, Math.min(1, (agentOrbitRadius - agProj.z) / (agentOrbitRadius * 2)));
        const beamColor = isAgentActive ? (opts.highlightedStatusColor.value || '#10b981') : isHovered ? '#7dd3fc' : color;

        ctx.save();
        if (isAgentActive) ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = beamColor;
        ctx.lineWidth = isAgentActive ? 2.4 : isHovered ? 1.5 : 0.75 * depthRatio;
        ctx.globalAlpha = isAgentActive ? 0.92 : isHovered ? 0.65 : hasActiveExecution ? 0.05 : 0.16 * depthRatio;
        if (isAgentActive) { ctx.shadowColor = beamColor; ctx.shadowBlur = 16; }
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        const ctrlX = (cx + agProj.x) * 0.5;
        const ctrlY = (cy + agProj.y) * 0.5 - (isAgentActive ? 24 : 12);
        ctx.quadraticCurveTo(ctrlX, ctrlY, agProj.x, agProj.y);
        ctx.stroke();
        ctx.restore();

        if (isAgentActive || isHovered || (!hasActiveExecution && depthRatio > 0.68)) {
          const count = isAgentActive ? 3 : 1;
          for (let d = 0; d < count; d++) {
            const t = (time * (isAgentActive ? 0.52 : 0.12) + d / count + index * 0.19) % 1;
            const invT = 1 - t;
            const mx = invT * invT * cx + 2 * invT * t * ctrlX + t * t * agProj.x;
            const my = invT * invT * cy + 2 * invT * t * ctrlY + t * t * agProj.y;
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = isAgentActive ? 0.95 : 0.45 * depthRatio;
            ctx.fillStyle = isAgentActive ? '#ffffff' : beamColor;
            ctx.beginPath();
            ctx.arc(mx, my, isAgentActive ? 3.2 : 1.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
      });

      const visibleLabelIds = new Set<any>();
      const occupiedBoxes: Array<{ x: number; y: number }> = [];
      [...sortedAgents].reverse().forEach(({ ag, proj }) => {
        const isTarget = opts.highlightedAgentSlug.value === ag.slug || visitedAgentStepMap.has(normKey3D(ag.slug)) || hoveredAgentId === ag.id;
        if (isTarget) { visibleLabelIds.add(ag.id); occupiedBoxes.push({ x: proj.x, y: proj.y }); return; }
        if (hasActiveExecution || visibleLabelIds.size >= (isMobile ? 4 : 6) || proj.z > agentOrbitRadius * 0.12) return;
        const overlaps = occupiedBoxes.some((b) => Math.abs(b.x - proj.x) < (isMobile ? 96 : 132) && Math.abs(b.y - proj.y) < 38);
        if (!overlaps) { visibleLabelIds.add(ag.id); occupiedBoxes.push({ x: proj.x, y: proj.y }); }
      });

      const drawAgentList = (list: typeof sortedAgents) => {
        list.forEach(({ ag, proj, color }) => {
          const stepNum = visitedAgentStepMap.get(normKey3D(ag.slug));
          const isHighlighted = opts.highlightedAgentSlug.value === ag.slug || Boolean(stepNum);
          const isHovered = hoveredAgentId === ag.id;
          const statusColor = opts.highlightedStatusColor.value || '#10b981';
          const depthRatio = Math.max(0.24, Math.min(1, (agentOrbitRadius - proj.z) / (agentOrbitRadius * 2)));
          const baseOrbR=(isMobile?10.5:13.5)*(0.78+depthRatio*0.24)*Math.max(0.55,Math.min(2.2,proj.scale));
          const orbR = isHighlighted ? baseOrbR * 1.24 + Math.sin(time * 7) * 1.2 : isHovered ? baseOrbR * 1.12 : baseOrbR;
          const accent = isHighlighted ? statusColor : color;

          if (isHighlighted) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = statusColor;
            ctx.globalAlpha = 0.65;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(proj.x, proj.y, orbR + 7 + Math.sin(time * 5.5) * 3.5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          ctx.save();
          ctx.globalAlpha = isHighlighted || isHovered ? 1.0 : hasActiveExecution ? 0.16 : 0.3 + depthRatio * 0.7;

          const sphereG = ctx.createRadialGradient(proj.x - orbR * 0.34, proj.y - orbR * 0.36, 1, proj.x, proj.y, orbR);
          if (isHighlighted) {
            sphereG.addColorStop(0, '#ecfeff');
            sphereG.addColorStop(0.35, statusColor);
            sphereG.addColorStop(1, 'rgba(6, 46, 38, 0.95)');
          } else {
            sphereG.addColorStop(0, 'rgba(51, 65, 85, 0.75)');
            sphereG.addColorStop(0.55, 'rgba(11, 19, 36, 0.94)');
            sphereG.addColorStop(1, 'rgba(4, 9, 20, 0.98)');
          }
          ctx.fillStyle = sphereG;
          ctx.beginPath();
          ctx.arc(proj.x, proj.y, orbR, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = isHighlighted ? '#e2e8f0' : accent;
          ctx.lineWidth = isHighlighted ? 1.8 : 1.05;
          ctx.stroke();

          ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
          ctx.beginPath();
          ctx.ellipse(proj.x - orbR * 0.26, proj.y - orbR * 0.32, orbR * 0.3, orbR * 0.14, -0.5, 0, Math.PI * 2);
          ctx.fill();

          const tCount = Math.min((ag.tools || []).length, 6);
          if (tCount > 0 && (isHighlighted || isHovered || depthRatio > 0.5)) {
            for (let k = 0; k < tCount; k++) {
              const ka = -Math.PI * 0.5 + (k / Math.max(tCount, 1)) * Math.PI * 2 + time * 0.4;
              ctx.fillStyle = isHighlighted ? '#fbbf24' : 'rgba(148, 163, 184, 0.65)';
              ctx.beginPath();
              ctx.arc(proj.x + Math.cos(ka) * (orbR + 4.2), proj.y + Math.sin(ka) * (orbR + 4.2), 1.35, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          ctx.font = `600 ${Math.round(orbR * 0.62)}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isHighlighted ? '#04120e' : '#e2e8f0';
          ctx.fillText(getAgentMonogram(ag.name), proj.x, proj.y + 0.5);

          if (stepNum) {
            ctx.fillStyle = '#10b981';
            ctx.beginPath();
            ctx.arc(proj.x - orbR * 0.78, proj.y - orbR * 0.78, isMobile ? 6.8 : 7.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#022c22';
            ctx.font = `700 ${isMobile ? 7.5 : 8.5}px ui-monospace, monospace`;
            ctx.fillText(String(stepNum), proj.x - orbR * 0.78, proj.y - orbR * 0.78 + 0.5);
          }

          if (visibleLabelIds.has(ag.id)) {
            const rawName = String(ag.name || 'Agente').trim();
            const cleanName = rawName.length > 19 ? rawName.slice(0, 17) + '…' : rawName;
            ctx.font = `${isHighlighted ? '600' : '500'} ${isMobile ? 9 : 10}px ui-sans-serif, system-ui, sans-serif`;
            const pillW = ctx.measureText(cleanName).width + 16;
            const pillH = isMobile ? 16 : 18;
            const pillY = proj.y + orbR + (isMobile ? 13 : 16);
            ctx.fillStyle = isHighlighted ? 'rgba(6, 56, 44, 0.88)' : 'rgba(6, 11, 23, 0.82)';
            ctx.strokeStyle = isHighlighted ? statusColor : 'rgba(148, 163, 184, 0.18)';
            ctx.lineWidth = 0.9;
            drawRoundedRect(ctx, proj.x - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = isHighlighted ? '#f0fdf4' : '#cbd5e1';
            ctx.fillText(cleanName, proj.x, pillY + 0.5);
          }
          ctx.restore();
          renderedAgentsHitbox.push({ x: proj.x, y: proj.y, r: orbR + 7, agent: ag });
        });
      };

      drawAgentList(backAgents);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const outerHalo = ctx.createRadialGradient(cx, cy, screenCoreR * 0.12, cx, cy, screenCoreR * 2.1);
      outerHalo.addColorStop(0, `rgba(${primaryRgb}, ${isActiveState ? 0.34 : 0.18})`);
      outerHalo.addColorStop(0.45, `rgba(${primaryRgb}, ${isActiveState ? 0.11 : 0.05})`);
      outerHalo.addColorStop(1, 'rgba(2, 6, 23, 0)');
      ctx.fillStyle = outerHalo;
      ctx.beginPath();
      ctx.arc(cx, cy, screenCoreR * 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      drawGeodesicHemisphere(false);

      ctx.save();
      const bodyGrad = ctx.createRadialGradient(cx - screenCoreR * 0.32, cy - screenCoreR * 0.34, screenCoreR * 0.05, cx, cy, screenCoreR);
      bodyGrad.addColorStop(0, 'rgba(224, 242, 254, 0.24)');
      bodyGrad.addColorStop(0.32, `rgba(${primaryRgb}, 0.14)`);
      bodyGrad.addColorStop(0.76, 'rgba(4, 18, 38, 0.58)');
      bodyGrad.addColorStop(0.95, `rgba(${primaryRgb}, 0.38)`);
      bodyGrad.addColorStop(1, `rgba(224, 242, 254, ${isActiveState ? 0.72 : 0.48})`);
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, screenCoreR, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      const plasmaR = screenCoreR * (isActiveState ? 0.52 : 0.38);
      const plasmaGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, plasmaR);
      plasmaGrad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      plasmaGrad.addColorStop(0.32, `rgba(${primaryRgb}, 0.65)`);
      plasmaGrad.addColorStop(1, 'rgba(2, 132, 199, 0)');
      ctx.fillStyle = plasmaGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, plasmaR, 0, Math.PI * 2);
      ctx.fill();

      if (isActiveState) {
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let i = 0; i <= 72; i++) {
          const a = (i / 72) * Math.PI * 2;
          const amp = (isSpeaking ? 6.5 : 3.5) * Math.sin(a * 6 + time * 10) * Math.cos(a * 3 - time * 6);
          const rr = screenCoreR * 1.07 + amp;
          if (i === 0) ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
          else ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
        }
        ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();

      drawGeodesicHemisphere(true);
      drawGyroRings(true);

      const toolPositionsMap3D = new Map<string, { x: number; y: number; z: number }>();
      const uniqueToolIds = Array.from(
        new Set(opts.dynamicAgents.value.flatMap((ag) => ag.tools || []).map((t: string) => String(t).toLowerCase()))
      );
      const expandAllTools = Boolean(opts.showAllTools?.value);

      uniqueToolIds.forEach((toolId, tIdx) => {
        const meta = opts.getConnectionMeta(toolId);
        const angle = (tIdx / Math.max(uniqueToolIds.length, 1)) * Math.PI * 2 + 0.85;
        const tProj = project3D(Math.cos(angle) * sharedNodeOrbitRadius, Math.sin(tIdx * 1.7) * (isMobile ? 28 : 48), Math.sin(angle) * sharedNodeOrbitRadius, cx, cy, fov);
        const normTool = normKey3D(toolId);
        toolPositionsMap3D.set(normTool, tProj);

        const agentsUsingThis = opts.getAgentsUsingTool(toolId);
        const isToolUsedNow = activeToolsSet.has(normTool);
        const isConnectedToActiveAgent = agentsUsingThis.some((cAg) => cAg.slug === opts.highlightedAgentSlug.value || visitedAgentStepMap.has(normKey3D(cAg.slug)));
        const isConnectedToHovered = hoveredAgentId !== null && agentsUsingThis.some((cAg) => cAg.id === hoveredAgentId);
        const isToolHighlighted = isToolUsedNow || (isConnectedToActiveAgent && activeToolsSet.size === 0) || isConnectedToHovered;
        if (!expandAllTools && !isToolHighlighted) return;

        const depthRatio = Math.max(0.25, Math.min(1, (sharedNodeOrbitRadius - tProj.z) / (sharedNodeOrbitRadius * 2)));
        const nodeR=(isMobile?8.5:10)*(0.82+depthRatio*0.22)*Math.max(0.55,Math.min(2.1,(tProj as any).scale||cameraZoom.value));

        agentsUsingThis.forEach((cAg) => {
          const agEntry = agentPositionsMap.get(cAg.id);
          if (!agEntry) return;
          const isLineActive = (cAg.slug === opts.highlightedAgentSlug.value || visitedAgentStepMap.has(normKey3D(cAg.slug)) || cAg.id === hoveredAgentId) && isToolHighlighted;
          if (!expandAllTools && !isLineActive) return;
          ctx.save();
          ctx.globalAlpha = isLineActive ? 0.88 : 0.14 * depthRatio;
          ctx.strokeStyle = isLineActive ? '#fbbf24' : 'rgba(148, 163, 184, 0.5)';
          ctx.lineWidth = isLineActive ? 1.8 : 0.7;
          ctx.beginPath();
          ctx.moveTo(agEntry.proj.x, agEntry.proj.y);
          ctx.lineTo(tProj.x, tProj.y);
          ctx.stroke();
          ctx.restore();
        });

        ctx.save();
        ctx.globalAlpha = isToolHighlighted ? 0.98 : 0.48 * depthRatio;
        ctx.fillStyle = isToolHighlighted ? 'rgba(69, 26, 3, 0.92)' : 'rgba(8, 15, 30, 0.88)';
        ctx.strokeStyle = isToolHighlighted ? '#fbbf24' : 'rgba(100, 116, 139, 0.45)';
        ctx.lineWidth = isToolHighlighted ? 1.6 : 0.85;
        if (isToolHighlighted) { ctx.shadowColor = '#fbbf24'; ctx.shadowBlur = 12; }
        ctx.beginPath();
        ctx.arc(tProj.x, tProj.y, nodeR * (isToolHighlighted ? 1.18 : 1), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;

        ctx.font = `600 ${isMobile ? 6.8 : 7.8}px ui-monospace, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isToolHighlighted ? '#fef3c7' : '#cbd5e1';
        ctx.fillText(getAgentMonogram(meta.label || toolId), tProj.x, tProj.y + 0.5);

        if (isToolHighlighted) {
          const tName = String(meta.label || toolId).slice(0, 18);
          ctx.font = `500 ${isMobile ? 8 : 9}px ui-sans-serif, system-ui, sans-serif`;
          const pw = ctx.measureText(tName).width + 12;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
          ctx.lineWidth = 0.8;
          drawRoundedRect(ctx, tProj.x - pw / 2, tProj.y + nodeR + 4, pw, 14, 7);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fde68a';
          ctx.fillText(tName, tProj.x, tProj.y + nodeR + 11.5);
        }
        ctx.restore();
        renderedSubNodesHitbox.push({ x: tProj.x, y: tProj.y, r: nodeR + 6, node: { ...meta, toolId } });
      });

      if (traceSteps.length > 0) {
        const resolveNodeCoords = (stepItem: any) => {
          if (!stepItem) return { x: cx, y: cy };
          const tNorm = normKey3D(stepItem.slug);
          const nNorm = normKey3D(stepItem.name || '');
          if (stepItem.kind === 'agent') {
            for (const { ag, proj } of agentPositionsMap.values()) {
              const sN = normKey3D(ag.slug);
              const nN = normKey3D(ag.name);
              if (sN === tNorm || nN === tNorm || (nNorm && nN === nNorm) || (sN.length >= 4 && tNorm.includes(sN))) return { x: proj.x, y: proj.y };
            }
          } else {
            for (const [k, pos] of toolPositionsMap3D.entries()) {
              if (k === tNorm || k.includes(tNorm) || tNorm.includes(k)) return { x: pos.x, y: pos.y };
            }
          }
          return null;
        };

        for (let i = 0; i < traceSteps.length; i++) {
          const currStep = traceSteps[i];
          const prevStep = i > 0 ? traceSteps[i - 1] : null;
          const fromPt = prevStep ? (resolveNodeCoords(prevStep) || { x: cx, y: cy }) : { x: cx, y: cy };
          const toPt = resolveNodeCoords(currStep);
          if (!toPt) continue;
          const segColor = currStep.status === 'error' ? '#ef4444' : currStep.kind === 'tool' ? '#fbbf24' : '#34d399';
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.strokeStyle = segColor;
          ctx.lineWidth = 2.2;
          ctx.globalAlpha = 0.9;
          ctx.shadowColor = segColor;
          ctx.shadowBlur = 14;
          ctx.beginPath();
          ctx.moveTo(fromPt.x, fromPt.y);
          ctx.lineTo(toPt.x, toPt.y);
          ctx.stroke();

          const midX = (fromPt.x + toPt.x) * 0.5;
          const midY = (fromPt.y + toPt.y) * 0.5;
          const ang = Math.atan2(toPt.y - fromPt.y, toPt.x - fromPt.x);
          ctx.fillStyle = segColor;
          ctx.beginPath();
          ctx.moveTo(midX + Math.cos(ang) * 6.5, midY + Math.sin(ang) * 6.5);
          ctx.lineTo(midX + Math.cos(ang + 2.55) * 6.5, midY + Math.sin(ang + 2.55) * 6.5);
          ctx.lineTo(midX + Math.cos(ang - 2.55) * 6.5, midY + Math.sin(ang - 2.55) * 6.5);
          ctx.closePath();
          ctx.fill();

          const travelT = (time * 1.25 + i * 0.25) % 1;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(fromPt.x + (toPt.x - fromPt.x) * travelT, fromPt.y + (toPt.y - fromPt.y) * travelT, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      if (memTraceSteps.length > 0) {
        memTraceSteps.forEach((mStep: any, idx: number) => {
          const mid = String(mStep.id || '');
          let pos = memPosMap.get(mid);
          if (!pos) {
            for (const val of memPosMap.values()) {
              if (val.mem?.layer === mStep.layer) { pos = val; break; }
            }
          }
          if (!pos) return;

          const isWrite = mStep.action === 'write';
          const fromPt = isWrite ? { x: cx, y: cy } : { x: pos.x, y: pos.y };
          const toPt = isWrite ? { x: pos.x, y: pos.y } : { x: cx, y: cy };
          const beamColor = mStep.status === 'error' ? '#ef4444' : (mStep.color || pos.color || '#38bdf8');
          const ctrlX = (fromPt.x + toPt.x) * 0.5 + (idx % 2 === 0 ? 18 : -18);
          const ctrlY = (fromPt.y + toPt.y) * 0.5 - 22;

          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.strokeStyle = beamColor;
          ctx.lineWidth = 2.2;
          ctx.globalAlpha = 0.92;
          ctx.shadowColor = beamColor;
          ctx.shadowBlur = 14;
          ctx.beginPath();
          ctx.moveTo(fromPt.x, fromPt.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, toPt.x, toPt.y);
          ctx.stroke();

          // Seta direcional no ponto médio da curva Bézier
          const midX = 0.25 * fromPt.x + 0.5 * ctrlX + 0.25 * toPt.x;
          const midY = 0.25 * fromPt.y + 0.5 * ctrlY + 0.25 * toPt.y;
          const ang = Math.atan2(toPt.y - fromPt.y, toPt.x - fromPt.x);
          ctx.fillStyle = beamColor;
          ctx.beginPath();
          ctx.moveTo(midX + Math.cos(ang) * 6.5, midY + Math.sin(ang) * 6.5);
          ctx.lineTo(midX + Math.cos(ang + 2.55) * 6.5, midY + Math.sin(ang + 2.55) * 6.5);
          ctx.lineTo(midX + Math.cos(ang - 2.55) * 6.5, midY + Math.sin(ang - 2.55) * 6.5);
          ctx.closePath();
          ctx.fill();

          // Fótons viajando no sentido real (Leitura: Memória -> JARVIS | Escrita: JARVIS -> Memória)
          for (let k = 0; k < 2; k++) {
            const t = (time * 1.1 + idx * 0.21 + k * 0.5) % 1;
            const inv = 1 - t;
            const px = inv * inv * fromPt.x + 2 * inv * t * ctrlX + t * t * toPt.x;
            const py = inv * inv * fromPt.y + 2 * inv * t * ctrlY + t * t * toPt.y;
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(px, py, 3.0, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();

          // Etiqueta compacta junto ao nó de memória acessado/criado
          const prefix = isWrite ? '💾 +' : '📖 ';
          const label = `${prefix}${String(mStep.title || mStep.layerLabel || 'Memória').slice(0, 22)}`;
          ctx.save();
          ctx.font = `600 ${isMobile ? 8.5 : 9.5}px ui-sans-serif, system-ui, sans-serif`;
          const pw = ctx.measureText(label).width + 14;
          const ph = isMobile ? 15 : 17;
          const ly = pos.y - 16;
          ctx.fillStyle = 'rgba(4, 10, 22, 0.9)';
          ctx.strokeStyle = beamColor;
          ctx.lineWidth = 1;
          drawRoundedRect(ctx, pos.x - pw / 2, ly - ph / 2, pw, ph, ph / 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pos.x, ly + 0.5);
          ctx.restore();
        });
      }

      drawMemorySparks(memItems.filter((m) => m.proj.z < 0));
      drawAgentList(frontAgents);

      if (cx < -10 || cx > width + 10 || cy < -10 || cy > height + 10) {
        const ang = Math.atan2(cy - height * 0.5, cx - width * 0.5);
        const bx = Math.max(66, Math.min(width - 66, width * 0.5 + Math.cos(ang) * (width * 0.42)));
        const by = Math.max(106, Math.min(height - 122, height * 0.5 + Math.sin(ang) * (height * 0.36)));
        returnCoreBeacon = { x: bx, y: by, r: 52 };
        ctx.save();
        ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
        const txt = '⌖ Voltar ao JARVIS';
        const bw = ctx.measureText(txt).width + 18;
        const bh = 22;
        ctx.fillStyle = 'rgba(4, 14, 30, 0.88)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.1;
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 10;
        drawRoundedRect(ctx, bx - bw / 2, by - bh / 2, bw, bh, bh / 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#e0f2fe';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, bx, by + 0.5);
        ctx.restore();
      } else {
        returnCoreBeacon = null;
      }

      animationFrameId = requestAnimationFrame(renderFrame);
    };
    animationFrameId = requestAnimationFrame(renderFrame);
  }

  function handleStageTap(clientX: number, clientY: number) {
    if (returnCoreBeacon && Math.hypot(clientX - returnCoreBeacon.x, clientY - returnCoreBeacon.y) <= returnCoreBeacon.r) {
      resetView();
      return;
    }

    const isMobile = (window.innerWidth || 360) < 768;
    const cx = (window.innerWidth || 360) * 0.5 + camPanX;
    const cy = (window.innerHeight || 640) * (isMobile ? 0.44 : 0.48) + camPanY;
    const coreHitRadius = (isMobile ? 74 : 112) * cameraZoom.value * 1.12;

    for (let i = renderedAgentsHitbox.length - 1; i >= 0; i--) {
      if (Math.hypot(clientX - renderedAgentsHitbox[i].x, clientY - renderedAgentsHitbox[i].y) <= renderedAgentsHitbox[i].r) {
        opts.onSelectAgent(renderedAgentsHitbox[i].agent); return;
      }
    }
    for (let i = renderedSubNodesHitbox.length - 1; i >= 0; i--) {
      if (Math.hypot(clientX - renderedSubNodesHitbox[i].x, clientY - renderedSubNodesHitbox[i].y) <= renderedSubNodesHitbox[i].r) {
        opts.onSelectSubNode(renderedSubNodesHitbox[i].node); return;
      }
    }
    if (Math.hypot(clientX - cx, clientY - cy) <= coreHitRadius) { selectedMemoryId = null; opts.onCoreTap(); return; }
    for (let i = renderedMemoriesHitbox.length - 1; i >= 0; i--) {
      if (Math.hypot(clientX - renderedMemoriesHitbox[i].x, clientY - renderedMemoriesHitbox[i].y) <= renderedMemoriesHitbox[i].r) {
        selectedMemoryId = String(renderedMemoriesHitbox[i].mem?.id || ''); opts.onSelectMemory(renderedMemoriesHitbox[i].mem); return;
      }
    }

    // Duplo toque no espaço vazio -> regresso suave ao globo central
    const nowTap = Date.now();
    if (nowTap - lastTapTime < 320) {
      resetView();
      lastTapTime = 0;
    } else {
      selectedMemoryId = null;
      lastTapTime = nowTap;
    }
  }

  function onMouseDown(e: MouseEvent) {
    dragMoved = false;
    velX = 0; velY = 0;
    lastMouseX = e.clientX; lastMouseY = e.clientY;
    if (e.button === 2 || e.button === 1 || e.shiftKey) {
      e.preventDefault();
      isPanning = true;
      isDragging = false;
    } else {
      isDragging = true;
      isPanning = false;
    }
  }

  function onMouseMove(e: MouseEvent) {
    if (isPanning) {
      const dx = e.clientX - lastMouseX; const dy = e.clientY - lastMouseY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved = true;
      targetPanX += dx * 1.1;
      targetPanY += dy * 1.1;
      lastMouseX = e.clientX; lastMouseY = e.clientY;
      return;
    }
    if (isDragging) {
      const dx = e.clientX - lastMouseX; const dy = e.clientY - lastMouseY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved = true;
      velY = dx * 0.0045; velX = dy * 0.0045;
      rotationY.value += velY;
      rotationX.value = Math.max(-1.38, Math.min(1.38, rotationX.value + velX));
      lastMouseX = e.clientX; lastMouseY = e.clientY;
      return;
    }
    let found: any = null;
    for (let i = renderedAgentsHitbox.length - 1; i >= 0; i--) {
      if (Math.hypot(e.clientX - renderedAgentsHitbox[i].x, e.clientY - renderedAgentsHitbox[i].y) <= renderedAgentsHitbox[i].r) { found = renderedAgentsHitbox[i].agent.id; break; }
    }
    hoveredAgentId = found;
    if (opts.neuralCanvas.value) opts.neuralCanvas.value.style.cursor = found ? 'pointer' : 'grab';
  }

  function onMouseUp(e: MouseEvent) {
    if (isDragging && !dragMoved) handleStageTap(e.clientX, e.clientY);
    isDragging = false;
    isPanning = false;
  }

  function onWheel(e: WheelEvent) {
    const factor = e.deltaY > 0 ? 0.9 : 1.11;
    targetZoom = Math.max(0.24, Math.min(3.6, targetZoom * factor));
  }

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      isDragging = false;
      isPanning = true;
      pinchStartDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      pinchStartZoom = targetZoom;
      lastPinchMidX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
      lastPinchMidY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
    } else if (e.touches.length === 1) {
      isDragging = true; isPanning = false; dragMoved = false; velX = 0; velY = 0;
      lastMouseX = e.touches[0].clientX; lastMouseY = e.touches[0].clientY;
    }
  }

  function onTouchMove(e: TouchEvent) {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      targetZoom = Math.max(0.24, Math.min(3.6, pinchStartZoom * (dist / pinchStartDist)));
      const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
      targetPanX += (midX - lastPinchMidX) * 1.15;
      targetPanY += (midY - lastPinchMidY) * 1.15;
      lastPinchMidX = midX;
      lastPinchMidY = midY;
      return;
    }
    if (!isDragging || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - lastMouseX; const dy = e.touches[0].clientY - lastMouseY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
    velY = dx * 0.0055; velX = dy * 0.0055;
    rotationY.value += velY;
    rotationX.value = Math.max(-1.38, Math.min(1.38, rotationX.value + velX));
    lastMouseX = e.touches[0].clientX; lastMouseY = e.touches[0].clientY;
  }

  function onTouchEnd(e: TouchEvent) {
    pinchStartDist = 0;
    isPanning = false;
    if (isDragging && !dragMoved && e.changedTouches.length > 0) handleStageTap(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
    isDragging = false;
  }

  return { rotationX, rotationY, cameraZoom, resetView, startNeuralCanvasLoop, stopAnimationLoop, onMouseDown, onMouseMove, onMouseUp, onWheel, onTouchStart, onTouchMove, onTouchEnd };
}
