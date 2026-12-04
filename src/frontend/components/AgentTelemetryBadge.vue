<template>
  <div v-if="telemetry" class="telemetry-wrapper" :class="telemetry.success ? 'is-ok' : 'is-err'">
    <div class="telemetry-header">
      <span class="status-dot"></span>
      <span class="status-label">
        {{ isMultiBranch ? '🔀 Multi-Agente:' : telemetry.success ? '✅ Agente:' : '❌ Falha:' }}
      </span>
      <strong class="agent-name">
        {{ isMultiBranch ? `${branches.length} solicitações divididas` : telemetry.agentName }}
      </strong>
      <code v-if="!isMultiBranch" class="agent-slug">{{ telemetry.agentSlug }}</code>
      <span v-if="telemetry.memoryStored" class="memory-indicator">🔵 {{ telemetry.memoryCount }}</span>
      <small v-if="telemetry.executionTimeMs > 0" class="latency">⚡ {{ formatMs(telemetry.executionTimeMs) }}</small>
      <button v-if="hasTrace" type="button" class="replay-btn" @click="$emit('replay')">🔁 Replay 3D</button>
    </div>

    <div v-if="isMultiBranch" class="branches-grid">
      <div v-for="(branch, idx) in branches" :key="branch.branchId || idx" class="branch-card" :style="{ '--branch-accent': branchColor(idx) }">
        <div class="branch-top">
          <span class="branch-badge">Ramo {{ branch.index || idx + 1 }}</span>
          <span class="branch-request">“{{ branch.subRequest }}”</span>
          <span class="branch-mode">{{ branch.mode === 'parallel' ? '⚡ Paralelo' : '➔ Sequencial' }}</span>
          <span class="branch-status" :class="`st-${branch.status}`">
            {{ branch.status === 'running' ? '⏳ Executando...' : branch.status === 'ok' ? '✅ ' + formatMs(branch.durationMs) : branch.status === 'timeout' ? '⏱️ Timeout' : '❌ Erro' }}
          </span>
        </div>
        <div class="branch-flow">
          <span class="node-chip node-core">🧠 JARVIS</span>
          <span class="flow-arrow">➔</span>
          <span class="node-chip node-agent">🤖 {{ branch.agentName }}</span>
          <template v-for="(tool, tIdx) in branch.executedTools" :key="`${branch.branchId}_${tool}_${tIdx}`">
            <span class="flow-arrow">➔</span>
            <span class="node-chip node-tool">🔧 {{ tool }}</span>
          </template>
        </div>
        <div v-if="branch.previewText" style="font-size:.71rem;color:#cbd5e1;opacity:.9;padding-top:2px;">{{ branch.previewText }}</div>
      </div>
    </div>

    <div v-else-if="singleTraceSteps.length > 0" class="single-trace-row">
      <span class="node-chip node-core">🧠 JARVIS</span>
      <template v-for="(st, idx) in singleTraceSteps" :key="`${st.slug}_${idx}`">
        <span class="flow-arrow">➔</span>
        <span class="node-chip" :class="st.status === 'error' ? 'node-err' : st.kind === 'tool' ? 'node-tool' : 'node-agent'">
          {{ st.kind === 'tool' ? '🔧' : '🤖' }} {{ st.name || st.slug }}
        </span>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { AgentTriggerTelemetry, PipelineBranchItem } from '../composables/useMemoryOrbs';

const props = defineProps<{ telemetry: AgentTriggerTelemetry | null }>();
defineEmits<{ (e: 'replay'): void }>();

const COLORS = ['#34d399', '#38bdf8', '#a78bfa', '#f472b6', '#fbbf24', '#2dd4bf'];
const branches = computed<PipelineBranchItem[]>(() => Array.isArray(props.telemetry?.pipelineBranches) ? props.telemetry!.pipelineBranches! : []);
const isMultiBranch = computed(() => branches.value.length > 1);
const singleTraceSteps = computed(() => Array.isArray(props.telemetry?.executionTrace) ? props.telemetry!.executionTrace! : []);
const hasTrace = computed(() => singleTraceSteps.value.length > 0 || branches.value.length > 0);
const branchColor = (idx: number) => COLORS[idx % COLORS.length];
const formatMs = (ms?: number) => { const v = Number(ms || 0); return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`; };
</script>

<style scoped>
.telemetry-wrapper { display:flex; flex-direction:column; gap:8px; padding:8px 12px; border-radius:14px; font-size:.78rem; backdrop-filter:blur(10px); margin-bottom:8px; max-width:100%; }
.telemetry-wrapper.is-ok { background:rgba(15,23,42,.78); border:1px solid rgba(34,197,94,.45); color:#e2e8f0; }
.telemetry-wrapper.is-err { background:rgba(30,14,18,.82); border:1px solid rgba(239,68,68,.55); color:#fecaca; }
.telemetry-header { display:flex; align-items:center; flex-wrap:wrap; gap:7px; }
.status-dot { width:8px; height:8px; border-radius:50%; background:#4ade80; box-shadow:0 0 8px #4ade80; }
.is-err .status-dot { background:#f87171; box-shadow:0 0 8px #f87171; }
.status-label { color:#86efac; font-weight:600; }
.agent-name { color:#f8fafc; }
.agent-slug { background:rgba(2,6,23,.7); color:#38bdf8; padding:1px 6px; border-radius:4px; font-family:monospace; font-size:.72rem; }
.memory-indicator { color:#38bdf8; font-weight:600; }
.latency { color:#94a3b8; }
.replay-btn { margin-left:auto; background:rgba(56,189,248,.14); border:1px solid rgba(56,189,248,.4); color:#bae6fd; border-radius:999px; padding:2px 9px; font-size:.7rem; cursor:pointer; }
.branches-grid { display:flex; flex-direction:column; gap:6px; }
.branch-card { background:rgba(2,6,23,.62); border:1px solid rgba(148,163,184,.18); border-left:3px solid var(--branch-accent,#34d399); border-radius:9px; padding:6px 9px; display:flex; flex-direction:column; gap:5px; }
.branch-top { display:flex; align-items:center; flex-wrap:wrap; gap:6px; font-size:.73rem; }
.branch-badge { background:rgba(52,211,153,.16); color:var(--branch-accent,#34d399); border:1px solid var(--branch-accent,#34d399); padding:1px 6px; border-radius:999px; font-weight:700; font-size:.68rem; }
.branch-request { color:#f1f5f9; font-weight:500; flex:1 1 auto; }
.branch-mode { color:#94a3b8; font-size:.68rem; }
.branch-status { font-family:monospace; font-size:.7rem; color:#86efac; }
.branch-status.st-error,.branch-status.st-timeout { color:#fca5a5; }
.branch-flow,.single-trace-row { display:flex; align-items:center; flex-wrap:wrap; gap:5px; }
.flow-arrow { color:#64748b; font-size:.7rem; }
.node-chip { padding:2px 7px; border-radius:6px; font-size:.71rem; font-weight:600; }
.node-core { background:rgba(56,189,248,.16); color:#7dd3fc; border:1px solid rgba(56,189,248,.35); }
.node-agent { background:rgba(16,185,129,.16); color:#6ee7b7; border:1px solid rgba(16,185,129,.4); }
.node-tool { background:rgba(245,158,11,.16); color:#fde68a; border:1px solid rgba(245,158,11,.4); }
.node-err { background:rgba(239,68,68,.2); color:#fca5a5; border:1px solid rgba(239,68,68,.45); }
</style>
