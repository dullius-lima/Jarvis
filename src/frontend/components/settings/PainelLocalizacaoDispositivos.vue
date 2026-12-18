<template>
  <div class="geo-panel">
    <div class="geo-header">
      <div>
        <h3>📍 Radar &amp; Geolocalização dos Dispositivos</h3>
        <p>Visualize onde cada aparelho conectado está em tempo real, dispare localização sob demanda e abra o mapa.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="geo-btn-sync" @click="sincronizarNos" :disabled="sincronizandoNos">
          {{ sincronizandoNos ? '⏳ Gerando Nós...' : '🧩 Sincronizar Nós' }}
        </button>
        <button type="button" class="geo-btn-refresh" @click="carregarLocalizacoes" :disabled="carregando">
          {{ carregando ? '⏳ Atualizando...' : '🔄 Atualizar Radar' }}
        </button>
      </div>
    </div>

    <div v-if="syncFeedback" class="geo-sync-banner">{{ syncFeedback }}</div>

    <div v-if="dispositivosGeo.length === 0" class="geo-empty">
      Nenhum dispositivo autorizado com telemetria ainda.
    </div>

    <div class="geo-grid">
      <div v-for="d in dispositivosGeo" :key="d.device_id" class="geo-card">
        <div class="geo-card-top">
          <div class="geo-title">
            <span class="geo-dot" :class="{ on: d.online }"></span>
            <strong>{{ d.custom_name }}</strong>
            <span class="geo-type">{{ d.device_type }}</span>
          </div>
          <label class="geo-toggle" title="Ativar ou pausar envio de GPS deste aparelho">
            <input type="checkbox" :checked="d.location_sharing_enabled" @change="alternarPrivacidade(d, ($event.target as HTMLInputElement).checked)" />
            <span>{{ d.location_sharing_enabled ? 'GPS Ativo' : 'Pausado' }}</span>
          </label>
        </div>

        <div v-if="d.lat != null && d.lng != null" class="geo-body">
          <div class="geo-addr">📌 {{ d.address || `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` }}</div>
          <div v-if="d.node_key" class="geo-node-pill">🧩 Nó: <code>{{ d.node_key }}</code></div>
          <div class="geo-meta">
            <span>🎯 {{ d.accuracy != null ? `±${Math.round(d.accuracy)}m` : 'n/d' }}</span>
            <span>🛰️ {{ d.source || 'gps' }}</span>
            <span v-if="d.battery_level != null">🔋 {{ d.battery_level }}%</span>
            <span>🕒 {{ formatarHora(d.last_location_at) }}</span>
          </div>
        </div>
        <div v-else class="geo-body geo-no-loc">
          Ainda sem coordenadas registradas. Clique em <strong>Localizar Agora</strong> ou abra o app no aparelho com a permissão de Localização ativa.
        </div>

        <div class="geo-actions">
          <button
            type="button"
            class="geo-btn-locate"
            :disabled="localizandoId === d.device_id || !d.location_sharing_enabled"
            @click="localizarAgora(d)"
          >
            {{ localizandoId === d.device_id ? '🛰️ Buscando GPS...' : '📍 Localizar Agora' }}
          </button>
          <button
            v-if="d.lat != null && d.lng != null"
            type="button"
            class="geo-btn-map"
            @click="selecionarNoMapa(d)"
          >
            🗺️ Ver no Mapa
          </button>
          <a
            v-if="d.maps_url"
            :href="d.maps_url"
            target="_blank"
            rel="noopener"
            class="geo-btn-ext"
          >
            ↗️ Google Maps
          </a>
        </div>

        <div v-if="statusMsg[d.device_id]" class="geo-feedback">{{ statusMsg[d.device_id] }}</div>
      </div>
    </div>

    <div v-if="mapaSelecionado" class="geo-map-box">
      <div class="geo-map-bar">
        <div>
          <strong>🗺️ {{ mapaSelecionado.custom_name }}</strong>
          <span class="geo-map-sub"> — {{ mapaSelecionado.address || `${mapaSelecionado.lat}, ${mapaSelecionado.lng}` }}</span>
        </div>
        <button type="button" class="geo-btn-close" @click="mapaSelecionado = null">✕ Fechar Mapa</button>
      </div>
      <iframe
        class="geo-iframe"
        :src="montarUrlOsm(mapaSelecionado.lat, mapaSelecionado.lng)"
        loading="lazy"
        referrerpolicy="no-referrer"
      ></iframe>
      <div v-if="historico.length > 0" class="geo-history">
        <div class="geo-history-title">🕒 Últimas posições registradas ({{ historico.length }})</div>
        <div class="geo-history-list">
          <div v-for="h in historico.slice(0, 6)" :key="h.id" class="geo-history-item">
            <span>{{ formatarHora(h.recorded_at) }}</span>
            <span>{{ h.address || `${Number(h.lat).toFixed(5)}, ${Number(h.lng).toFixed(5)}` }}</span>
            <a :href="`https://www.google.com/maps?q=${h.lat},${h.lng}`" target="_blank" rel="noopener">Mapa ↗</a>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';

