<template>
  <!-- Aba flutuante na borda esquerda quando recolhida -->
  <button
    v-if="!isOpen"
    type="button"
    class="mc-edge-toggle"
    @click="toggleOpen"
    title="Abrir Mission Control (Pipeline, Logs & Agente Hacker)"
  >
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="9 18 15 12 9 6" />
    </svg>
    <span class="mc-edge-label">HUD</span>
    <span v-if="alertBadgeCount > 0" class="mc-edge-badge">{{ alertBadgeCount }}</span>
  </button>

  <!-- Painel Lateral Esquerdo Obsidian Glass -->
  <aside class="mc-drawer" :class="{ open: isOpen }">
    <div class="mc-header">
      <div class="mc-title-group">
        <span class="mc-pulse-dot" :class="{ busy: isRepairing || summary.sandbox?.busy }"></span>
        <div>
          <div class="mc-title">MISSION CONTROL</div>
          <div class="mc-sub">
            {{ summary.okRuns }} OK · {{ summary.errorRuns }} ERROS · {{ summary.waitingProposals }} PROPOSTAS
          </div>
        </div>
      </div>
      <div class="mc-header-actions">
        <button type="button" class="mc-mini-btn" @click="fetchMissionData" :disabled="loading" title="Atualizar">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
        <button type="button" class="mc-mini-btn" @click="isOpen = false" title="Recolher">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
      </div>
    </div>

    <!-- Abas Segmentadas -->
    <div class="mc-tabs">
      <button type="button" :class="{ active: activeTab === 'pipeline' }" @click="activeTab = 'pipeline'">
        Pipeline
      </button>
      <button type="button" :class="{ active: activeTab === 'logs' }" @click="activeTab = 'logs'">
        Logs <span v-if="summary.errorRuns > 0" class="mc-pill err">{{ summary.errorRuns }}</span>
      </button>
      <button type="button" :class="{ active: activeTab === 'hacker' }" @click="activeTab = 'hacker'">
        Hacker <span v-if="summary.waitingProposals > 0" class="mc-pill warn">{{ summary.waitingProposals }}</span>
      </button>
    </div>

    <div v-if="actionFeedback" class="mc-feedback">{{ actionFeedback }}</div>

    <!-- CONTEÚDO 1: PIPELINE AO VIVO -->
    <div v-if="activeTab === 'pipeline'" class="mc-body">
      <div v-if="liveTrace.length > 0" class="mc-live-card">
        <div class="mc-section-lbl">FLUXO ATIVO AGORA</div>
        <div class="mc-trace-list">
          <div v-for="st in liveTrace" :key="st.step" class="mc-trace-step" @click="emitFocusAgent(st.slug)">
            <span class="mc-step-num" :class="st.status === 'error' ? 'err' : st.kind === 'tool' ? 'tool' : 'ok'">{{ st.step }}</span>
            <span class="mc-step-name">{{ st.name || st.slug }}</span>
            <span class="mc-step-kind">{{ st.kind === 'tool' ? 'TOOL' : 'AGENTE' }}</span>
          </div>
        </div>
      </div>

      <div class="mc-section-lbl">EXECUÇÕES RECENTES (PROPOSTO vs. AGIDO)</div>
      <div v-if="pipelineRuns.length === 0" class="mc-empty">Nenhuma execução registrada ainda.</div>
      <div
        v-for="run in pipelineRuns"
        :key="run.id"
        class="mc-card"
        :class="run.status === 'error' ? 'is-err' : 'is-ok'"
        @click="emitFocusAgent(run.agentName)"
      >
        <div class="mc-card-top">
          <span class="mc-badge" :class="run.status">{{ run.status === 'ok' ? 'ACERTO' : 'FALHA' }}</span>
          <strong class="mc-agent">{{ run.agentName }}</strong>
          <span class="mc-ms">{{ run.executionTimeMs }}ms</span>
        </div>
        <div class="mc-route">{{ run.rotaCompleta }}</div>
        <div v-if="run.prompt" class="mc-kv"><span>Proposto:</span> {{ run.prompt }}</div>
        <div v-if="run.response" class="mc-kv resp"><span>Agido:</span> {{ run.response }}</div>
        <div class="mc-card-foot">
          <span>{{ formatTime(run.createdAt) }}</span>
          <button
            v-if="run.status === 'error'"
            type="button"
            class="mc-fix-btn"
            :disabled="isRepairing"
            @click.stop="triggerSandboxRepair(run.agentName, `Corrigir falha em ${run.agentName}: Pedido='${run.prompt}' | Saída='${run.response}'`)"
          >
            {{ isRepairing ? 'Sandbox...' : 'Consertar no Sandbox' }}
          </button>
        </div>
      </div>
    </div>

    <!-- CONTEÚDO 2: LOGS DE ACERTOS, ERROS E CONDUTA -->
    <div v-if="activeTab === 'logs'" class="mc-body">
      <div class="mc-filter-row">
        <button type="button" :class="{ active: logFilter === 'all' }" @click="logFilter = 'all'">Todos</button>
        <button type="button" :class="{ active: logFilter === 'error' }" @click="logFilter = 'error'">Erros</button>
        <button type="button" :class="{ active: logFilter === 'ok' }" @click="logFilter = 'ok'">Acertos</button>
      </div>

      <template v-if="logFilter !== 'ok'">
        <div class="mc-section-lbl">COFRE DE ERROS & ERROR TRIGGER</div>
        <div v-for="er in errorLogs" :key="'et-' + er.id" class="mc-card is-err">
          <div class="mc-card-top">
            <span class="mc-badge error">{{ (er.severity || 'HIGH').toUpperCase() }}</span>
            <strong class="mc-agent">{{ er.source_node || er.source_slug }}</strong>
            <span class="mc-ms">{{ formatTime(er.created_at) }}</span>
          </div>
          <div class="mc-kv resp">{{ er.error_message }}</div>
          <div v-if="er.supervisor_diagnosis" class="mc-kv"><span>Diagnóstico:</span> {{ String(er.supervisor_diagnosis).slice(0, 170) }}</div>
          <div class="mc-card-foot">
            <span>{{ er.source_slug || 'core' }}</span>
            <button
              type="button"
              class="mc-fix-btn"
              :disabled="isRepairing"
              @click="triggerSandboxRepair(er.source_slug, `Resolver incidente #${er.id} em ${er.source_node}: ${er.error_message}`)"
            >
              {{ isRepairing ? 'Testando :3334...' : 'Enviar p/ Hacker Sandbox' }}
            </button>
          </div>
        </div>
      </template>

      <div class="mc-section-lbl">LIÇÕES APRENDIDAS (ACERTOS E ERROS)</div>
      <div v-for="ls in filteredLessons" :key="'ls-' + ls.id" class="mc-card" :class="ls.outcome_type === 'erro' ? 'is-err' : 'is-ok'">
        <div class="mc-card-top">
          <span class="mc-badge" :class="ls.outcome_type === 'erro' ? 'error' : 'ok'">
            {{ ls.outcome_type === 'erro' ? 'ERRO EVITAR' : 'ACERTO' }}
          </span>
          <strong class="mc-agent">{{ ls.domain }}</strong>
          <span class="mc-ms">{{ ls.hit_count }}x</span>
        </div>
        <div class="mc-kv resp">{{ ls.conduct_rule }}</div>
      </div>
    </div>

    <!-- CONTEÚDO 3: AGENTE HACKER SÊNIOR & SANDBOX :3334 -->
    <div v-if="activeTab === 'hacker'" class="mc-body">
      <div class="mc-sandbox-bar">
        <div>
          <div class="mc-sbx-title">SANDBOX ISOLADO (:3334)</div>
          <div class="mc-sbx-state">
            {{ isRepairing || summary.sandbox?.busy ? 'Compilando e testando patch...' : 'Pronto para auto-reparo full-stack' }}
          </div>
        </div>
        <span class="mc-sbx-led" :class="{ busy: isRepairing || summary.sandbox?.busy }"></span>
      </div>

      <div class="mc-hacker-actions">
        <button
          type="button"
          class="mc-primary-btn"
          :disabled="isRepairing"
          @click="triggerSandboxRepair('', 'Analise os erros mais críticos recentes em src/ e gere um patch validado no Sandbox :3334.')"
        >
          {{ isRepairing ? 'Executando no Sandbox...' : 'Auto-Reparar Erros (Sandbox)' }}
        </button>
        <button
          type="button"
          class="mc-secondary-btn"
          :disabled="isRepairing"
          @click="triggerHackerMode('full_system_gap_audit')"
        >
          Auditoria Sênior
        </button>
      </div>

      <div class="mc-section-lbl">PROPOSTAS & PATCHES DO AGENTE HACKER</div>
      <div v-if="hackerProposals.length === 0" class="mc-empty">Nenhuma proposta registrada ainda.</div>
      <div
        v-for="pr in hackerProposals"
        :key="pr.id"
        class="mc-card"
        :class="pr.status === 'WAITING' ? 'is-warn' : pr.status === 'APPROVED' ? 'is-ok' : 'is-muted'"
      >
        <div class="mc-card-top">
          <span class="mc-badge" :class="pr.status === 'WAITING' ? 'warn' : pr.status === 'APPROVED' ? 'ok' : 'error'">
            {{ pr.status }}
          </span>
          <strong class="mc-agent">#{{ pr.id }} {{ pr.agent_name }}</strong>
        </div>
        <div class="mc-kv resp">{{ pr.approval_prompt }}</div>
        <div v-if="extractPatchedFiles(pr).length > 0" class="mc-files">
          <code v-for="fp in extractPatchedFiles(pr)" :key="fp">{{ fp }}</code>
        </div>
        <div v-if="pr.status === 'WAITING'" class="mc-decision-row">
          <button type="button" class="mc-approve-btn" :disabled="decidingId === pr.id" @click="decideProposal(pr.id, 'approve')">
            {{ decidingId === pr.id ? 'Aplicando...' : 'Aprovar & Aplicar' }}
          </button>
          <button type="button" class="mc-reject-btn" :disabled="decidingId === pr.id" @click="decideProposal(pr.id, 'reject')">
            Rejeitar
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { liveTrace3D } from '../composables/useMemoryOrbs';

