import { ref, Ref } from 'vue';
import { liveTrace3D } from './useMemoryOrbs';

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
  let animationFrameId: number | null = null;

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

  const starField = Array.from({ length: 65 }, (_, i) => {
    const u = ((i * 73.13) % 100) / 100;
    const v = ((i * 37.91) % 100) / 100;
    const th = u * Math.PI * 2;
    const ph = Math.acos(2 * v - 1);
    const rad = 260 + (i % 5) * 85;
    return {
      x: Math.sin(ph) * Math.cos(th) * rad,
      y: Math.cos(ph) * rad * 0.72,
      z: Math.sin(ph) * Math.sin(th) * rad,
      size: 0.65 + (i % 3) * 0.45,
      alpha: 0.12 + (i % 4) * 0.08
    };
  });

  function resetView() {
    targetZoom = 1.0;
    cameraZoom.value = 1.0;
    rotationX.value = 0.2;
    velX = 0;
    velY = 0;
    hoveredAgentId = null;
  }

  function project3D(x: number, y: number, z: number, cx: number, cy: number, fov: number) {
    const cosY = Math.cos(rotationY.value);
    const sinY = Math.sin(rotationY.value);
    const x1 = x * cosY - z * sinY;
    const z1 = z * cosY + x * sinY;
    const cosX = Math.cos(rotationX.value);
    const sinX = Math.sin(rotationX.value);
    const y2 = y * cosX - z1 * sinX;
    const z2 = z1 * cosX + y * sinX;
    const depth = Math.max(fov + z2, 140);
    const scale = (fov / depth) * cameraZoom.value;
    return { x: cx + x1 * scale, y: cy + y2 * scale, z: z2, scale };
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
      const cx = width * 0.5;
      const cy = height * (isMobile ? 0.44 : 0.48);
      const fov = isMobile ? 560 : 720;

      cameraZoom.value += (targetZoom - cameraZoom.value) * 0.14;
      const isAwake = opts.isJarvisAwake.value;
      const isSpeaking = opts.isJarvisSpeaking.value;
      const isProcessing = opts.isProcessing.value;
      const isActiveState = isAwake || isSpeaking || isProcessing;

      time += isActiveState ? 0.032 : 0.013;
      if (!isDragging) {
        rotationY.value += velY + (isActiveState ? 0.0042 : 0.0018);
        rotationX.value = Math.max(-0.78, Math.min(0.78, rotationX.value + velX));
        velY *= 0.92;
        velX *= 0.9;
      }

      const primaryRgb = isProcessing ? '245, 158, 11' : isSpeaking ? '45, 212, 191' : isAwake ? '125, 211, 252' : '56, 189, 248';

      const bgGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.max(width, height) * 0.78);
      bgGrad.addColorStop(0, '#091526');
      bgGrad.addColorStop(0.42, '#040912');
      bgGrad.addColorStop(1, '#020408');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      const maxSafeRadius = Math.max(100, Math.min(width * 0.48 - (isMobile ? 16 : 52), height * 0.41 - (isMobile ? 28 : 48)));
      const coreRadius = Math.min(maxSafeRadius * 0.39, isMobile ? 52 : 82);
      const agentOrbitRadius = Math.min(maxSafeRadius * 0.96, isMobile ? 136 : 242);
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
      const hasActiveExecution = Boolean(opts.highlightedAgentSlug.value) || traceSteps.length > 0;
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
        agentPositionsMap.set(ag.id, { ag, proj, color: EXEC_ACCENTS[idx % EXEC_ACCENTS.length] });
      });

      const sortedAgents = Array.from(agentPositionsMap.values()).sort((a, b) => b.proj.z - a.proj.z);
      const backAgents = sortedAgents.filter((a) => a.proj.z >= 0);
      const frontAgents = sortedAgents.filter((a) => a.proj.z < 0);

      const memItems = (opts.memoryDots.value || []).slice(0, 26).map((mem: any, i: number, arr: any[]) => {
        const a = (i / Math.max(arr.length, 1)) * Math.PI * 2 + time * 0.16;
        const rM = effectiveCoreR * (1.42 + (i % 3) * 0.09);
        const mx = Math.cos(a) * rM;
        const my = Math.sin(a) * rM * Math.sin(0.42) + Math.sin(i * 2.1 + time) * 3;
        const mz = Math.sin(a) * rM * Math.cos(0.42);
        return { mem, proj: project3D(mx, my, mz, cx, cy, fov), idx: i };
      }).sort((a, b) => b.proj.z - a.proj.z);

      const drawMemorySparks = (list: typeof memItems) => {
        ctx.save();
        for (const item of list) {
          const depth = Math.max(0.22, Math.min(1, (effectiveCoreR * 1.8 - item.proj.z) / (effectiveCoreR * 3.6)));
          const rDot = (1.3 + depth * 1.25) * cameraZoom.value;
          ctx.globalAlpha = (hasActiveExecution ? 0.16 : 0.72) * depth * (0.55 + 0.45 * Math.sin(time * 2.4 + item.idx));
          ctx.fillStyle = '#bae6fd';
          ctx.beginPath();
          ctx.arc(item.proj.x, item.proj.y, rDot, 0, Math.PI * 2);
          ctx.fill();
          renderedMemoriesHitbox.push({ x: item.proj.x, y: item.proj.y, r: Math.max(8, rDot + 6), mem: item.mem });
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
          const baseOrbR = (isMobile ? 14 : 17.5) * (0.72 + depthRatio * 0.34);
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
        const nodeR = (isMobile ? 8.5 : 10) * (0.82 + depthRatio * 0.22);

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

      drawMemorySparks(memItems.filter((m) => m.proj.z < 0));
      drawAgentList(frontAgents);

      animationFrameId = requestAnimationFrame(renderFrame);
    };
    animationFrameId = requestAnimationFrame(renderFrame);
  }

  function handleStageTap(clientX: number, clientY: number) {
    const isMobile = (window.innerWidth || 360) < 768;
    const cx = (window.innerWidth || 360) * 0.5;
    const cy = (window.innerHeight || 640) * (isMobile ? 0.44 : 0.48);
    const coreHitRadius = (isMobile ? 52 : 82) * cameraZoom.value * 1.18;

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
    if (Math.hypot(clientX - cx, clientY - cy) <= coreHitRadius) { opts.onCoreTap(); return; }
    for (let i = renderedMemoriesHitbox.length - 1; i >= 0; i--) {
      if (Math.hypot(clientX - renderedMemoriesHitbox[i].x, clientY - renderedMemoriesHitbox[i].y) <= renderedMemoriesHitbox[i].r) {
        opts.onSelectMemory(renderedMemoriesHitbox[i].mem); return;
      }
    }
  }

  function onMouseDown(e: MouseEvent) { isDragging = true; dragMoved = false; velX = 0; velY = 0; lastMouseX = e.clientX; lastMouseY = e.clientY; }
  function onMouseMove(e: MouseEvent) {
    if (isDragging) {
      const dx = e.clientX - lastMouseX; const dy = e.clientY - lastMouseY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved = true;
      velY = dx * 0.0045; velX = dy * 0.0045;
      rotationY.value += velY;
      rotationX.value = Math.max(-0.78, Math.min(0.78, rotationX.value + velX));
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
  function onMouseUp(e: MouseEvent) { if (isDragging && !dragMoved) handleStageTap(e.clientX, e.clientY); isDragging = false; }
  function onWheel(e: WheelEvent) { targetZoom = Math.max(0.65, Math.min(1.65, targetZoom + (e.deltaY > 0 ? -0.09 : 0.09))); }
  function onTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      isDragging = false;
      pinchStartDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      pinchStartZoom = targetZoom;
    } else if (e.touches.length === 1) {
      isDragging = true; dragMoved = false; velX = 0; velY = 0;
      lastMouseX = e.touches[0].clientX; lastMouseY = e.touches[0].clientY;
    }
  }
  function onTouchMove(e: TouchEvent) {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      targetZoom = Math.max(0.65, Math.min(1.65, pinchStartZoom * (dist / pinchStartDist)));
      return;
    }
    if (!isDragging || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - lastMouseX; const dy = e.touches[0].clientY - lastMouseY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
    velY = dx * 0.0055; velX = dy * 0.0055;
    rotationY.value += velY;
    rotationX.value = Math.max(-0.78, Math.min(0.78, rotationX.value + velX));
    lastMouseX = e.touches[0].clientX; lastMouseY = e.touches[0].clientY;
  }
  function onTouchEnd(e: TouchEvent) {
    pinchStartDist = 0;
    if (isDragging && !dragMoved && e.changedTouches.length > 0) handleStageTap(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
    isDragging = false;
  }

  return { rotationX, rotationY, cameraZoom, resetView, startNeuralCanvasLoop, stopAnimationLoop, onMouseDown, onMouseMove, onMouseUp, onWheel, onTouchStart, onTouchMove, onTouchEnd };
}