const dispositivosGeo = ref<any[]>([]);
const carregando = ref(false);
const sincronizandoNos = ref(false);
const syncFeedback = ref('');
const localizandoId = ref('');
const statusMsg = ref<Record<string, string>>({});
const mapaSelecionado = ref<any | null>(null);
const historico = ref<any[]>([]);
let timer: any = null;

function formatarHora(iso?: string) {
  if (!iso) return 'n/d';
  try {
    return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

function montarUrlOsm(lat: number, lng: number) {
  const d = 0.0045;
  const bbox = `${lng - d},${lat - d},${lng + d},${lat + d}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(`${lat},${lng}`)}`;
}


async function sincronizarNos() {
  sincronizandoNos.value = true;
  syncFeedback.value = '';
  try {
    const r = await fetch('/api/v1/devices/sync-nodes', { method: 'POST' });
    const j = await r.json();
    syncFeedback.value = j.success
      ? `✅ ${j.synced?.length || 0} nó(s) de geolocalização gerados e disponíveis no catálogo de conexões/Grafo 3D.`
      : `❌ ${j.error || 'Erro ao sincronizar nós'}`;
    await carregarLocalizacoes();
    setTimeout(() => { syncFeedback.value = ''; }, 5000);
  } catch (e: any) {
    syncFeedback.value = `❌ ${e.message}`;
  } finally {
    sincronizandoNos.value = false;
  }
}

async function carregarLocalizacoes() {
  carregando.value = true;
  try {
    const r = await fetch('/api/v1/devices/locations');
    const j = await r.json();
    if (j.success && Array.isArray(j.data)) {
      dispositivosGeo.value = j.data.filter((x: any) => x.status === 'approved');
      if (mapaSelecionado.value) {
        const atualizado = dispositivosGeo.value.find((x) => x.device_id === mapaSelecionado.value.device_id);
        if (atualizado && atualizado.lat != null) mapaSelecionado.value = atualizado;
      }
    }
  } catch {}
  carregando.value = false;
}

async function localizarAgora(d: any) {
  localizandoId.value = d.device_id;
  statusMsg.value[d.device_id] = 'Enviando comando de GPS em tempo real...';
  try {
    const r = await fetch(`/api/v1/devices/${encodeURIComponent(d.device_id)}/locate`, { method: 'POST' });
    const j = await r.json();
    statusMsg.value[d.device_id] = j.success
      ? (j.live ? '✅ Localização em tempo real recebida!' : 'ℹ️ Última posição conhecida carregada.')
      : `⚠️ ${j.message || j.error || 'Sem resposta do aparelho.'}`;
    await carregarLocalizacoes();
    const updated = dispositivosGeo.value.find((x) => x.device_id === d.device_id);
    if (updated && updated.lat != null) selecionarNoMapa(updated);
  } catch (e: any) {
    statusMsg.value[d.device_id] = `❌ ${e.message}`;
  } finally {
    localizandoId.value = '';
    setTimeout(() => delete statusMsg.value[d.device_id], 4500);
  }
}

async function selecionarNoMapa(d: any) {
  mapaSelecionado.value = d;
  historico.value = [];
  try {
    const r = await fetch(`/api/v1/devices/${encodeURIComponent(d.device_id)}/locations/history?limit=15`);
    const j = await r.json();
    if (j.success && Array.isArray(j.data)) historico.value = j.data;
  } catch {}
}

async function alternarPrivacidade(d: any, enabled: boolean) {
  d.location_sharing_enabled = enabled;
  await fetch(`/api/v1/devices/${encodeURIComponent(d.device_id)}/location-sharing`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled })
  });
}