const emit = defineEmits<{ (e: 'focus-agent', slugOrName: string): void }>();

const isOpen = ref(typeof window !== 'undefined' && window.innerWidth >= 1080);
const activeTab = ref<'pipeline' | 'logs' | 'hacker'>('pipeline');
const logFilter = ref<'all' | 'error' | 'ok'>('all');
const loading = ref(false);
const isRepairing = ref(false);
const decidingId = ref<number | null>(null);
const actionFeedback = ref('');

const summary = ref<any>({ okRuns: 0, errorRuns: 0, openLedger: 0, waitingProposals: 0, sandbox: { busy: false } });
const pipelineRuns = ref<any[]>([]);
const errorLogs = ref<any[]>([]);
const conductLessons = ref<any[]>([]);
const hackerProposals = ref<any[]>([]);

const liveTrace = computed(() => (Array.isArray(liveTrace3D.value) ? liveTrace3D.value : []));
const alertBadgeCount = computed(() => Number(summary.value.waitingProposals || 0) + Number(summary.value.errorRuns || 0));
const filteredLessons = computed(() => {
  if (logFilter.value === 'error') return conductLessons.value.filter((l) => l.outcome_type === 'erro');
  if (logFilter.value === 'ok') return conductLessons.value.filter((l) => l.outcome_type !== 'erro');
  return conductLessons.value;
});

