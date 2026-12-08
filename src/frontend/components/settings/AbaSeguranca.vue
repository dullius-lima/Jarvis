<template>
  <section class="tab-section">
    <header class="section-header">
      <div>
        <h1>🔐 Segurança &amp; Credenciais de Acesso</h1>
        <p>Altere seu e-mail de login e senha. A alteração é gravada no PostgreSQL e no arquivo .env.</p>
      </div>
    </header>

    <div class="config-card">
      <div class="form-group">
        <label>E-mail Atual</label>
        <input type="email" v-model="formularioSeguranca.currentEmail" class="input-field" disabled />
      </div>

      <div class="form-group">
        <label>Novo E-mail de Login</label>
        <input
          type="email"
          v-model="formularioSeguranca.newEmail"
          class="input-field"
          placeholder="matheus_dulius@hotmail.com"
        />
      </div>

      <div class="form-group">
        <label>Nova Senha</label>
        <input
          type="password"
          v-model="formularioSeguranca.newPassword"
          class="input-field"
          placeholder="Digite a nova senha"
        />
      </div>

      <div v-if="feedbackSeguranca" class="feedback-box" :class="feedbackSeguranca.type">
        {{ feedbackSeguranca.message }}
      </div>

      <button @click="salvarCredenciaisAcesso" class="btn-primary full-width">
        💾 Salvar Novo Login e Senha
      </button>
    </div>
  </section>

    <!-- AUTOMAÇÃO NATIVA DE PERÍMETRO: PORTEIRO VOCAL & DISSUASÃO CASA VAZIA -->
    <div class="card" style="margin-top:16px;border:1px solid #0284c7;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div>
          <h3 style="margin:0;color:#38bdf8;">🎙️ Automação de Perímetro: Porteiro Vocal & Dissuasão (0 Tokens)</h3>
          <p style="margin:4px 0 0 0;font-size:0.82rem;color:#94a3b8;">
            Ferramentas nativas do aplicativo (<code>porteiro_vocal_alexa</code> e <code>dissuasao_casa_vazia</code>) acionadas automaticamente pelas câmeras ou vinculáveis a qualquer agente.
          </p>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:12px;">
        <label style="display:flex;align-items:center;gap:8px;background:#020617;padding:10px;border-radius:8px;border:1px solid #1e293b;cursor:pointer;">
          <input type="checkbox" v-model="visAuto.porteiro_enabled" />
          <span style="font-size:0.84rem;color:#f8fafc;font-weight:600;">🎙️ Porteiro Vocal & Luz Automática</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;background:#020617;padding:10px;border-radius:8px;border:1px solid #1e293b;cursor:pointer;">
          <input type="checkbox" v-model="visAuto.dissuasao_enabled" />
          <span style="font-size:0.84rem;color:#f8fafc;font-weight:600;">🚨 Dissuasão com Casa Vazia</span>
        </label>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;">
        <div>
          <label style="font-size:0.76rem;color:#94a3b8;display:block;margin-bottom:4px;">Alexa da Dissuasão</label>
          <input v-model="visAuto.alexa_dissuasao" class="input-field" style="width:100%;" placeholder="media_player.cozinha" />
        </div>
        <div>
          <label style="font-size:0.76rem;color:#94a3b8;display:block;margin-bottom:4px;">Volume Dissuasão (0.1 a 1.0)</label>
          <input type="number" step="0.05" min="0.1" max="1" v-model.number="visAuto.volume_dissuasao" class="input-field" style="width:100%;" />
        </div>
        <div>
          <label style="font-size:0.76rem;color:#94a3b8;display:block;margin-bottom:4px;">Silêncio Noturno (Início / Fim)</label>
          <div style="display:flex;gap:6px;">
            <input type="number" min="0" max="23" v-model.number="visAuto.hora_silencio_inicio" class="input-field" style="width:50%;" />
            <input type="number" min="0" max="23" v-model.number="visAuto.hora_silencio_fim" class="input-field" style="width:50%;" />
          </div>
        </div>
        <div>
          <label style="font-size:0.76rem;color:#94a3b8;display:block;margin-bottom:4px;">Luzes de Perímetro (separadas por vírgula)</label>
          <input v-model="visLuzesTxt" class="input-field" style="width:100%;" />
        </div>
        <div style="grid-column:1 / -1;">
          <label style="font-size:0.76rem;color:#94a3b8;display:block;margin-bottom:4px;">Sensores de Presença dos Moradores (Casa Vazia quando ambos OFF)</label>
          <input v-model="visSensoresTxt" class="input-field" style="width:100%;" />
        </div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;">
        <button @click="salvarVisAuto" class="btn-primary" :disabled="visSalvando">
          {{ visSalvando ? '⏳ Salvando...' : '💾 Salvar Configurações no App' }}
        </button>
        <button @click="testarToolVisao('porteiro')" class="btn-primary" style="background:#0f766e;">
          🎙️ Testar Porteiro Vocal
        </button>
        <button @click="testarToolVisao('dissuasao')" class="btn-primary" style="background:#b91c1c;">
          🚨 Testar Dissuasão Casa Vazia
        </button>
      </div>

      <div v-if="visMsg" class="feedback-box success" style="margin-top:10px;">
        {{ visMsg }}
      </div>
    </div>

