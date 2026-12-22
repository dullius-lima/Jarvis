<template>
  <transition name="pipe-slide">
    <aside
      v-if="telemetry && !isDismissed"
      class="pipeline-dock"
      :class="[telemetry.success ? 'is-ok' : 'is-err', { 'is-collapsed': isCollapsed }]"
    >
      <!-- Cabecalho compacto (Nó de Entrada JARVIS) -->
      <header class="pipe-header" @click="isCollapsed = !isCollapsed">
        <span class="status-led"></span>
        <span class="pipe-title">
          {{ isMultiBranch ? `🔀 Pipeline • ${branches.length} ramos` : `⚡ ${telemetry.agentName || 'JARVIS'}` }}
        </span>

        <div class="pipe-meta">
          <span v-if="telemetry.memoryStored" class="meta-chip is-mem" title="Memórias salvas">
            🔵 {{ telemetry.memoryCount || 0 }}
          </span>
          <span v-if="totalMs > 0" class="meta-chip is-ms">
            {{ formatMs(totalMs) }}
          </span>
        </div>

        <div class="pipe-actions" @click.stop>
          <button
            v-if="hasTrace"
            type="button"
            class="icon-pill"
            title="Replay 3D do percurso"
            @click="$emit('replay')"
          >
            🔁
          </button>
          <button
            type="button"
            class="icon-pill"
            :title="isCollapsed ? 'Expandir pipeline' : 'Recolher pipeline'"
            @click="isCollapsed = !isCollapsed"
          >
            {{ isCollapsed ? '▴' : '▾' }}
          </button>
          <button
            type="button"
            class="icon-pill is-close"
            title="Ocultar painel"
            @click="isDismissed = true"
          >
            ✕
          </button>
        </div>
      </header>

      <!-- Corpo do Fluxo de Pipeline -->
      <div v-if="!isCollapsed" class="pipe-body">
        <!-- Nó Raiz -->
        <div class="pipe-root-node">
          <span class="root-pill">🧠 JARVIS Core</span>
          <span class="root-arrow">{{ isMultiBranch ? '⑂ Fork Paralelo' : '↓ Roteamento Direto' }}</span>
        </div>

        <!-- MODO MULTI-AGENTE: Mini-grafo vertical limpo por ramo -->
        <div v-if="isMultiBranch" class="branches-stack">
          <div
            v-for="(branch, idx) in branches"
            :key="branch.branchId || idx"
            class="branch-mini"
            :style="{ '--b-accent': branchColor(idx) }"
          >
            <div class="branch-head">
              <span class="b-tag">R{{ branch.index || idx + 1 }}</span>
              <span class="b-req" :title="branch.subRequest">{{ branch.subRequest }}</span>
              <span class="b-mode" :title="branch.mode === 'parallel' ? 'Paralelo' : 'Sequencial'">
                {{ branch.mode === 'parallel' ? '⚡' : '→' }}
              </span>
              <span class="b-time" :class="`st-${branch.status}`">
                {{ branch.status === 'ok' ? '✅' : branch.status === 'timeout' ? '⏱️' : '❌' }}
                {{ formatMs(branch.durationMs) }}
              </span>
            </div>

            <!-- Barra Gantt proporcional do tempo do ramo -->
            <div class="b-bar-track">
              <div class="b-bar-fill" :style="{ width: barPercent(branch.durationMs) }"></div>
            </div>

            <!-- Fluxo estruturado: Agente -> Tools (sem setas penduradas) -->
            <div class="b-stage">
              <button
                type="button"
                class="agent-node-btn"
                :title="`Focar ${branch.agentName} no Cérebro 3D`"
                @click="$emit('focus-agent', (branch as any).agentSlug || branch.agentName)"
              >
                <span class="tree-conn">├─</span>
                <span class="node-badge is-agent">🤖 {{ branch.agentName }}</span>
              </button>

              <div v-if="branch.executedTools && branch.executedTools.length > 0" class="tools-stage">
                <span class="tree-conn">└─</span>
                <div class="tools-wrap">
                  <span
                    v-for="(tool, tIdx) in branch.executedTools"
                    :key="`${branch.branchId}_${tool}_${tIdx}`"
                    class="tool-chip"
                    :class="`tk-${parseTool(tool).kind}`"
                    :title="tool"
                  >
                    <em class="tool-kind">{{ parseTool(tool).badge }}</em>
                    <span class="tool-label">{{ parseTool(tool).label }}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- Nó de Convergência (Fan-in) -->
          <div class="pipe-merge-node">
            <span class="merge-line">↳</span>
            <span class="merge-pill">✨ Síntese Final → JARVIS</span>
          </div>
        </div>

        <!-- MODO AGENTE ÚNICO: Fluxo compacto -->
        <div v-else-if="singleTraceSteps.length > 0" class="single-stack">
          <div
            v-for="(st, idx) in singleTraceSteps"
            :key="`${st.slug}_${idx}`"
            class="single-step"
          >
            <span class="tree-conn">{{ idx === singleTraceSteps.length - 1 ? '└─' : '├─' }}</span>
            <span
              class="node-badge"
              :class="st.status === 'error' ? 'is-err' : st.kind === 'tool' ? 'is-tool' : 'is-agent'"
              :title="st.name || st.slug"
              @click="st.kind !== 'tool' && $emit('focus-agent', st.slug || st.name)"
            >
              {{ st.kind === 'tool' ? '🔧' : '🤖' }} {{ st.kind === 'tool' ? parseTool(st.name || st.slug).label : (st.name || st.slug) }}
            </span>
          </div>
        </div>
      </div>
    </aside>
  </transition>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AgentTriggerTelemetry, PipelineBranchItem } from '../composables/useMemoryOrbs';