function authHeaders(): Record<string, string> {
  const tok = localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jwt_token') || localStorage.getItem('token') || '';
  return tok ? { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` } : { 'Content-Type': 'application/json' };
}

function toggleOpen() {
  isOpen.value = !isOpen.value;
  if (isOpen.value) fetchMissionData();
}

function emitFocusAgent(slugOrName: string) {
  if (slugOrName) emit('focus-agent', slugOrName);
}

function formatTime(ts?: string) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch { return ''; }
}

function extractPatchedFiles(pr: any): string[] {
  try {
    const pld = typeof pr.input_payload === 'string' ? JSON.parse(pr.input_payload) : (pr.input_payload || {});
    const patches = pld?.exact_change?.file_patches || pld?.file_patches || [];
    if (Array.isArray(patches)) return patches.map((x: any) => String(x.path || '')).filter(Boolean);
  } catch {}
  return [];
}

async function fetchMissionData() {
  loading.value = true;
  try {
    const res = await fetch('/api/v1/observability/mission-control', { headers: authHeaders() });
    if (!res.ok) return;
    const j = await res.json();
    if (j?.success) {
      summary.value = j.summary || summary.value;
      pipelineRuns.value = Array.isArray(j.pipelineRuns) ? j.pipelineRuns : [];
      errorLogs.value = Array.isArray(j.errorLogs) ? j.errorLogs : [];
      conductLessons.value = Array.isArray(j.conductLessons) ? j.conductLessons : [];
      hackerProposals.value = Array.isArray(j.hackerProposals) ? j.hackerProposals : [];
    }
  } catch {} finally {
    loading.value = false;
  }
}

async function triggerSandboxRepair(targetSlug: string, instruction: string) {
  isRepairing.value = true;
  activeTab.value = 'hacker';
  actionFeedback.value = 'Agente Hacker Sênior analisando src/ e validando correção na porta :3334...';
  try {
    const res = await fetch('/api/v1/observability/hacker/repair', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ mode: 'auto_repair_sandbox', target_slug: targetSlug || undefined, custom_instruction: instruction })
    });
    const j = await res.json();
    actionFeedback.value = j?.data?.message || j?.data?.root_cause || j?.error || 'Ciclo concluído.';
    await fetchMissionData();
  } catch (e: any) {
    actionFeedback.value = `Falha ao acionar Sandbox: ${e?.message || e}`;
  } finally {
    isRepairing.value = false;
  }
}

async function triggerHackerMode(mode: string) {
  isRepairing.value = true;
  actionFeedback.value = `Executando ${mode}...`;
  try {
    const res = await fetch('/api/v1/observability/hacker/repair', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ mode, custom_instruction: 'Auditoria completa de erros e oportunidades de melhoria.' })
    });
    const j = await res.json();
    actionFeedback.value = String(j?.data?.senior_report || j?.data?.message || 'Auditoria finalizada.').slice(0, 220);
    await fetchMissionData();
  } catch (e: any) {
    actionFeedback.value = `Erro: ${e?.message || e}`;
  } finally {
    isRepairing.value = false;
  }
}

async function decideProposal(id: number, action: 'approve' | 'reject') {
  decidingId.value = id;
  actionFeedback.value = action === 'approve' ? `Aplicando Proposta #${id} com build e rollback seguro...` : `Rejeitando Proposta #${id}...`;
  try {
    const res = await fetch(`/api/v1/observability/hacker/proposals/${id}/decision`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ action })
    });
    const j = await res.json();
    actionFeedback.value = j?.summary || j?.message || (j?.success ? 'Decisão aplicada.' : 'Falha na operação.');
    await fetchMissionData();
  } catch (e: any) {
    actionFeedback.value = `Erro na decisão: ${e?.message || e}`;
  } finally {
    decidingId.value = null;
  }
}