</template>

<script setup lang="ts">
import { reactive, ref, onMounted } from 'vue';

const formularioSeguranca = reactive({
  currentEmail: localStorage.getItem('jarvis_authenticated_email') || 'matheus_dulius@hotmail.com',
  newEmail: '',
  newPassword: ''
});

const feedbackSeguranca = ref<{ type: string; message: string } | null>(null);

async function salvarCredenciaisAcesso() {
  feedbackSeguranca.value = null;
  try {
    const res = await fetch('/api/v1/auth/update-credentials', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentEmail: formularioSeguranca.currentEmail,
        newEmail: formularioSeguranca.newEmail,
        newPassword: formularioSeguranca.newPassword
      })
    });
    const data = await res.json();
    if (data.success) {
      formularioSeguranca.currentEmail =
        data.newEmail || formularioSeguranca.newEmail || formularioSeguranca.currentEmail;
      localStorage.setItem('jarvis_authenticated_email', formularioSeguranca.currentEmail);
      formularioSeguranca.newPassword = '';
      feedbackSeguranca.value = {
        type: 'success',
        message: '✅ Login e senha salvos no Banco e no .env com sucesso!'
      };
    } else {
      feedbackSeguranca.value = {
        type: 'error',
        message: '❌ ' + (data.error || 'Falha ao atualizar credenciais.')
      };
    }
  } catch (err: any) {
    feedbackSeguranca.value = { type: 'error', message: '❌ Erro: ' + err.message };
  }
}

const visAuto = ref<any>({
  porteiro_enabled: true,
  dissuasao_enabled: true,
  alexa_dissuasao: 'media_player.cozinha',
  volume_dissuasao: 0.85,
  som_alarme_alexa: 'amzn_sfx_scifi_alarm_01',
  hora_silencio_inicio: 22,
  hora_silencio_fim: 7,
  cooldown_seg: 90
});
const visLuzesTxt = ref('switch.quarto_luz_da_varanda, switch.cozinha_luz_do_fundo');
const visSensoresTxt = ref('binary_sensor.s25_de_matheus_presenca, binary_sensor.s23_ultra_de_estefana_presenca');
const visSalvando = ref(false);
const visMsg = ref('');

async function carregarVisAuto() {
  try {
    const r = await fetch('/api/v1/vision/automation-config');
    const j = await r.json();
    if (j.success && j.config) {
      visAuto.value = j.config;
      visLuzesTxt.value = (j.config.luzes_perimetro || []).join(', ');
      visSensoresTxt.value = (j.config.sensores_presenca || []).join(', ');
    }
  } catch {}
}

async function salvarVisAuto() {
  visSalvando.value = true;
  visMsg.value = '';
  try {
    const payload = {
      ...visAuto.value,
      luzes_perimetro: visLuzesTxt.value.split(',').map((x) => x.trim()).filter(Boolean),
      sensores_presenca: visSensoresTxt.value.split(',').map((x) => x.trim()).filter(Boolean)
    };
    const r = await fetch('/api/v1/vision/automation-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const j = await r.json();
    visMsg.value = j.success ? '✅ Configurações salvas no aplicativo!' : '⚠️ Erro ao salvar.';
  } finally {
    visSalvando.value = false;
  }
}

async function testarToolVisao(tipo: 'porteiro' | 'dissuasao') {
  visMsg.value = '⏳ Executando ferramenta nativa...';
  const url = tipo === 'porteiro' ? '/api/v1/vision/test-porteiro' : '/api/v1/vision/test-deterrence';
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ camera_id: 'cam2', forceTest: true })
  });
  const j = await r.json();
  visMsg.value = `✅ Resultado: ${JSON.stringify(j.data || j)}`;
}

onMounted(carregarVisAuto);

</script>

<style scoped>
.section-header {
  margin-bottom: 24px;
  border-bottom: 1px solid #1e293b;
  padding-bottom: 16px;
}

.section-header h1 {
  margin: 0 0 6px 0;
  font-size: 1.35rem;
}

.section-header p {
  margin: 0;
  color: #94a3b8;
  font-size: 0.88rem;
}

.config-card {
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 12px;
  padding: 24px;
  max-width: 520px;
}

.form-group {
  margin-bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-group label {
  font-size: 0.78rem;
  color: #cbd5e1;
  font-weight: 600;
}

.input-field {
  width: 100%;
  padding: 10px 12px;
  background: #020617;
  border: 1px solid #334155;
  border-radius: 8px;
  color: #f8fafc;
  font-size: 0.85rem;
}

.full-width {
  width: 100%;
  margin-top: 14px;
}

.btn-primary {
  background: #0284c7;
  color: white;
  border: none;
  padding: 10px 18px;
  border-radius: 8px;
  cursor: pointer;
  font-weight: bold;
}

.feedback-box {
  padding: 10px;
  border-radius: 6px;
  margin-top: 10px;
  font-size: 0.82rem;
}

.feedback-box.success {
  background: rgba(34, 197, 94, 0.15);
  color: #4ade80;
  border: 1px solid #22c55e;
}

.feedback-box.error {
  background: rgba(239, 68, 68, 0.15);
  color: #f87171;
  border: 1px solid #ef4444;
}
</style>