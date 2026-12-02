<template>
  <div class="card" style="display:flex;flex-direction:column;gap:18px;">
    <div class="tier-header-info">
      <div>
        <h3>👁️ Memória Visual, Perfis, Veículos & Rotinas</h3>
        <p>Identificação automática com custo zero para entidades conhecidas, retenção de 189 dias para visitantes e aprendizagem noturna de horários.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button @click="carregarTudo" class="btn-secondary" :disabled="carregando">
          {{ carregando ? '⏳ Atualizando...' : '🔄 Atualizar Dados' }}
        </button>
        <button @click="executarMineradorRotinas" class="btn-test" :disabled="minerando">
          {{ minerando ? '⏳ Minerando...' : '⚡ Minerar Rotinas (0 Tokens)' }}
        </button>
      </div>
    </div>

    <!-- 1. FILA DE DESCONHECIDOS AGUARDANDO CLASSIFICAÇÃO -->
    <div v-if="pendentes.length > 0" style="background:#020617;border:1px solid #f59e0b;border-radius:10px;padding:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        <strong style="color:#fbbf24;font-size:0.9rem;">
          🆕 Novos Perfis / Veículos Detetados ({{ pendentes.length }} aguardando classificação — retidos por 189 dias)
        </strong>
        <button @click="limparPendentes" class="btn-secondary" style="padding:4px 10px;font-size:0.75rem;border-color:#f59e0b;color:#fbbf24;">
          🧹 Limpar Pendentes
        </button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:12px;">
        <div
          v-for="item in pendentes"
          :key="item.id"
          style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:8px;"
        >
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="category-badge">{{ (item.inferred_category || 'visitante').toUpperCase() }}</span>
            <small style="color:#94a3b8;">{{ item.camera_id }} • {{ formatarDataHora(item.created_at) }}</small>
          </div>
          <img
            :src="'/api/v1/vision/snapshot/' + item.id"
            @error="($event.target as HTMLImageElement).style.display = 'none'"
            style="width:100%;max-height:175px;object-fit:cover;border-radius:6px;border:1px solid #334155;background:#020617;"
            alt="Captura da câmara"
          />
          <div style="display:flex;flex-wrap:wrap;gap:5px;font-size:0.72rem;">
            <span v-if="item.dossier?.person?.gender_age_estimate" style="background:#1e293b;color:#e2e8f0;padding:2px 7px;border-radius:4px;">
              👤 {{ item.dossier.person.gender_age_estimate }}
            </span>
            <span v-if="item.dossier?.person?.clothing_description && item.dossier.person.clothing_description !== 'Não detalhada'" style="background:#172554;color:#93c5fd;padding:2px 7px;border-radius:4px;">
              👕 {{ item.dossier.person.clothing_description }}
            </span>
            <span v-if="item.dossier?.vehicle?.detected && item.dossier?.vehicle?.vehicle_type !== 'nenhum'" style="background:#064e3b;color:#6ee7b7;padding:2px 7px;border-radius:4px;">
              🚘 {{ item.dossier.vehicle.brand_model_estimate }} ({{ item.dossier.vehicle.color }})
            </span>
            <span v-if="item.plate_read" style="background:#312e81;color:#c7d2fe;padding:2px 7px;border-radius:4px;font-weight:700;">
              🪪 {{ item.plate_read }}
            </span>
          </div>
          <div style="font-size:0.8rem;color:#cbd5e1;line-height:1.4;">{{ item.dossier?.summary_pt || item.summary_text }}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">
            <input
              v-model="item._nomeInput"
              placeholder="Nome (ex: Dona Maria)"
              class="input-field"
              style="flex:1;min-width:130px;padding:6px 8px;font-size:0.78rem;"
            />
            <select
              v-model="item._catInput"
              class="input-field"
              style="width:125px;padding:6px 8px;font-size:0.78rem;"
            >
              <option value="residente">Residente</option>
              <option value="familiar">Familiar</option>
              <option value="funcionario">Funcionário</option>
              <option value="entregador">Entregador</option>
              <option value="visitante">Visitante</option>
            </select>
            <button @click="confirmarPendente(item)" class="btn-primary" style="padding:6px 10px;font-size:0.78rem;">
              ✅ Salvar
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 2. PERFIS E VEÍCULOS IDENTIFICADOS -->
    <div>
      <h4 style="margin:0 0 10px 0;color:#38bdf8;font-size:0.95rem;">
        🪪 Perfis & Placas Memorizadas ({{ perfis.length }} perfis • {{ veiculos.length }} veículos)
      </h4>
      <div v-if="perfis.length === 0 && veiculos.length === 0" class="empty-hint">
        Nenhum perfil ou veículo registado ainda. Assim que alguém ou um carro entrar no limite das câmaras, aparecerá aqui.
      </div>
      <div v-else style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr));gap:12px;">
        <div
          v-for="p in perfis"
          :key="'p-' + p.id"
          style="background:#020617;border:1px solid #1e293b;border-radius:9px;padding:12px;display:flex;flex-direction:column;gap:6px;"
        >
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span class="category-badge">{{ (p.category || 'visitante').toUpperCase() }}</span>
            <span
              :style="{
                fontSize: '0.7rem',
                padding: '2px 7px',
                borderRadius: '4px',
                background: p.is_permanent ? 'rgba(16,185,129,0.15)' : 'rgba(245,158,11,0.15)',
                color: p.is_permanent ? '#34d399' : '#fbbf24'
              }"
            >
              {{ p.is_permanent ? '♾️ Permanente' : '⏳ Expira ' + formatarData(p.expires_at) }}
            </span>
          </div>
          <strong style="color:#f8fafc;font-size:0.92rem;">{{ p.name }}</strong>
          <div v-if="p.role_detail" style="font-size:0.78rem;color:#94a3b8;">{{ p.role_detail }}</div>
          <div style="font-size:0.74rem;color:#64748b;margin-top:auto;">
            Passagens: <strong style="color:#cbd5e1;">{{ p.visit_count }}</strong> • Última: {{ formatarDataHora(p.last_seen_at) }}
          </div>
        </div>

        <div
          v-for="v in veiculos"
          :key="'v-' + v.id"
          style="background:#020617;border:1px solid #1e3a8a;border-radius:9px;padding:12px;display:flex;flex-direction:column;gap:6px;"
        >
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="background:#1e3a8a;color:#93c5fd;font-weight:800;font-size:0.76rem;padding:2px 8px;border-radius:4px;letter-spacing:0.06em;">
              🚘 {{ v.plate }}
            </span>
            <span style="font-size:0.7rem;color:#94a3b8;">{{ (v.vehicle_type || 'carro').toUpperCase() }}</span>
          </div>
          <strong style="color:#f8fafc;font-size:0.88rem;">{{ v.brand_model }} ({{ v.color }})</strong>
          <div style="font-size:0.76rem;color:#94a3b8;">
            Vínculo: <strong style="color:#e2e8f0;">{{ v.owner_name || v.inferred_category }}</strong>
          </div>
          <div style="font-size:0.74rem;color:#64748b;margin-top:auto;">
            Deteções: <strong style="color:#cbd5e1;">{{ v.visit_count }}</strong> • {{ v.is_permanent ? 'Permanente' : 'Expira ' + formatarData(v.expires_at) }}
          </div>
        </div>
      </div>
    </div>

    <!-- 3. ROTINAS APRENDIDAS AUTOMATICAMENTE -->
    <div>
      <h4 style="margin:0 0 10px 0;color:#34d399;font-size:0.95rem;">
        🕒 Rotinas Aprendidas Automaticamente ({{ rotinas.length }})
      </h4>
      <div v-if="rotinas.length === 0" class="empty-hint">
        O minerador noturno consolida automaticamente horários recorrentes às 03:00 (ou clique em "Minerar Rotinas" acima).
      </div>
      <div v-else style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:10px;">
        <div
          v-for="r in rotinas"
          :key="r.id"
          style="background:#020617;border:1px solid #065f46;border-radius:8px;padding:10px 12px;"
        >
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong style="color:#34d399;font-size:0.84rem;">{{ r.day_name }}</strong>
            <span style="font-size:0.72rem;color:#6ee7b7;">{{ String(r.window_start).slice(0,5) }} – {{ String(r.window_end).slice(0,5) }}</span>
          </div>
          <div style="color:#f8fafc;font-size:0.84rem;font-weight:600;">{{ r.entity_label }}</div>
          <div style="color:#94a3b8;font-size:0.72rem;margin-top:3px;">
            Perfil: {{ r.category }} • {{ r.sample_count }} ocorrências ({{ Math.round((r.confidence || 0.75) * 100) }}% conf.)
          </div>
        </div>
      </div>
    </div>

    <!-- 4. HISTÓRICO RECENTE DE CHEGADAS / PASSAGENS -->
    <div>
      <h4 style="margin:0 0 10px 0;color:#cbd5e1;font-size:0.95rem;">
        📋 Registo de Chegadas & Passagens Recentes ({{ eventos.length }})
      </h4>
      <div v-if="eventos.length === 0" class="empty-hint">Nenhuma passagem registada ainda.</div>
      <div v-else style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto;">
        <div
          v-for="ev in eventos"
          :key="ev.id"
          style="background:#020617;border:1px solid #1e293b;border-radius:7px;padding:8px 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:0.78rem;"
        >
          <div>
            <strong style="color:#f8fafc;">{{ ev.profile_name || (ev.plate_read ? 'Placa ' + ev.plate_read : 'Pessoa Desconhecida') }}</strong>
            <span style="color:#94a3b8;margin-left:6px;">({{ ev.detected_category }} • {{ ev.camera_id }})</span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span
              :style="{
                padding: '2px 6px',
                borderRadius: '4px',
                fontSize: '0.68rem',
                fontWeight: '700',
                background: ev.decision === 'SILENT_LOG_ONLY' ? 'rgba(16,185,129,0.15)' : 'rgba(56,189,248,0.15)',
                color: ev.decision === 'SILENT_LOG_ONLY' ? '#34d399' : '#38bdf8'
              }"
            >
              {{ ev.decision === 'SILENT_LOG_ONLY' ? '⚡ 0 Tokens (Conhecido)' : '🧠 Aprendizagem Ativa' }}
            </span>
            <span style="color:#64748b;">{{ formatarDataHora(ev.created_at) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';

const carregando = ref(false);
const minerando = ref(false);
const pendentes = ref<any[]>([]);
const perfis = ref<any[]>([]);
const veiculos = ref<any[]>([]);
const rotinas = ref<any[]>([]);
const eventos = ref<any[]>([]);

async function carregarTudo() {
  carregando.value = true;
  try {
    const [pendRes, profRes, rotRes, evRes] = await Promise.all([
      fetch('/api/v1/vision/pending').then((r) => r.json()).catch(() => ({})),
      fetch('/api/v1/vision/profiles').then((r) => r.json()).catch(() => ({})),
      fetch('/api/v1/vision/routines').then((r) => r.json()).catch(() => ({})),
      fetch('/api/v1/vision/events?limit=25').then((r) => r.json()).catch(() => ({}))
    ]);

    pendentes.value = (pendRes.pending || []).map((item: any) => ({
      ...item,
      _nomeInput: '',
      _catInput: item.inferred_category || 'visitante'
    }));
    perfis.value = profRes.profiles || [];
    veiculos.value = profRes.vehicles || [];
    rotinas.value = rotRes.routines || [];
    eventos.value = evRes.events || [];
  } finally {
    carregando.value = false;
  }
}

async function confirmarPendente(item: any) {
  const nome = (item._nomeInput || '').trim();
  if (!nome) {
    alert('Digite um nome para identificar este perfil.');
    return;
  }
  await fetch('/api/v1/vision/confirm-learning', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      queue_id: item.id,
      name: nome,
      category: item._catInput || 'visitante'
    })
  });
  await carregarTudo();
}

async function executarMineradorRotinas() {
  minerando.value = true;
  try {
    await fetch('/api/v1/vision/routines/mine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minSamples: 2 })
    });
    await carregarTudo();
  } finally {
    minerando.value = false;
  }
}

function formatarData(dt?: string) {
  if (!dt) return '-';
  try {
    return new Date(dt).toLocaleDateString('pt-BR');
  } catch {
    return dt;
  }
}

function formatarDataHora(dt?: string) {
  if (!dt) return '-';
  try {
    return new Date(dt).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return dt;
  }
}

onMounted(carregarTudo);
</script>
