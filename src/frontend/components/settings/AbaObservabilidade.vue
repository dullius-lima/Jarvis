<template>
  <section class="tab-section obs-wrap">
    <header class="section-header">
      <div>
        <h1>📊 Performance Multi-LLM &amp; Gastos Pessoais</h1>
        <p>Telemetria ao vivo do Orquestrador, Circuit Breaker dos provedores, Cache Semântico e despesas registadas por voz.</p>
      </div>
      <button @click="carregarTudo" class="btn-secondary" :disabled="loading">
        {{ loading ? '⏳ A atualizar...' : '🔄 Atualizar Agora' }}
      </button>
    </header>

    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="kpi-label">Cérebro Ativo</span>
        <strong class="kpi-val cyan">{{ (data.llm.activeProvider || '-').toUpperCase() }}</strong>
        <small>{{ data.llm.activeModel }}</small>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Latência Média (7d)</span>
        <strong class="kpi-val">{{ (data.kpis.globalAvgMs / 1000).toFixed(2) }}s</strong>
        <small>{{ data.kpis.totalRuns7d }} execuções nos últimos 7 dias</small>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Cache Semântico / 0-Tokens</span>
        <strong class="kpi-val green">{{ data.kpis.semanticCacheHits }} hits</strong>
        <small>{{ data.kpis.semanticCacheRoutes }} rotas | {{ data.kpis.zeroTokenPct }}% rotas rápidas</small>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Gastos no Mês</span>
        <strong class="kpi-val amber">{{ formatBRL(data.expenses.monthTotal) }}</strong>
        <small>Modo Condução: {{ data.kpis.drivingModeActive ? '🚗 ATIVO' : 'Desligado' }}</small>
      </div>
    </div>

    <div class="card">
      <h3>🛡️ Saúde dos Provedores (Circuit Breaker Multi-LLM)</h3>
      <div class="prov-grid">
        <div v-for="p in data.llm.providersHealth" :key="p.provider" class="prov-pill" :class="p.status">
          <span class="dot"></span>
          <strong>{{ p.provider.toUpperCase() }}</strong>
          <small>{{ p.status === 'cooldown' ? `Cooldown ${p.cooldownRemainingSec}s` : 'Saudável' }}</small>
        </div>
      </div>
    </div>

    <div class="split-grid">
      <div class="card">
        <h3>⚡ Latência &amp; Execuções por Agente (7 dias)</h3>
        <div v-if="!data.agentsPerformance.length" class="empty-hint">Sem execuções registadas nos últimos 7 dias.</div>
        <div v-else class="table-wrap">
          <table class="obs-table">
            <thead>
              <tr><th>Agente / Rota</th><th>Execuções</th><th>Média</th><th>Erros</th></tr>
            </thead>
            <tbody>
              <tr v-for="a in data.agentsPerformance" :key="a.agent_name">
                <td>{{ a.agent_name }}</td>
                <td>{{ a.runs }}</td>
                <td>{{ (a.avg_ms / 1000).toFixed(2) }}s</td>
                <td :class="{ 'err-cell': a.errors > 0 }">{{ a.errors }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>💸 Gastos Pessoais do Mês (Por Categoria)</h3>
        <div v-if="!data.expenses.byCategory.length" class="empty-hint">
          Nenhum gasto lançado este mês. Diga: "Jarvis, gastei 45 reais no almoço".
        </div>
        <div v-else class="cat-list">
          <div v-for="c in data.expenses.byCategory" :key="c.category" class="cat-row">
            <span><strong>{{ c.category }}</strong> ({{ c.qtd }}x)</span>
            <span class="amber">{{ formatBRL(c.total) }}</span>
          </div>
        </div>

        <h4 style="margin-top: 16px;">Últimos Lançamentos</h4>
        <div v-if="!data.expenses.recent.length" class="empty-hint">Sem lançamentos recentes.</div>
        <div v-else class="exp-list">
          <div v-for="e in data.expenses.recent" :key="e.id" class="exp-item">
            <div>
              <strong>{{ formatBRL(e.amount) }}</strong> — {{ e.description }}
              <small class="muted">{{ e.category }} • {{ e.date_br }}{{ e.payment_method ? ' • ' + e.payment_method : '' }}</small>
            </div>
            <button @click="excluirGasto(e.id)" class="btn-del" title="Remover">✕</button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';

const loading = ref(false);
const data = ref<any>({
  llm: { activeProvider: '-', activeModel: '-', providersHealth: [] },
  kpis: { totalRuns7d: 0, fastZeroTokenRuns: 0, zeroTokenPct: 0, globalAvgMs: 0, semanticCacheRoutes: 0, semanticCacheHits: 0, drivingModeActive: false },
  agentsPerformance: [],
  expenses: { monthTotal: 0, byCategory: [], recent: [] }
});

function formatBRL(v: number) {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

async function carregarTudo() {
  loading.value = true;
  try {
    const res = await fetch('/api/v1/observability/performance');
    const json = await res.json();
    if (json?.success) data.value = json;
  } catch (e) {
    console.error('Erro ao carregar observabilidade:', e);
  } finally {
    loading.value = false;
  }
}

async function excluirGasto(id: number) {
  if (!confirm('Remover este lançamento de gasto?')) return;
  try {
    await fetch(`/api/v1/observability/expenses/${id}`, { method: 'DELETE' });
    await carregarTudo();
  } catch {}
}

onMounted(carregarTudo);
</script>

<style scoped>
.obs-wrap { display: flex; flex-direction: column; gap: 16px; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.kpi-card { background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 4px; }
.kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #94a3b8; }
.kpi-val { font-size: 20px; color: #e2e8f0; }
.cyan { color: #38bdf8; }
.green { color: #34d399; }
.amber { color: #fbbf24; }
.prov-grid { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; }
.prov-pill { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 999px; background: #0f172a; border: 1px solid #334155; font-size: 12px; }
.prov-pill.healthy .dot { width: 8px; height: 8px; border-radius: 50%; background: #34d399; }
.prov-pill.cooldown { border-color: #f59e0b; }
.prov-pill.cooldown .dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
.split-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
.table-wrap { overflow-x: auto; }
.obs-table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 8px; }
.obs-table th, .obs-table td { text-align: left; padding: 8px 6px; border-bottom: 1px solid rgba(148, 163, 184, 0.15); }
.err-cell { color: #f87171; font-weight: 700; }
.cat-list, .exp-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.cat-row, .exp-item { display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; border-radius: 8px; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(148, 163, 184, 0.15); font-size: 12.5px; }
.muted { display: block; font-size: 11px; color: #94a3b8; }
.btn-del { background: transparent; border: 1px solid #ef4444; color: #f87171; border-radius: 6px; padding: 2px 7px; cursor: pointer; }
.empty-hint { color: #94a3b8; font-size: 12.5px; padding: 10px 0; }
</style>
