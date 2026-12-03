<template>
  <div style="display:flex;flex-direction:column;gap:14px;margin-top:12px;">
    <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
      <div>
        <h3 style="margin:0 0 4px 0;">👁️ Memória Visual, Perfis, Veículos & Rotinas</h3>
        <p style="margin:0;color:#94a3b8;font-size:0.8rem;">Fotos ficam visíveis por 24h para identificação e são apagadas automaticamente; perfis salvos permanecem.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button @click="carregarTudo" class="btn-secondary" :disabled="carregando">{{ carregando ? '⏳ Atualizando...' : '🔄 Atualizar' }}</button>
        <button @click="executarMineradorRotinas" class="btn-test" :disabled="minerando">{{ minerando ? '⏳ Minerando...' : '⚡ Minerar Rotinas' }}</button>
      </div>
    </div>

    <div v-if="pendentes.length > 0" style="background:#020617;border:1px solid #f59e0b;border-radius:10px;padding:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        <strong style="color:#fbbf24;font-size:0.88rem;">🆕 Capturas Aguardando Nomeação ({{ pendentes.length }})</strong>
        <button @click="limparPendentes" style="background:#dc2626;color:#fff;border:none;padding:6px 12px;border-radius:6px;font-size:0.78rem;font-weight:700;cursor:pointer;">🧹 Limpar Tudo</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:12px;">
        <div v-for="item in pendentes" :key="item.id" style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span class="category-badge">{{ (item.inferred_category || 'visitante').toUpperCase() }}</span>
            <small style="color:#94a3b8;">{{ item.camera_id }} • {{ formatarDataHora(item.created_at) }}</small>
            <button @click="descartarItem(item.id)" title="Descartar captura" style="background:rgba(239,68,68,0.2);color:#fca5a5;border:1px solid #ef4444;border-radius:5px;padding:2px 8px;font-size:0.75rem;cursor:pointer;">🗑️ Descartar</button>
          </div>
          <div @click="fotoAmpliada = '/api/v1/vision/snapshot/' + item.id" style="position:relative;cursor:zoom-in;background:#020617;border:1px solid #334155;border-radius:6px;overflow:hidden;">
            <img :src="'/api/v1/vision/snapshot/' + item.id" @error="($event.target as HTMLImageElement).style.display='none'" style="width:100%;max-height:290px;object-fit:contain;display:block;" alt="Captura" />
            <span style="position:absolute;bottom:6px;right:6px;background:rgba(2,6,23,0.85);color:#38bdf8;font-size:0.7rem;padding:2px 7px;border-radius:4px;">🔍 Toque para ampliar</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;font-size:0.74rem;">
            <span v-if="item.dossier?.person?.gender_age_estimate" style="background:#1e293b;color:#e2e8f0;padding:3px 7px;border-radius:4px;">👤 {{ item.dossier.person.gender_age_estimate }}</span>
            <span v-if="item.dossier?.person?.clothing_description && item.dossier.person.clothing_description !== 'Não detalhada'" style="background:#1e293b;color:#93c5fd;padding:3px 7px;border-radius:4px;">👕 {{ item.dossier.person.clothing_description }}</span>
            <span v-if="item.dossier?.vehicle?.detected" style="background:#1e293b;color:#86efac;padding:3px 7px;border-radius:4px;">🚗 {{ item.dossier.vehicle.brand_model_estimate }} ({{ item.dossier.vehicle.color }})</span>
          </div>
          <p style="margin:0;font-size:0.78rem;color:#cbd5e1;">{{ item.dossier?.summary_pt || 'Identifique a pessoa ou veículo na foto acima.' }}</p>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;">
            <input v-model="formNomes[item.id]" placeholder="Nome (ex: Matheus, Dona Maria)" style="flex:1;min-width:140px;background:#020617;color:#f8fafc;border:1px solid #475569;border-radius:6px;padding:7px 9px;font-size:0.82rem;" />
            <select v-model="formCategorias[item.id]" style="background:#020617;color:#f8fafc;border:1px solid #475569;border-radius:6px;padding:7px 8px;font-size:0.82rem;">
              <option value="familiar">Familiar (Permanente)</option>
              <option value="residente">Residente (Permanente)</option>
              <option value="funcionario">Funcionário</option>
              <option value="entregador">Entregador</option>
              <option value="visitante">Visitante (189d)</option>
            </select>
            <button @click="salvarClassificacao(item)" style="background:#10b981;color:#022c22;border:none;border-radius:6px;padding:7px 12px;font-weight:700;font-size:0.82rem;cursor:pointer;">✅ Salvar</button>
          </div>
        </div>
      </div>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <h4 style="margin:0;">🪪 Perfis & Placas Memorizadas ({{ perfis.length }} perfis • {{ veiculos.length }} veículos)</h4>
      </div>
      <div v-if="!perfis.length && !veiculos.length" class="empty-hint">Nenhum perfil salvo ainda.</div>
      <div v-else class="episodic-grid">
        <div v-for="p in perfis" :key="p.id" class="episodic-card">
          <div class="episodic-card-header">
            <div><span class="category-badge">{{ (p.category || '').toUpperCase() }}</span><h4 style="margin:4px 0 0 0;">{{ p.name }}</h4></div>
            <button @click="excluirPerfil(p.id)" class="btn-danger" style="padding:3px 8px;font-size:0.74rem;">🗑️ Excluir</button>
          </div>
          <p class="episodic-content" style="font-size:0.78rem;">{{ p.role_detail || 'Sem detalhes' }}</p>
          <small style="color:#64748b;">Passagens: {{ p.visit_count || 1 }} • {{ p.is_permanent ? '♾️ Permanente' : '⏳ 189 dias' }}</small>
        </div>
      </div>
    </div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <h4 style="margin:0;">📋 Registo de Chegadas & Passagens Recentes ({{ eventos.length }})</h4>
        <button v-if="eventos.length" @click="limparEventos" class="btn-danger" style="padding:4px 9px;font-size:0.75rem;">🧹 Limpar Histórico</button>
      </div>
      <div v-if="!eventos.length" class="empty-hint">Nenhuma passagem registada.</div>
      <div v-else style="display:flex;flex-direction:column;gap:6px;max-height:240px;overflow-y:auto;">
        <div v-for="ev in eventos" :key="ev.id" style="display:flex;justify-content:space-between;align-items:center;background:#020617;padding:7px 10px;border-radius:6px;font-size:0.78rem;">
          <span><strong>{{ ev.profile_name || 'Desconhecido' }}</strong> <small style="color:#94a3b8;">({{ ev.camera_id }})</small></span>
          <span style="color:#94a3b8;">{{ formatarDataHora(ev.created_at) }}</span>
        </div>
      </div>
    </div>

    <div v-if="fotoAmpliada" @click="fotoAmpliada = ''" style="position:fixed;inset:0;background:rgba(0,0,0,0.9);z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;">
      <img :src="fotoAmpliada" style="max-width:96vw;max-height:84vh;border-radius:8px;border:1px solid #38bdf8;" />
      <button @click="fotoAmpliada = ''" style="margin-top:12px;background:#ef4444;color:#fff;border:none;padding:8px 18px;border-radius:6px;font-weight:700;">✕ Fechar Imagem</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted } from 'vue';