const props = defineProps<{
  telemetry: AgentTriggerTelemetry | null;
}>();

defineEmits<{
  (e: 'replay'): void;
  (e: 'focus-agent', slugOrName: string): void;
}>();

const isCollapsed = ref(false);
const isDismissed = ref(false);

watch(
  () => props.telemetry,
  (val) => {
    if (val) {
      isDismissed.value = false;
      isCollapsed.value = false;
    }
  }
);

const BRANCH_COLORS = ['#34d399', '#38bdf8', '#a78bfa', '#f472b6', '#fbbf24', '#2dd4bf'];

const branches = computed<PipelineBranchItem[]>(() => {
  const list = props.telemetry?.pipelineBranches;
  return Array.isArray(list) ? list : [];
});

const isMultiBranch = computed(() => branches.value.length > 1);

const singleTraceSteps = computed(() => {
  const tr = props.telemetry?.executionTrace;
  return Array.isArray(tr) ? tr : [];
});

const hasTrace = computed(() => singleTraceSteps.value.length > 0 || branches.value.length > 0);

const totalMs = computed(() => Number(props.telemetry?.executionTimeMs || 0));

const maxBranchMs = computed(() => {
  let m = totalMs.value;
  for (const b of branches.value) {
    const d = Number(b.durationMs || 0);
    if (d > m) m = d;
  }
  return Math.max(m, 1);
});

function branchColor(idx: number) {
  return BRANCH_COLORS[idx % BRANCH_COLORS.length];
}

function barPercent(ms?: number) {
  const pct = Math.min(100, Math.max(8, Math.round((Number(ms || 0) / maxBranchMs.value) * 100)));
  return `${pct}%`;
}