onMounted(() => {
  carregarLocalizacoes();
  timer = setInterval(carregarLocalizacoes, 15000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.geo-panel { background: #0b1220; border: 1px solid #1e3a5f; border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 14px; margin-bottom: 16px; }
.geo-header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
.geo-header h3 { margin: 0; font-size: 1.05rem; color: #38bdf8; }
.geo-header p { margin: 3px 0 0; font-size: 0.8rem; color: #94a3b8; }
.geo-btn-refresh { background: #0f172a; color: #38bdf8; border: 1px solid #334155; border-radius: 8px; padding: 7px 12px; font-weight: 700; cursor: pointer; font-size: 0.8rem; }
.geo-empty { color: #94a3b8; font-size: 0.84rem; text-align: center; padding: 14px; }
.geo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr)); gap: 12px; }
.geo-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.geo-card-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.geo-title { display: flex; align-items: center; gap: 7px; font-size: 0.9rem; color: #f8fafc; }
.geo-dot { width: 9px; height: 9px; border-radius: 50%; background: #475569; }
.geo-dot.on { background: #10b981; box-shadow: 0 0 8px #10b981; }
.geo-type { font-size: 0.68rem; text-transform: uppercase; background: #1e293b; color: #94a3b8; padding: 2px 6px; border-radius: 6px; }
.geo-toggle { display: flex; align-items: center; gap: 5px; font-size: 0.72rem; color: #cbd5e1; cursor: pointer; }
.geo-body { font-size: 0.8rem; color: #e2e8f0; display: flex; flex-direction: column; gap: 5px; }
.geo-no-loc { color: #94a3b8; font-size: 0.78rem; }
.geo-addr { line-height: 1.35; }
.geo-meta { display: flex; flex-wrap: wrap; gap: 8px; font-size: 0.72rem; color: #94a3b8; }
.geo-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
.geo-btn-locate { flex: 1; background: #0284c7; color: #fff; border: none; border-radius: 7px; padding: 7px 10px; font-size: 0.76rem; font-weight: 700; cursor: pointer; }
.geo-btn-locate:disabled { opacity: 0.5; cursor: not-allowed; }
.geo-btn-map { background: #1e293b; color: #38bdf8; border: 1px solid #334155; border-radius: 7px; padding: 7px 10px; font-size: 0.76rem; font-weight: 700; cursor: pointer; }
.geo-btn-ext { background: #064e3b; color: #6ee7b7; border-radius: 7px; padding: 7px 10px; font-size: 0.76rem; font-weight: 700; text-decoration: none; }
.geo-feedback { font-size: 0.75rem; color: #34d399; }
.geo-map-box { background: #020617; border: 1px solid #38bdf8; border-radius: 12px; overflow: hidden; }
.geo-map-bar { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: #0f172a; font-size: 0.84rem; gap: 8px; flex-wrap: wrap; }
.geo-map-sub { color: #94a3b8; font-size: 0.78rem; }
.geo-btn-close { background: #1e293b; color: #f8fafc; border: 1px solid #334155; border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 0.76rem; }
.geo-iframe { width: 100%; height: 320px; border: 0; display: block; }
.geo-history { padding: 10px 14px; border-top: 1px solid #1e293b; }
.geo-history-title { font-size: 0.78rem; font-weight: 700; color: #94a3b8; margin-bottom: 6px; }
.geo-history-list { display: flex; flex-direction: column; gap: 5px; }
.geo-history-item { display: flex; justify-content: space-between; gap: 10px; font-size: 0.76rem; color: #cbd5e1; border-bottom: 1px dashed #1e293b; padding-bottom: 4px; }
.geo-history-item a { color: #38bdf8; text-decoration: none; white-space: nowrap; }
.geo-btn-sync { background: #064e3b; color: #6ee7b7; border: 1px solid #10b981; border-radius: 8px; padding: 7px 12px; font-weight: 700; cursor: pointer; font-size: 0.8rem; }
.geo-sync-banner { background: rgba(16, 185, 129, 0.14); border: 1px solid #10b981; color: #a7f3d0; padding: 8px 12px; border-radius: 8px; font-size: 0.78rem; }
.geo-node-pill { font-size: 0.72rem; color: #38bdf8; background: #020617; border: 1px solid #1e3a5f; padding: 3px 8px; border-radius: 6px; width: fit-content; }
.geo-node-pill code { color: #7dd3fc; }
</style>