const carregando = ref(false), minerando = ref(false), fotoAmpliada = ref('');
const pendentes = ref<any[]>([]), perfis = ref<any[]>([]), veiculos = ref<any[]>([]), eventos = ref<any[]>([]);
const formNomes = reactive<Record<number, string>>({}), formCategorias = reactive<Record<number, string>>({});

async function carregarTudo() {
  carregando.value = true;
  try {
    const [rP, rPr, rEv] = await Promise.all([
      fetch('/api/v1/vision/pending').then(r => r.json()).catch(() => ({})),
      fetch('/api/v1/vision/profiles').then(r => r.json()).catch(() => ({})),
      fetch('/api/v1/vision/events?limit=25').then(r => r.json()).catch(() => ({}))
    ]);
    pendentes.value = rP.pending || [];
    for (const it of pendentes.value) if (!formCategorias[it.id]) formCategorias[it.id] = 'familiar';
    perfis.value = rPr.profiles || []; veiculos.value = rPr.vehicles || [];
    eventos.value = rEv.events || [];
  } finally { carregando.value = false; }
}
async function salvarClassificacao(item: any) {
  const nome = (formNomes[item.id] || '').trim();
  if (!nome) return alert('Digite o nome antes de salvar.');
  const cat = formCategorias[item.id] || 'familiar';
  const r = await fetch('/api/v1/vision/confirm-learning', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queue_id: item.id, name: nome, category: cat, is_permanent: ['familiar','residente'].includes(cat) })
  }).then(x => x.json());
  if (r.success) { delete formNomes[item.id]; await carregarTudo(); } else alert(r.error || 'Erro ao salvar');
}
async function descartarItem(id: number) { await fetch('/api/v1/vision/pending/' + id, { method: 'DELETE' }); await carregarTudo(); }
async function limparPendentes() { await fetch('/api/v1/vision/pending/clear', { method: 'POST' }); await carregarTudo(); }
async function excluirPerfil(id: number) { await fetch('/api/v1/vision/profiles/' + id, { method: 'DELETE' }); await carregarTudo(); }
async function limparEventos() { await fetch('/api/v1/vision/events/clear', { method: 'DELETE' }); await carregarTudo(); }
async function executarMineradorRotinas() { minerando.value = true; try { await fetch('/api/v1/vision/routines/mine', { method: 'POST' }); await carregarTudo(); } finally { minerando.value = false; } }
function formatarDataHora(dt: string) { try { return new Date(dt).toLocaleString('pt-BR', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }); } catch { return dt; } }
onMounted(carregarTudo);
</script>
