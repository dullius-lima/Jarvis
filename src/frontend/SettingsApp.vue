<template>
  <div class="settings-layout">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-icon">🧠</span>
        <div>
          <h2>JARVIS Core</h2>
          <span class="badge-sub">Painel Neural &amp; n8n</span>
        </div>
      </div>

      <nav class="nav-menu">
        <button @click="abaAtiva = 'agents'" :class="{ active: abaAtiva === 'agents' }" class="nav-item">🧠 Núcleo &amp; Agentes</button>
        <button @click="abaAtiva = 'connectors'" :class="{ active: abaAtiva === 'connectors' }" class="nav-item">🔌 Conexões Externas &amp; IoT</button>
        <button @click="abaAtiva = 'memory'" :class="{ active: abaAtiva === 'memory' }" class="nav-item">🗂️ Memória Dinâmica (Sessões)</button>
        <button @click="abaAtiva = 'voices'" :class="{ active: abaAtiva === 'voices' }" class="nav-item">🎙️ Vozes &amp; Voice Match</button>
        <button @click="abaAtiva = 'devices'" :class="{ active: abaAtiva === 'devices' }" class="nav-item">📱 Dispositivos</button>
        <button @click="abaAtiva = 'network'" :class="{ active: abaAtiva === 'network' }" class="nav-item">🌐 Rede &amp; Nós IP</button>
        <button @click="abaAtiva = 'prefs'" :class="{ active: abaAtiva === 'prefs' }" class="nav-item">🎛️ Modos &amp; Áudio</button>
        <button @click="abaAtiva = 'security'" :class="{ active: abaAtiva === 'security' }" class="nav-item">🔐 Segurança &amp; Acesso</button>
        <button @click="abaAtiva = 'observabilidade'" :class="{ active: abaAtiva === 'observabilidade' }" class="nav-item">📊 Performance &amp; Gastos</button>
        <button @click="abaAtiva = 'devterminal'" :class="{ active: abaAtiva === 'devterminal' }" class="nav-item">🧑‍💻 Terminal Dev</button>
        <button @click="abaAtiva = 'manual'" :class="{ active: abaAtiva === 'manual' }" class="nav-item">📘 Manual de Operação</button>
      </nav>

      <div class="sidebar-footer">
        <a href="/" class="back-link">⬅ Voltar ao Cérebro 3D</a>
      </div>
    </aside>

    <main class="content-area">
      <div v-if="abaAtiva === 'agents'" class="unified-agents-page">
        <AbaCerebro :modo-compacto="true" :expandido-inicial="expandirCerebroInicial" />
        <AbaAgentes />
      </div>
      <AbaSeguranca v-else-if="abaAtiva === 'security'" />
      <AbaVozes v-else-if="abaAtiva === 'voices'" />
      <AbaConexoes v-else-if="abaAtiva === 'connectors'" />
      <AbaRedeNos v-else-if="abaAtiva === 'network'" />
      <AbaMemoria v-else-if="abaAtiva === 'memory'" />
      <AbaObservabilidade v-else-if="abaAtiva === 'observabilidade'" />
      <AbaDispositivos v-else-if="abaAtiva === 'devices'" />
      <AbaPreferencias v-else-if="abaAtiva === 'prefs'" />
      <AbaTerminalDev v-else-if="abaAtiva === 'devterminal'" />
      <AbaManual v-else-if="abaAtiva === 'manual'" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { registrarFerramentaWebMcp } from './services/webMcpBridge';
import AbaRedeNos from './components/AbaRedeNos.vue';
import AbaCerebro from './components/settings/AbaCerebro.vue';
import AbaSeguranca from './components/settings/AbaSeguranca.vue';
import AbaVozes from './components/settings/AbaVozes.vue';
import AbaAgentes from './components/settings/AbaAgentes.vue';
import AbaConexoes from './components/settings/AbaConexoes.vue';
import AbaMemoria from './components/settings/AbaMemoria.vue';
import AbaObservabilidade from './components/settings/AbaObservabilidade.vue';
import AbaPreferencias from './components/settings/AbaPreferencias.vue';
import AbaDispositivos from './components/settings/AbaDispositivos.vue';
import AbaTerminalDev from './components/settings/AbaTerminalDev.vue';
import AbaManual from './components/settings/AbaManual.vue';

if (typeof window !== 'undefined' && (localStorage.getItem('jarvis_authenticated_session') !== 'true' || !localStorage.getItem('jarvis_auth_jwt_token'))) {
  window.location.href = '/';
}