let pollId: any = null;
onMounted(() => {
  fetchMissionData();
  pollId = setInterval(() => {
    if (!document.hidden && isOpen.value) fetchMissionData();
  }, 12000);
});
onUnmounted(() => { if (pollId) clearInterval(pollId); });

defineExpose({ refresh: fetchMissionData, open: () => { isOpen.value = true; fetchMissionData(); } });
</script>

<style scoped>
.mc-edge-toggle {
  position: fixed; left: 0; top: 50%; transform: translateY(-50%); z-index: 48;
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding: 12px 7px; border-radius: 0 14px 14px 0;
  background: rgba(7, 12, 24, 0.82); border: 1px solid rgba(56, 189, 248, 0.28); border-left: none;
  color: #cbd5e1; cursor: pointer; backdrop-filter: blur(18px);
  box-shadow: 6px 0 24px rgba(0, 0, 0, 0.55); transition: all 0.2s ease;
}
.mc-edge-toggle:hover { color: #f8fafc; border-color: rgba(56, 189, 248, 0.6); padding-right: 10px; }
.mc-edge-label { font-size: 9px; font-weight: 700; letter-spacing: 0.16em; writing-mode: vertical-rl; }
.mc-edge-badge {
  min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px;
  background: #f59e0b; color: #1e1b4b; font-size: 9.5px; font-weight: 800;
  display: flex; align-items: center; justify-content: center;
}

.mc-drawer {
  position: fixed; left: 10px; top: 82px; bottom: 96px; width: min(336px, calc(100vw - 20px));
  z-index: 47; display: flex; flex-direction: column;
  background: rgba(6, 11, 22, 0.84);
  border: 1px solid rgba(148, 163, 184, 0.16); border-top-color: rgba(226, 232, 240, 0.22);
  border-radius: 20px; backdrop-filter: blur(22px);
  box-shadow: 0 20px 54px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  transform: translateX(calc(-100% - 24px)); opacity: 0; pointer-events: none;
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease;
  overflow: hidden;
}
.mc-drawer.open { transform: translateX(0); opacity: 1; pointer-events: auto; }

.mc-header {
  display: flex; justify-content: space-between; align-items: center;
  padding: 12px 14px 10px; border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}
.mc-title-group { display: flex; align-items: center; gap: 9px; }
.mc-pulse-dot { width: 7px; height: 7px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 10px #38bdf8; }
.mc-pulse-dot.busy { background: #f59e0b; box-shadow: 0 0 12px #f59e0b; }
.mc-title { font-size: 10.5px; font-weight: 700; letter-spacing: 0.2em; color: #e2e8f0; }
.mc-sub { font-size: 9px; letter-spacing: 0.06em; color: #64748b; margin-top: 2px; font-variant-numeric: tabular-nums; }
.mc-header-actions { display: flex; gap: 5px; }
.mc-mini-btn {
  width: 26px; height: 26px; border-radius: 8px; border: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(15, 23, 42, 0.7); color: #94a3b8; display: flex; align-items: center; justify-content: center; cursor: pointer;
}
.mc-mini-btn:hover { color: #f8fafc; border-color: rgba(56, 189, 248, 0.45); }

.mc-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; padding: 8px 10px; border-bottom: 1px solid rgba(148, 163, 184, 0.1); }
.mc-tabs button {
  padding: 6px 4px; border-radius: 9px; border: 1px solid transparent; background: transparent;
  color: #94a3b8; font-size: 11px; font-weight: 600; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
}
.mc-tabs button.active { background: rgba(56, 189, 248, 0.14); border-color: rgba(56, 189, 248, 0.35); color: #e0f2fe; }
.mc-pill { padding: 1px 5px; border-radius: 999px; font-size: 9px; font-weight: 700; }
.mc-pill.err { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
.mc-pill.warn { background: rgba(245, 158, 11, 0.22); color: #fde68a; }

.mc-feedback { margin: 8px 10px 0; padding: 8px 10px; border-radius: 10px; background: rgba(14, 165, 233, 0.14); border: 1px solid rgba(56, 189, 248, 0.35); font-size: 11px; color: #bae6fd; line-height: 1.35; }

.mc-body { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.mc-section-lbl { font-size: 9px; font-weight: 700; letter-spacing: 0.14em; color: #64748b; margin-top: 2px; }
.mc-empty { font-size: 11px; color: #64748b; text-align: center; padding: 18px 8px; }

.mc-live-card { padding: 10px; border-radius: 12px; background: rgba(14, 165, 233, 0.08); border: 1px solid rgba(56, 189, 248, 0.28); }
.mc-trace-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.mc-trace-step { display: flex; align-items: center; gap: 8px; font-size: 11px; color: #e2e8f0; cursor: pointer; }
.mc-step-num { width: 18px; height: 18px; border-radius: 50%; font-size: 9.5px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
.mc-step-num.ok { background: #10b981; color: #022c22; }
.mc-step-num.tool { background: #fbbf24; color: #451a03; }
.mc-step-num.err { background: #ef4444; color: #fff; }
.mc-step-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mc-step-kind { font-size: 8.5px; letter-spacing: 0.08em; color: #64748b; }

.mc-card {
  padding: 10px; border-radius: 12px; background: rgba(11, 18, 34, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.14); display: flex; flex-direction: column; gap: 5px;
  cursor: pointer; transition: border-color 0.18s ease;
}
.mc-card:hover { border-color: rgba(56, 189, 248, 0.35); }
.mc-card.is-err { border-left: 2.5px solid #ef4444; }
.mc-card.is-ok { border-left: 2.5px solid #10b981; }
.mc-card.is-warn { border-left: 2.5px solid #f59e0b; }
.mc-card.is-muted { opacity: 0.62; }

.mc-card-top { display: flex; align-items: center; gap: 6px; }
.mc-badge { font-size: 8.5px; font-weight: 700; letter-spacing: 0.08em; padding: 2px 6px; border-radius: 6px; }
.mc-badge.ok { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; }
.mc-badge.error { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
.mc-badge.warn { background: rgba(245, 158, 11, 0.22); color: #fde68a; }
.mc-agent { flex: 1; font-size: 11.5px; color: #f1f5f9; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mc-ms { font-size: 9.5px; color: #64748b; font-variant-numeric: tabular-nums; }
.mc-route { font-size: 10px; color: #7dd3fc; font-family: ui-monospace, monospace; word-break: break-word; }
.mc-kv { font-size: 10.5px; color: #94a3b8; line-height: 1.35; word-break: break-word; }
.mc-kv span { color: #cbd5e1; font-weight: 600; }
.mc-kv.resp { color: #cbd5e1; }
.mc-card-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 2px; font-size: 9.5px; color: #64748b; }

.mc-fix-btn {
  padding: 4px 8px; border-radius: 7px; border: 1px solid rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.14); color: #fde68a; font-size: 10px; font-weight: 600; cursor: pointer;
}
.mc-fix-btn:hover { background: rgba(245, 158, 11, 0.26); }

.mc-filter-row { display: flex; gap: 5px; }
.mc-filter-row button {
  flex: 1; padding: 5px; border-radius: 8px; border: 1px solid rgba(148, 163, 184, 0.15);
  background: rgba(15, 23, 42, 0.6); color: #94a3b8; font-size: 10.5px; cursor: pointer;
}
.mc-filter-row button.active { border-color: rgba(56, 189, 248, 0.5); color: #e0f2fe; background: rgba(14, 165, 233, 0.16); }

.mc-sandbox-bar {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 12px; border-radius: 12px;
  background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(56, 189, 248, 0.22);
}
.mc-sbx-title { font-size: 9.5px; font-weight: 700; letter-spacing: 0.14em; color: #38bdf8; }
.mc-sbx-state { font-size: 10.5px; color: #cbd5e1; margin-top: 2px; }
.mc-sbx-led { width: 9px; height: 9px; border-radius: 50%; background: #10b981; box-shadow: 0 0 10px #10b981; }
.mc-sbx-led.busy { background: #f59e0b; box-shadow: 0 0 12px #f59e0b; }

.mc-hacker-actions { display: grid; grid-template-columns: 1.4fr 1fr; gap: 6px; }
.mc-primary-btn {
  padding: 8px 10px; border-radius: 10px; border: none; cursor: pointer;
  background: linear-gradient(135deg, #38bdf8, #0284c7); color: #031525; font-size: 11px; font-weight: 700;
}
.mc-secondary-btn {
  padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(15, 23, 42, 0.75); color: #e2e8f0; font-size: 11px; font-weight: 600; cursor: pointer;
}
.mc-files { display: flex; flex-wrap: wrap; gap: 4px; }
.mc-files code { font-size: 9.5px; padding: 2px 6px; border-radius: 6px; background: rgba(2, 6, 23, 0.85); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.2); }

.mc-decision-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 4px; }
.mc-approve-btn { padding: 7px; border-radius: 8px; border: none; background: #10b981; color: #022c22; font-size: 11px; font-weight: 700; cursor: pointer; }
.mc-reject-btn { padding: 7px; border-radius: 8px; border: 1px solid rgba(248, 113, 113, 0.4); background: rgba(127, 29, 29, 0.3); color: #fecaca; font-size: 11px; font-weight: 600; cursor: pointer; }
</style>