function formatMs(ms?: number) {
  const v = Number(ms || 0);
  if (v <= 0) return '0ms';
  return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`;
}

function parseTool(raw: string): { kind: string; badge: string; label: string } {
  const t = String(raw || '').trim();
  const low = t.toLowerCase();
  if (low.startsWith('code:')) {
    return { kind: 'code', badge: 'CODE', label: t.slice(5).replace(/_deterministico$/i, '') };
  }
  if (low.startsWith('mcp_') || low.startsWith('mcp:')) {
    return { kind: 'mcp', badge: 'MCP', label: t.replace(/^mcp[_:]/i, '') };
  }
  if (low.includes('database') || low.includes('sql') || low.includes('rag')) {
    return { kind: 'db', badge: 'DB', label: t.replace(/dynamicdatabasetool/i, 'dynamic_db') };
  }
  return { kind: 'tool', badge: 'TOOL', label: t };
}
</script>

<style scoped>
.pipeline-dock {
  position: fixed;
  left: 58px;
  bottom: 16px;
  width: 332px;
  max-width: calc(100vw - 74px);
  max-height: 44dvh;
  z-index: 44;
  display: flex;
  flex-direction: column;
  border-radius: 13px;
  background: rgba(7, 13, 27, 0.88);
  border: 1px solid rgba(56, 189, 248, 0.34);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.65);
  backdrop-filter: blur(14px);
  color: #e2e8f0;
  font-size: 11px;
  overflow: hidden;
  transition: all 0.22s ease;
}
.pipeline-dock.is-ok {
  border-color: rgba(34, 197, 94, 0.42);
}
.pipeline-dock.is-err {
  background: rgba(28, 12, 16, 0.9);
  border-color: rgba(239, 68, 68, 0.55);
}
.pipeline-dock.is-collapsed {
  width: auto;
  min-width: 220px;
  max-width: 310px;
}

.pipe-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: rgba(15, 23, 42, 0.65);
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  cursor: pointer;
  user-select: none;
}
.is-collapsed .pipe-header {
  border-bottom: none;
}
.status-led {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #4ade80;
  box-shadow: 0 0 8px #4ade80;
}
.is-err .status-led {
  background: #f87171;
  box-shadow: 0 0 8px #f87171;
}
.pipe-title {
  font-weight: 700;
  font-size: 11px;
  color: #f1f5f9;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1 1 auto;
  min-width: 0;
}
.pipe-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.meta-chip {
  font-family: ui-monospace, monospace;
  font-size: 10px;
  color: #94a3b8;
}
.meta-chip.is-mem {
  color: #38bdf8;
  font-weight: 600;
}
.pipe-actions {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.icon-pill {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(30, 41, 59, 0.72);
  color: #cbd5e1;
  font-size: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}
.icon-pill:hover {
  border-color: rgba(56, 189, 248, 0.55);
  color: #fff;
}
.icon-pill.is-close:hover {
  border-color: rgba(248, 113, 113, 0.6);
  color: #fca5a5;
}

.pipe-body {
  padding: 6px 8px 7px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  scrollbar-width: thin;
  scrollbar-color: rgba(56, 189, 248, 0.35) transparent;
}

.pipe-root-node {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.root-pill {
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(56, 189, 248, 0.4);
  color: #7dd3fc;
  padding: 1px 7px;
  border-radius: 999px;
  font-weight: 700;
  font-size: 10px;
}
.root-arrow {
  font-size: 9.5px;
  color: #64748b;
  letter-spacing: 0.02em;
}

.branches-stack {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-left: 6px;
  border-left: 1px dashed rgba(56, 189, 248, 0.32);
  margin-left: 6px;
}

.branch-mini {
  background: rgba(2, 6, 23, 0.68);
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-left: 2.5px solid var(--b-accent, #34d399);
  border-radius: 8px;
  padding: 5px 7px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.branch-head {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.b-tag {
  background: color-mix(in srgb, var(--b-accent, #34d399) 22%, transparent);
  color: var(--b-accent, #34d399);
  border: 1px solid color-mix(in srgb, var(--b-accent, #34d399) 45%, transparent);
  border-radius: 5px;
  padding: 0 4px;
  font-size: 9.5px;
  font-weight: 700;
  flex-shrink: 0;
}
.b-req {
  flex: 1 1 auto;
  min-width: 0;
  color: #f1f5f9;
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.b-mode {
  font-size: 10px;
  color: #94a3b8;
  flex-shrink: 0;
}
.b-time {
  font-family: ui-monospace, monospace;
  font-size: 9.5px;
  color: #86efac;
  flex-shrink: 0;
}
.b-time.st-error,
.b-time.st-timeout {
  color: #fca5a5;
}

.b-bar-track {
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.14);
  overflow: hidden;
}
.b-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--b-accent, #34d399);
  opacity: 0.85;
}

.b-stage {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tree-conn {
  font-family: ui-monospace, monospace;
  color: #475569;
  font-size: 10px;
  flex-shrink: 0;
}
.agent-node-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  text-align: left;
  max-width: 100%;
}
.node-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 600;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.node-badge.is-agent {
  background: rgba(16, 185, 129, 0.15);
  border: 1px solid rgba(16, 185, 129, 0.4);
  color: #6ee7b7;
}
.node-badge.is-agent:hover {
  background: rgba(16, 185, 129, 0.28);
}
.node-badge.is-tool {
  background: rgba(245, 158, 11, 0.15);
  border: 1px solid rgba(245, 158, 11, 0.38);
  color: #fde68a;
}
.node-badge.is-err {
  background: rgba(239, 68, 68, 0.2);
  border: 1px solid rgba(239, 68, 68, 0.45);
  color: #fca5a5;
}

.tools-stage {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}
.tools-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  min-width: 0;
}
.tool-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(245, 158, 11, 0.13);
  border: 1px solid rgba(245, 158, 11, 0.34);
  color: #fde68a;
  font-size: 9.5px;
  max-width: 148px;
}
.tool-chip.tk-code {
  background: rgba(168, 85, 247, 0.14);
  border-color: rgba(168, 85, 247, 0.38);
  color: #e9d5ff;
}
.tool-chip.tk-mcp {
  background: rgba(56, 189, 248, 0.13);
  border-color: rgba(56, 189, 248, 0.35);
  color: #bae6fd;
}
.tool-chip.tk-db {
  background: rgba(20, 184, 166, 0.14);
  border-color: rgba(20, 184, 166, 0.38);
  color: #99f6e4;
}
.tool-kind {
  font-style: normal;
  font-size: 8px;
  font-weight: 800;
  opacity: 0.78;
  letter-spacing: 0.03em;
}
.tool-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pipe-merge-node {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 2px;
}
.merge-line {
  color: #38bdf8;
  font-size: 11px;
}
.merge-pill {
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.3);
  color: #bae6fd;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 600;
}

.single-stack {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 6px;
}
.single-step {
  display: flex;
  align-items: center;
  gap: 4px;
}

.pipe-slide-enter-active,
.pipe-slide-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.pipe-slide-enter-from,
.pipe-slide-leave-to {
  opacity: 0;
  transform: translateY(10px);
}

/* Telas menores / Mobile: ancora discretamente no canto inferior esquerdo acima da barra de comando */
@media (max-width: 960px) {
  .pipeline-dock {
    left: 10px;
    bottom: calc(env(safe-area-inset-bottom, 10px) + 148px);
    width: min(306px, calc(100vw - 20px));
    max-height: 32dvh;
  }
}
</style>