type TipoAba = 'brain' | 'security' | 'voices' | 'agents' | 'connectors' | 'network' | 'memory' | 'devices' | 'prefs' | 'devterminal' | 'manual' | 'observabilidade';
const abasValidas: TipoAba[] = ['brain', 'security', 'voices', 'agents', 'connectors', 'network', 'memory', 'devices', 'prefs', 'devterminal', 'manual', 'observabilidade'];

const expandirCerebroInicial = ref(false);
const abaSalva = localStorage.getItem('jarvis_settings_tab') as TipoAba;
let abaInicial: TipoAba = abasValidas.includes(abaSalva) ? abaSalva : 'agents';
if (abaInicial === 'brain') abaInicial = 'agents';

const abaAtiva = ref<TipoAba>(abaInicial);
const _urlAba = new URLSearchParams(window.location.search).get('aba');
if (_urlAba === 'brain') {
  abaAtiva.value = 'agents';
  expandirCerebroInicial.value = true;
} else if (_urlAba && abasValidas.includes(_urlAba as TipoAba)) {
  abaAtiva.value = _urlAba as TipoAba;
}

registrarFerramentaWebMcp({
  name: 'trocar_aba_configuracoes',
  description: 'Muda a aba visível no painel APENAS quando o usuário ordenar explicitamente abrir ou navegar para uma aba.',
  inputSchema: { type: 'object', properties: { aba: { type: 'string', enum: abasValidas } }, required: ['aba'] },
  execute: ({ aba }) => {
    if (aba === 'brain') { abaAtiva.value = 'agents'; expandirCerebroInicial.value = true; return { success: true, abaAberta: 'agents' }; }
    abaAtiva.value = aba;
    return { success: true, abaAberta: aba };
  }
});

watch(abaAtiva, (novaAba) => localStorage.setItem('jarvis_settings_tab', novaAba));

registrarFerramentaWebMcp({
  name: 'voltar_cerebro_3d',
  description: 'Retorna para a tela principal do Cérebro 3D (index.html).',
  inputSchema: { type: 'object', properties: { confirmar: { type: 'boolean' } } },
  execute: () => { setTimeout(() => { window.location.href = '/'; }, 150); return { success: true }; }
});
</script>

<style scoped>
* { box-sizing: border-box; }
.settings-layout { display: flex; min-height: 100dvh; width: 100%; max-width: 100vw; overflow-x: hidden; background: #070913; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; }
.sidebar { width: 240px; flex-shrink: 0; background: #0f172a; border-right: 1px solid #1e293b; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.brand { display: flex; align-items: center; gap: 10px; }
.brand-icon { font-size: 1.7rem; }
.brand h2 { margin: 0; font-size: 1.05rem; color: #38bdf8; }
.badge-sub { font-size: .72rem; color: #94a3b8; }
.nav-menu { display: flex; flex-direction: column; gap: 5px; }
.nav-item { text-align: left; padding: 10px 12px; background: transparent; color: #cbd5e1; border: 1px solid transparent; border-radius: 8px; cursor: pointer; font-weight: 600; font-size: .82rem; transition: all .18s; }
.nav-item:hover { background: #1e293b; }
.nav-item.active { background: rgba(56,189,248,.15); border-color: #38bdf8; color: #38bdf8; }
.sidebar-footer { margin-top: auto; }
.back-link { text-align: center; padding: 9px; background: #1e293b; color: #38bdf8; text-decoration: none; border-radius: 8px; font-size: .82rem; font-weight: bold; display: block; }
.content-area { flex: 1; min-width: 0; padding: 20px 24px; overflow-y: auto; overflow-x: hidden; }
.unified-agents-page { display: flex; flex-direction: column; gap: 14px; max-width: 1480px; margin: 0 auto; }
@media (max-width: 768px) {
  .settings-layout { flex-direction: column; }
  .sidebar { width: 100%; border-right: none; border-bottom: 1px solid #1e293b; padding: 10px 12px; gap: 10px; }
  .nav-menu { flex-direction: row; overflow-x: auto; padding-bottom: 4px; gap: 6px; -webkit-overflow-scrolling: touch; }
  .nav-item { white-space: nowrap; padding: 8px 11px; font-size: .76rem; flex-shrink: 0; }
  .sidebar-footer { margin-top: 0; }
  .content-area { padding: 12px; }
}
</style>
