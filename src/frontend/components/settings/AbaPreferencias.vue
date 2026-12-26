<template>
  <div class="prefs-wrap">
        <nav class="subtab-nav">
      <button type="button" class="subtab-btn" :class="{ active: subTab === 'mic' }" @click="subTab = 'mic'">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>
        Microfone &amp; Voz
      </button>
      <button type="button" class="subtab-btn" :class="{ active: subTab === 'modes' }" @click="subTab = 'modes'">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>
        Modos de Escuta
      </button>
      <button type="button" class="subtab-btn" :class="{ active: subTab === 'sensors' }" @click="subTab = 'sensors'; loadLatestSignals()">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        Sensores &amp; Bio-Monitor
      </button>
    </nav>

    <section class="glass-card" v-show="subTab === 'mic'">
      <div class="card-head">
        <div>
          <h3 class="card-title">🎙️ Sensibilidade do Microfone</h3>
          <p class="card-sub">Ajuste ao vivo (aplica no celular em 1,5s sem novo APK)</p>
        </div>
        <span class="pct-pill">{{ Math.round(prefs.mic_sensitivity * 100) }}%</span>
      </div>

      <div class="slider-box">
        <input type="range" min="0.5" max="2.5" step="0.1" v-model.number="prefs.mic_sensitivity" @input="onSliderMove" @change="savePrefs" class="neon-slider" />
        <div class="slider-labels">
          <span>50% • Perto</span>
          <span>160% • Normal</span>
          <span>250% • Longe</span>
        </div>
      </div>

      <div class="presets-grid">
        <button type="button" @click="applyPreset(0.7)" :class="['preset-btn', { active: isPreset(0.7) }]">
          <span class="preset-top">🔇 Anti-Ruído (70%)</span>
          <span class="preset-desc">Sala com TV ou carro</span>
        </button>
        <button type="button" @click="applyPreset(1.3)" :class="['preset-btn', { active: isPreset(1.3) }]">
          <span class="preset-top">⚖️ Equilibrado (130%)</span>
          <span class="preset-desc">Uso padrão na mesa</span>
        </button>
        <button type="button" @click="applyPreset(1.7)" :class="['preset-btn', { active: isPreset(1.7) }]">
          <span class="preset-top">🎙️ Voz Suave (170%)</span>
          <span class="preset-desc">Falar sem elevar a voz</span>
        </button>
        <button type="button" @click="applyPreset(2.3)" :class="['preset-btn', { active: isPreset(2.3) }]">
          <span class="preset-top">📡 Máxima (230%)</span>
          <span class="preset-desc">Do outro lado do quarto</span>
        </button>
      </div>

      <button type="button" @click="savePrefs" class="apply-btn">💾 Aplicar Sensibilidade Agora</button>

      <div class="meter-section">
        <div class="meter-head">
          <span class="meter-label">Teste sua voz agora {{ meterMode ? `(${meterMode})` : '' }}:</span>
          <button type="button" @click="toggleMicTest" :class="['test-btn', { recording: testingMic }]">
            {{ testingMic ? '⏹️ Parar' : '🎧 Medir Voz' }}
          </button>
        </div>
        <div class="meter-track">
          <div class="meter-fill" :class="{ ready: liveLevel >= 30 }" :style="{ width: Math.min(100, liveLevel) + '%' }"></div>
          <div class="meter-mark"></div>
        </div>
        <p class="meter-hint">
          {{ liveLevel >= 30 ? '✅ Nível ideal! O JARVIS já detecta sua voz nesse tom.' : 'Fale "Jarvis" em tom normal e ultrapasse a marca amarela.' }}
        </p>
      </div>
    </section>

    <section class="glass-card" v-show="subTab === 'modes'">
      <h4 class="section-title">⚙️ Modos de Escuta &amp; Áudio</h4>
      <div class="toggle-item" v-for="item in toggleList" :key="item.key">
        <div class="toggle-info">
          <span class="toggle-name">{{ item.title }}</span>
          <span class="toggle-desc">{{ item.desc }}</span>
        </div>
        <label class="switch">
          <input type="checkbox" v-model="prefs[item.key]" @change="savePrefs" />
          <span class="slider-round"></span>
        </label>
      </div>

      <div class="cont-box">
        <div class="cont-head">
          <span>Janela de Conversa Contínua</span>
          <span class="cont-val">{{ prefs.continuous_chat_seconds }}s</span>
        </div>
        <input type="range" min="0" max="30" step="5" v-model.number="prefs.continuous_chat_seconds" @change="savePrefs" class="neon-slider" />
      </div>
    </section>

    
    <section class="glass-card" v-show="subTab === 'sensors'">
      <div class="card-head">
        <div>
          <h4 class="section-title" style="margin:0;color:#e0f2fe;">Sensores, Biometria &amp; Wearables</h4>
          <p class="card-sub">Controle de privacidade, economia de tokens e telemetria real dos dispositivos</p>
        </div>
        <span class="pct-pill" :style="tokenBadgeStyle">{{ tokenBadgeText }}</span>
      </div>

      <!-- 3 Presets Rápidos de Operação -->
      <div class="preset-grid">
        <button type="button" class="preset-btn" :class="{ active: prefs.sensors_master_enabled && !prefs.sensors_inject_llm_context }" @click="applySensorPreset('eco')">
          <strong>Econômico (0 Tokens)</strong>
          <span>Coleta ativa + respostas diretas</span>
        </button>
        <button type="button" class="preset-btn" :class="{ active: prefs.sensors_master_enabled && prefs.sensors_inject_llm_context }" @click="applySensorPreset('ai')">
          <strong>Contexto IA Contínuo</strong>
          <span>Injeta resumo em toda conversa</span>
        </button>
        <button type="button" class="preset-btn" :class="{ active: !prefs.sensors_master_enabled }" @click="applySensorPreset('off')">
          <strong>Privacidade Total</strong>
          <span>Desliga todos os sensores</span>
        </button>
      </div>

      <!-- Perfil Monitorado e Metas Diárias -->
      <div class="bio-profile-grid">
        <label class="bio-field">
          <span>Pessoa Monitorada</span>
          <input type="text" v-model="prefs.sensors_person_name" @change="savePrefs" placeholder="Matheus" />
        </label>
        <label class="bio-field">
          <span>Meta Água (ml)</span>
          <input type="number" step="100" min="500" max="6000" v-model.number="prefs.sensors_water_goal_ml" @change="savePrefs" />
        </label>
        <label class="bio-field">
          <span>Meta Passos</span>
          <input type="number" step="500" min="1000" max="30000" v-model.number="prefs.sensors_steps_goal" @change="savePrefs" />
        </label>
      </div>

      <div class="toggle-item" style="margin-top:10px;">
        <div class="toggle-info">
          <span class="toggle-name">Hub de Sensores &amp; Bio-Monitor (Chave Mestra)</span>
          <span class="toggle-desc">Recebe batimentos, passos, calorias, sono e bateria no PostgreSQL (0 tokens na coleta)</span>
        </div>
        <label class="switch">
          <input type="checkbox" v-model="prefs.sensors_master_enabled" @change="onToggleMasterSensors" />
          <span class="slider-round"></span>
        </label>
      </div>

      <div class="toggle-item" :style="{ opacity: prefs.sensors_master_enabled ? 1 : 0.45 }">
        <div class="toggle-info">
          <span class="toggle-name">Injetar Sinais na IA em Toda Mensagem (Usa Tokens)</span>
          <span class="toggle-desc">Mantenha desligado para economizar; análises pedidas explicitamente já carregam seus sinais</span>
        </div>
        <label class="switch">
          <input type="checkbox" v-model="prefs.sensors_inject_llm_context" :disabled="!prefs.sensors_master_enabled" @change="savePrefs" />
          <span class="slider-round"></span>
        </label>
      </div>

      <div class="toggle-item" :style="{ opacity: prefs.sensors_master_enabled ? 1 : 0.45 }">
        <div class="toggle-info">
          <span class="toggle-name">Consultas e Registros Diretos (Modo 0 Tokens)</span>
          <span class="toggle-desc">Registra água/sono e responde batimentos, passos e calorias sem chamar modelo pago</span>
        </div>
        <label class="switch">
          <input type="checkbox" v-model="prefs.sensors_zero_token_queries" :disabled="!prefs.sensors_master_enabled" @change="savePrefs" />
          <span class="slider-round"></span>
        </label>
      </div>

      <div class="toggle-item" v-for="src in sensorSources" :key="src.key" :style="{ opacity: prefs.sensors_master_enabled ? 1 : 0.45 }">
        <div class="toggle-info">
          <span class="toggle-name">{{ src.title }}</span>
          <span class="toggle-desc">{{ src.desc }}</span>
        </div>
        <label class="switch">
          <input type="checkbox" v-model="prefs[src.key]" :disabled="!prefs.sensors_master_enabled" @change="savePrefs" />
          <span class="slider-round"></span>
        </label>
      </div>

      
      <!-- Programação Granular por Parâmetro (Sim/Não + Modo de Monitorização) -->
      <div class="bio-matrix-box" :style="{ opacity: prefs.sensors_master_enabled ? 1 : 0.45 }">
        <div class="bio-matrix-head">
          <strong>Programação de Monitorização por Parâmetro</strong>
          <span>Ative (Sim/Não) e escolha quando capturar</span>
        </div>

        <div v-for="param in bioParametersConfig" :key="param.enKey" class="bio-param-row">
          <div class="bio-param-info">
            <span class="toggle-name">{{ param.label }}</span>
            <span class="toggle-desc">{{ param.desc }}</span>
          </div>
          <div class="bio-param-controls">
            <select
              v-model="prefs[param.modeKey]"
              :disabled="!prefs.sensors_master_enabled || !prefs[param.enKey]"
              @change="savePrefs"
              class="bio-mode-select"
            >
              <option v-for="opt in param.modes" :key="opt.val" :value="opt.val">{{ opt.text }}</option>
            </select>
            <label class="switch">
              <input type="checkbox" v-model="prefs[param.enKey]" :disabled="!prefs.sensors_master_enabled" @change="savePrefs" />
              <span class="slider-round"></span>
            </label>
          </div>
        </div>

        <div class="bio-param-row" style="border-top:1px solid rgba(148,163,184,0.14);padding-top:10px;margin-top:4px;">
          <div class="bio-param-info">
            <span class="toggle-name">Retenção do Histórico Biométrico &amp; ECG</span>
            <span class="toggle-desc">Armazenamento SQL consolidado (1 linha/dia, ~1,5 MB em 2 anos, sem poluir o RAG)</span>
          </div>
          <select v-model.number="prefs.bio_history_retention_days" :disabled="!prefs.sensors_master_enabled" @change="savePrefs" class="bio-mode-select">
            <option :value="90">90 dias (3 meses)</option>
            <option :value="365">365 dias (1 ano)</option>
            <option :value="730">730 dias (2 anos)</option>
          </select>
        </div>
      </div>

      <div class="cont-box" :style="{ opacity: prefs.sensors_master_enabled ? 1 : 0.45 }">
        <div class="cont-head">
          <span>Intervalo de Sincronização dos Wearables</span>
          <span class="cont-val">{{ prefs.sensors_sync_interval_min === 0 ? 'Sob demanda' : prefs.sensors_sync_interval_min + ' min' }}</span>
        </div>
        <input type="range" min="0" max="60" step="5" v-model.number="prefs.sensors_sync_interval_min" :disabled="!prefs.sensors_master_enabled" @change="savePrefs" class="neon-slider" />
      </div>

            <p class="card-sub" style="margin-top:12px;">Os sinais ao vivo, treinos, sono e hidratação são exibidos exclusivamente no Bio-Monitor (aba <strong>BIO</strong>) da tela principal.</p>
    </section>

    <div v-if="statusMsg" class="toast-msg">{{ statusMsg }}</div>
  
    <div style="margin-top:16px;padding:14px;border-radius:12px;border:1px solid rgba(34,211,238,0.35);background:rgba(15,23,42,0.82);">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        <div>
          <div style="font-size:14px;font-weight:700;color:#38bdf8;">🌐 Motor Universal de Vestíveis & Health Connect</div>
          <div style="font-size:11.5px;color:#94a3b8;">Qualquer marca (Relógios, Anéis, Óculos, Balanças e Medidores) • Liga/Desliga por época • 0 Tokens</div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-bottom:12px;">
        <label style="display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;background:#0b1220;border:1px solid #1e293b;font-size:12px;color:#e2e8f0;cursor:pointer;">
          <input type="checkbox" :checked="uwUniversalPrefs.sensors_health_connect_ring" @change="uwSavePatch({ sensors_health_connect_ring: ($event.target as HTMLInputElement).checked }, '✅ Ponte Health Connect atualizada')" />
          <span><strong>Ponte Health Connect</strong> (Anéis, Samsung Health, Oura, Garmin)</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;background:#0b1220;border:1px solid #1e293b;font-size:12px;color:#e2e8f0;cursor:pointer;">
          <input type="checkbox" :checked="uwUniversalPrefs.wearable_universal_fusion_enabled" @change="uwSavePatch({ wearable_universal_fusion_enabled: ($event.target as HTMLInputElement).checked }, '✅ Fusão Multi-Dispositivo atualizada')" />
          <span><strong>Fusão Multi-Dispositivo</strong> (Prioridade inteligente sem duplicar)</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;background:#0b1220;border:1px solid #1e293b;font-size:12px;color:#e2e8f0;cursor:pointer;">
          <input type="checkbox" :checked="uwUniversalPrefs.wearable_mod_workout_adaptive" @change="uwSavePatch({ wearable_mod_workout_adaptive: ($event.target as HTMLInputElement).checked }, '✅ Modo Treino atualizado')" />
          <span><strong>Modo Treino Adaptativo</strong> (Zonas de FC + resumo único)</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;background:#0b1220;border:1px solid #1e293b;font-size:12px;color:#e2e8f0;cursor:pointer;">
          <input type="checkbox" :checked="uwUniversalPrefs.wearable_mod_clinical_guardian" @change="uwSavePatch({ wearable_mod_clinical_guardian: ($event.target as HTMLInputElement).checked }, '✅ Guardião Clínico atualizado')" />
          <span><strong>Guardião Clínico</strong> (Alertas reais de BPM/SpO2 • 0 tokens)</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;background:#0b1220;border:1px solid #1e293b;font-size:12px;color:#e2e8f0;cursor:pointer;">
          <input type="checkbox" :checked="uwUniversalPrefs.wearable_mod_home_context" @change="uwSavePatch({ wearable_mod_home_context: ($event.target as HTMLInputElement).checked }, '✅ Gatilhos Corpo+Casa atualizados')" />
          <span><strong>Gatilhos Corpo + Casa</strong> (Sono/Acordar com Home Assistant)</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;background:#0b1220;border:1px solid #1e293b;font-size:12px;color:#e2e8f0;cursor:pointer;">
          <input type="checkbox" :checked="uwUniversalPrefs.wearable_mod_usage_learning" @change="uwSavePatch({ wearable_mod_usage_learning: ($event.target as HTMLInputElement).checked }, '✅ Aprendizado Global atualizado')" />
          <span><strong>Aprendizado de Uso Global</strong> (Apps e horários em qualquer dispositivo)</span>
        </label>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px;">
        <span style="font-size:11.5px;color:#cbd5e1;font-weight:600;">⏸️ Pausa por Época / Férias:</span>
        <select :value="uwUniversalPrefs.wearable_pause_mode" @change="uwSavePatch({ wearable_pause_mode: ($event.target as HTMLSelectElement).value }, '✅ Modo de pausa salvo')"
          style="padding:4px 8px;border-radius:6px;background:#020617;color:#e2e8f0;border:1px solid #334155;font-size:11px;">
          <option value="alerts_only">Silenciar só alertas/rotinas</option>
          <option value="pause_all">Pausar coleta e alertas</option>
        </select>
        <button type="button" :disabled="uwBusy" @click="uwSetPauseHours(24)" style="padding:5px 9px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-size:11px;cursor:pointer;">24h</button>
        <button type="button" :disabled="uwBusy" @click="uwSetPauseHours(168)" style="padding:5px 9px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-size:11px;cursor:pointer;">7 dias</button>
        <button type="button" :disabled="uwBusy" @click="uwSetPauseHours(720)" style="padding:5px 9px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-size:11px;cursor:pointer;">30 dias</button>
        <button type="button" :disabled="uwBusy" @click="uwSetPauseHours(0)" style="padding:5px 9px;border-radius:6px;border:1px solid #10b981;background:#064e3b;color:#d1fae5;font-size:11px;cursor:pointer;">▶ Reativar Agora</button>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <button type="button" :disabled="uwBusy" @click="uwTriggerHealthConnect(false)"
          style="padding:6px 12px;border-radius:8px;border:1px solid #22d3ee;background:#0c4a6e;color:#e0f2fe;font-size:11.5px;font-weight:600;cursor:pointer;">
          🔄 Sincronizar Health Connect (Celular)
        </button>
        <button type="button" :disabled="uwBusy" @click="uwTriggerHealthConnect(true)"
          style="padding:6px 12px;border-radius:8px;border:1px solid #a855f7;background:#3b0764;color:#f3e8ff;font-size:11.5px;font-weight:600;cursor:pointer;">
          🔓 Liberar Permissões Health Connect no Celular
        </button>
      </div>

      <div v-if="uwUniversalPrefs.wearable_pause_until" style="margin-top:6px;font-size:11px;color:#fbbf24;">
        ⏸️ Pausa ativa até: {{ new Date(uwUniversalPrefs.wearable_pause_until).toLocaleString('pt-BR') }} ({{ uwUniversalPrefs.wearable_pause_mode === 'pause_all' ? 'Coleta + Alertas' : 'Somente Alertas' }})
      </div>
      <div v-if="uwStatusMsg" style="margin-top:6px;font-size:11.5px;color:#7dd3fc;">{{ uwStatusMsg }}</div>
    </div>

</div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';

const BASE = window.location.origin.includes('localhost') ? 'http://163.176.111.18' : '';
const prefs = ref<any>({
  mic_sensitivity: 1.6,
  listen_screen_off: true,
  listen_only_unlocked: false,
  listen_only_app_open: false,
  push_to_talk_only: false,
  voice_lock_only_registered: false,
  chime_enabled: true,
  silent_text_only: false,
  continuous_chat_seconds: 15,
  sensors_master_enabled: true,
  sensors_inject_llm_context: false,
  sensors_zero_token_queries: true,
  sensors_watch_biometrics: true,
  sensors_health_connect_ring: false,
  sensors_glasses_audio_imu: false,
  sensors_phone_environment: true,
  sensors_sync_interval_min: 15
});

const toggleList = [
  { key: 'listen_screen_off', title: 'Escuta com Tela Desligada (24h)', desc: 'Ouvido ativo mesmo com aparelho bloqueado' },
  { key: 'listen_only_unlocked', title: 'Apenas com Celular Desbloqueado', desc: 'Evita disparos dentro do bolso' },
  { key: 'listen_only_app_open', title: 'Áudio Apenas com App Aberto', desc: 'Desliga o microfone em segundo plano' },
  { key: 'push_to_talk_only', title: 'Ativação Apenas por Botão (Push-to-Talk)', desc: 'Desliga chamado automático por voz' },
  { key: 'voice_lock_only_registered', title: '🛡️ Bloqueio Anti-TV (Só Vozes Cadastradas)', desc: 'Ignora vozes não registradas na biometria' },
  { key: 'chime_enabled', title: 'Sinais Sonoros (Bipes de Escuta)', desc: 'Emite bipe curto ao acordar' },
  { key: 'silent_text_only', title: 'Modo Silencioso (Responder Só em Texto)', desc: 'Não emite áudio nos alto-falantes' }
];



const bioParametersConfig = [
  {
    enKey: 'bio_hr_enabled',
    modeKey: 'bio_hr_mode',
    label: 'Batimentos Cardíacos (BPM)',
    desc: 'Sensor óptico no pulso (ignora quando relógio está fora do braço)',
    modes: [
      { val: 'live_24h', text: 'Contínuo 24h ao vivo' },
      { val: 'workout_only', text: 'Só em Atividade Física' },
      { val: 'manual_only', text: 'Apenas Checagem Manual' }
    ]
  },
  {
    enKey: 'bio_activity_enabled',
    modeKey: 'bio_activity_mode',
    label: 'Atividade Física, Passos & Calorias',
    desc: 'Sessões de academia, passos diários, distância e gasto calórico',
    modes: [
      { val: 'live_24h', text: 'Contínuo 24h ao vivo' },
      { val: 'workout_only', text: 'Ativo ao Iniciar Atividade' },
      { val: 'manual_only', text: 'Apenas Checagem Manual' }
    ]
  },
  {
    enKey: 'bio_sleep_enabled',
    modeKey: 'bio_sleep_mode',
    label: 'Sono & Repouso',
    desc: 'Horas de sono, repouso noturno e recuperação',
    modes: [
      { val: 'auto_night', text: 'Automático Noturno (22h-08h)' },
      { val: 'live_24h', text: 'Contínuo 24h' },
      { val: 'manual_only', text: 'Apenas Registro Manual' }
    ]
  },
  {
    enKey: 'bio_extra_enabled',
    modeKey: 'bio_extra_mode',
    label: 'SpO2, Temperatura & Estresse / HRV',
    desc: 'Oxigenação sanguínea e sinais complementares (Watch / Anel)',
    modes: [
      { val: 'live_24h', text: 'Contínuo 24h ao vivo' },
      { val: 'auto_night', text: 'Automático Noturno' },
      { val: 'manual_only', text: 'Apenas Checagem Manual' }
    ]
  },
  {
    enKey: 'bio_ecg_enabled',
    modeKey: 'bio_ecg_mode',
    label: 'Eletrocardiograma (ECG)',
    desc: 'Registra ritmo sinusal/BPM do Samsung Health Monitor por voz ou painel (2 anos)',
    modes: [
      { val: 'manual_only', text: 'Checagem Manual (Samsung Health)' }
    ]
  }
];

const sensorSources = [
  { key: 'sensors_watch_biometrics', title: '⌚ Relógio (Wear OS): Batimentos, Passos & Bateria', desc: 'Leitura direta via SensorManager do jarvis-watch.apk' },
  { key: 'sensors_health_connect_ring', title: '💍 Anéis & Saúde (Health Connect): Sono, SpO2 & HRV', desc: 'Sincroniza Galaxy Ring, Oura e Samsung Health pelo celular' },
  { key: 'sensors_glasses_audio_imu', title: '🕶️ Óculos Inteligentes: Áudio, Proximidade & Movimento', desc: 'Captura comandos de voz e telemetria IMU compatível' },
  { key: 'sensors_phone_environment', title: '📱 Celular: Acelerômetro, Luz, Proximidade & GPS', desc: 'Telemetria ambiental e movimento do smartphone' }
];

const latestSignals = ref<any[]>([]);
const subTab = ref<'mic' | 'modes' | 'sensors'>('sensors');

function applySensorPreset(mode: 'eco' | 'ai' | 'off') {
  if (mode === 'off') {
    prefs.value.sensors_master_enabled = false;
    prefs.value.sensors_inject_llm_context = false;
  } else if (mode === 'eco') {
    prefs.value.sensors_master_enabled = true;
    prefs.value.sensors_inject_llm_context = false;
    prefs.value.sensors_zero_token_queries = true;
    prefs.value.sensors_watch_biometrics = true;
    prefs.value.sensors_phone_environment = true;
  } else {
    prefs.value.sensors_master_enabled = true;
    prefs.value.sensors_inject_llm_context = true;
    prefs.value.sensors_zero_token_queries = true;
    prefs.value.sensors_watch_biometrics = true;
    prefs.value.sensors_phone_environment = true;
  }
  savePrefs();
}

function getDeviceStatusClass(ts?: string) {
  if (!ts) return 'off';
  const diffMin = (Date.now() - new Date(ts).getTime()) / 60000;
  if (diffMin <= 15) return 'on';
  if (diffMin <= 90) return 'idle';
  return 'off';
}

function formatRelTime(ts?: string) {
  if (!ts) return '--';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (sec < 60) return `há ${sec}s`;
  if (sec < 3600) return `há ${Math.floor(sec / 60)}m`;
  return `há ${Math.floor(sec / 3600)}h`;
}

async function removeSignalDevice(key: string) {
  try {
    await fetch(`${BASE}/api/v1/sensors/${encodeURIComponent(key)}`, { method: 'DELETE' });
    await loadLatestSignals();
  } catch {}
}


const tokenBadgeText = computed(() => {
  if (!prefs.value.sensors_master_enabled) return '0 Tokens • Desligado';
  if (prefs.value.sensors_inject_llm_context) return '⚡ IA Ativa (Usa Tokens)';
  return '0 Tokens • Econômico';
});

const tokenBadgeStyle = computed(() => {
  if (!prefs.value.sensors_master_enabled) return { background: 'rgba(51,65,85,0.45)', borderColor: '#475569', color: '#94a3b8' };
  if (prefs.value.sensors_inject_llm_context) return { background: 'rgba(245,158,11,0.2)', borderColor: '#f59e0b', color: '#fcd34d' };
  return { background: 'rgba(16,185,129,0.2)', borderColor: '#10b981', color: '#6ee7b7' };
});

function onToggleMasterSensors() {
  if (!prefs.value.sensors_master_enabled) {
    prefs.value.sensors_inject_llm_context = false;
  }
  savePrefs();
}

async function loadLatestSignals() {
  try {
    const r = await fetch(`${BASE}/api/v1/sensors/latest`);
    const j = await r.json();
    if (j?.success && Array.isArray(j.data)) latestSignals.value = j.data;
  } catch {}
}

const statusMsg = ref('');
const testingMic = ref(false);
const liveLevel = ref(0);
const meterMode = ref('');
let audioCtx: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let rafId: number | null = null;
let saveTimer: any = null;

onMounted(async () => {
  loadLatestSignals();
  try {
    const r = await fetch(`${BASE}/api/v1/preferences`);
    const j = await r.json();
    if (j?.data) prefs.value = { ...prefs.value, ...j.data, mic_sensitivity: Number(j.data.mic_sensitivity ?? 1.6) };
  } catch {}
});

function onSliderMove() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(savePrefs, 300);
}

async function savePrefs() {
  try {
    prefs.value.mic_sensitivity = Number(prefs.value.mic_sensitivity);
    localStorage.setItem('jarvis_mic_sensitivity', String(prefs.value.mic_sensitivity));
    window.dispatchEvent(new CustomEvent('jarvis-prefs-updated', { detail: prefs.value }));
    await fetch(`${BASE}/api/v1/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prefs.value)
    });
    statusMsg.value = `✅ Sensibilidade ${Math.round(prefs.value.mic_sensitivity * 100)}% aplicada no celular!`;
    setTimeout(() => { statusMsg.value = ''; }, 3000);
  } catch {
    statusMsg.value = '⚠️ Falha de rede ao sincronizar com a VM.';
  }
}

function applyPreset(val: number) { prefs.value.mic_sensitivity = val; savePrefs(); }
function isPreset(val: number) { return Math.abs(Number(prefs.value.mic_sensitivity) - val) < 0.08; }

function pcmBase64ToRms(b64: string): number {
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const bin = atob(clean);
  const offset = bin.length > 44 && bin.slice(0, 4) === 'RIFF' ? 44 : 0;
  const samples = Math.floor((bin.length - offset) / 2);
  if (samples <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const lo = bin.charCodeAt(offset + i * 2);
    const hi = bin.charCodeAt(offset + i * 2 + 1);
    let val = (hi << 8) | lo;
    if (val >= 32768) val -= 65536;
    const norm = val / 32768;
    sumSq += norm * norm;
  }
  return Math.sqrt(sumSq / samples);
}

async function runNativeMeterLoop(nativePlugin: any) {
  meterMode.value = 'Android Nativo';
  testingMic.value = true;
  while (testingMic.value) {
    try {
      const res = await nativePlugin.recordAudio({ durationMs: 320, duration: 320 });
      if (!testingMic.value) break;
      const b64 = res?.audioBase64 || res?.base64 || res?.data || '';
      if (b64) {
        const rms = pcmBase64ToRms(b64);
        const sens = Number(prefs.value.mic_sensitivity || 1.6);
        liveLevel.value = Math.min(100, rms * 380 * sens);
      }
    } catch {
      testingMic.value = false;
      statusMsg.value = '⚠️ Abra o app pelo link HTTPS (163.176.111.18.sslip.io) ou teste falando fora do app.';
      break;
    }
  }
}

async function toggleMicTest() {
  if (testingMic.value) { stopMicTest(); return; }

  // 1. Tenta WebAudio padrão (funciona em HTTPS / PC / Localhost)
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioCtx = new AudioContext();
      const src = audioCtx.createMediaStreamSource(mediaStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      meterMode.value = 'WebAudio';
      testingMic.value = true;
      const tick = () => {
        if (!testingMic.value) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
        liveLevel.value = Math.min(100, Math.sqrt(sum / data.length) * 340 * Number(prefs.value.mic_sensitivity || 1.6));
        rafId = requestAnimationFrame(tick);
      };
      tick();
      return;
    } catch {}
  }

  // 2. Fallback automático para Ponte Nativa Android (JarvisDevice) dentro do APK HTTP
  const cap = (window as any).Capacitor;
  const nativePlugin = cap?.Plugins?.JarvisDevice;
  if (nativePlugin && typeof nativePlugin.recordAudio === 'function') {
    runNativeMeterLoop(nativePlugin);
    return;
  }

  statusMsg.value = 'ℹ️ No APK HTTP o medidor web é bloqueado pelo Android; teste falando em 2º plano ou acesse https://163.176.111.18.sslip.io/settings.html.';
}

function stopMicTest() {
  testingMic.value = false;
  liveLevel.value = 0;
  meterMode.value = '';
  if (rafId) cancelAnimationFrame(rafId);
  if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
  if (audioCtx) audioCtx.close();
  mediaStream = null;
  audioCtx = null;
}

onUnmounted(stopMicTest);

import { onMounted as uwOnMounted, ref as uwRef } from 'vue';

const uwUniversalPrefs = uwRef<Record<string, any>>({
  sensors_health_connect_ring: false,
  wearable_universal_fusion_enabled: true,
  wearable_mod_workout_adaptive: true,
  wearable_mod_clinical_guardian: false,
  wearable_mod_home_context: false,
  wearable_mod_usage_learning: true,
  wearable_pause_until: '',
  wearable_pause_mode: 'alerts_only'
});
const uwStatusMsg = uwRef('');
const uwBusy = uwRef(false);

function uwAuthHeaders(extra: Record<string, string> = {}) {
  const tok = localStorage.getItem('jarvis_token') || localStorage.getItem('token') || localStorage.getItem('jwt') || '';
  return tok ? { Authorization: `Bearer ${tok}`, ...extra } : { ...extra };
}

async function uwLoadPrefs() {
  try {
    const r = await fetch('/api/v1/preferences', { headers: uwAuthHeaders() });
    const j = await r.json();
    if (j?.data) {
      uwUniversalPrefs.value = { ...uwUniversalPrefs.value, ...j.data };
    }
  } catch {}
}

async function uwSavePatch(patch: Record<string, any>, msg = '✅ Salvo') {
  uwBusy.value = true;
  uwUniversalPrefs.value = { ...uwUniversalPrefs.value, ...patch };
  try {
    const r = await fetch('/api/v1/preferences', {
      method: 'PUT',
      headers: uwAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch)
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    uwStatusMsg.value = msg;
  } catch (e: any) {
    uwStatusMsg.value = '❌ Erro ao salvar: ' + (e?.message || 'rede');
  } finally {
    uwBusy.value = false;
  }
}

function uwSetPauseHours(hours: number) {
  if (hours <= 0) {
    uwSavePatch({ wearable_pause_until: '' }, '🟢 Todos os módulos reativados!');
    return;
  }
  const until = new Date(Date.now() + hours * 3600 * 1000).toISOString();
  uwSavePatch({ wearable_pause_until: until, wearable_pause_mode: uwUniversalPrefs.value.wearable_pause_mode }, `⏸️ Pausado até ${new Date(until).toLocaleString('pt-BR')}`);
}

async function uwTriggerHealthConnect(openPermissions = false) {
  uwBusy.value = true;
  uwStatusMsg.value = openPermissions ? '📱 Abrindo permissões do Health Connect no celular...' : '🔄 Sincronizando Health Connect do celular...';
  try {
    const r = await fetch('/api/v1/sensors/sync-health-connect', {
      method: 'POST',
      headers: uwAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ deviceId: 'phone', openPermissions })
    });
    const j = await r.json();
    uwStatusMsg.value = (j.success ? '✅ ' : '⚠️ ') + (j.message || j.error || 'Concluído');
  } catch (e: any) {
    uwStatusMsg.value = '❌ ' + (e?.message || 'Falha de rede');
  } finally {
    uwBusy.value = false;
  }
}

uwOnMounted(() => { uwLoadPrefs(); });

</script>

<style scoped>
.prefs-wrap { display: flex; flex-direction: column; gap: 14px; padding: 6px 2px 28px; color: #e2e8f0; font-family: system-ui, -apple-system, sans-serif; }
.glass-card { background: rgba(13, 20, 38, 0.88); border: 1px solid rgba(56, 189, 248, 0.24); border-radius: 16px; padding: 15px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); }
.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.card-title { margin: 0; font-size: 0.96rem; font-weight: 700; color: #38bdf8; }
.card-sub { margin: 3px 0 0; font-size: 0.74rem; color: #94a3b8; line-height: 1.35; }
.pct-pill { background: rgba(2, 132, 199, 0.22); border: 1px solid rgba(56, 189, 248, 0.45); color: #7dd3fc; font-size: 0.82rem; font-weight: 700; padding: 4px 10px; border-radius: 999px; white-space: nowrap; }
.slider-box { margin: 16px 0 14px; }
.neon-slider { -webkit-appearance: none; appearance: none; width: 100%; height: 6px; border-radius: 999px; background: rgba(51, 65, 85, 0.85); outline: none; }
.neon-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 18px; height: 18px; border-radius: 50%; background: #38bdf8; border: 2px solid #0f172a; box-shadow: 0 0 10px rgba(56, 189, 248, 0.75); cursor: pointer; }
.slider-labels { display: flex; justify-content: space-between; margin-top: 7px; font-size: 0.68rem; color: #94a3b8; }
.presets-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.preset-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 12px; padding: 10px; color: #cbd5e1; text-align: left; cursor: pointer; transition: 0.18s; }
.preset-btn.active { background: rgba(2, 132, 199, 0.22); border-color: #38bdf8; color: #f0f9ff; }
.preset-top { font-size: 0.76rem; font-weight: 700; }
.preset-desc { font-size: 0.67rem; color: #94a3b8; }
.apply-btn { width: 100%; margin-top: 12px; padding: 10px 14px; border-radius: 12px; border: 1px solid rgba(56, 189, 248, 0.45); background: linear-gradient(135deg, #0284c7, #0369a1); color: #fff; font-size: 0.82rem; font-weight: 700; cursor: pointer; }
.meter-section { margin-top: 14px; padding-top: 12px; border-top: 1px solid rgba(148, 163, 184, 0.15); }
.meter-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.meter-label { font-size: 0.74rem; color: #cbd5e1; }
.test-btn { background: rgba(30, 41, 59, 0.9); border: 1px solid rgba(56, 189, 248, 0.35); color: #7dd3fc; font-size: 0.72rem; font-weight: 600; padding: 5px 10px; border-radius: 10px; cursor: pointer; }
.test-btn.recording { background: rgba(225, 29, 72, 0.22); border-color: #fb7185; color: #fda4af; }
.meter-track { position: relative; height: 10px; width: 100%; border-radius: 999px; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(148, 163, 184, 0.16); overflow: hidden; }
.meter-fill { height: 100%; border-radius: 999px; background: #38bdf8; transition: width 0.08s linear; }
.meter-fill.ready { background: #34d399; }
.meter-mark { position: absolute; top: 0; bottom: 0; left: 30%; width: 2px; background: #fbbf24; }
.meter-hint { margin: 6px 0 0; font-size: 0.7rem; color: #94a3b8; }
.section-title { margin: 0 0 10px; font-size: 0.9rem; font-weight: 700; color: #e2e8f0; }
.toggle-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid rgba(148, 163, 184, 0.1); }
.toggle-info { display: flex; flex-direction: column; gap: 2px; }
.toggle-name { font-size: 0.81rem; font-weight: 600; color: #f1f5f9; }
.toggle-desc { font-size: 0.69rem; color: #94a3b8; }
.switch { position: relative; display: inline-block; width: 42px; height: 24px; flex-shrink: 0; }
.switch input { opacity: 0; width: 0; height: 0; }
.slider-round { position: absolute; cursor: pointer; inset: 0; background-color: #1e293b; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 999px; transition: 0.2s; }
.slider-round::before { position: absolute; content: ""; height: 16px; width: 16px; left: 3px; bottom: 3px; background-color: #94a3b8; border-radius: 50%; transition: 0.2s; }
.switch input:checked + .slider-round { background-color: rgba(2, 132, 199, 0.45); border-color: #38bdf8; }
.switch input:checked + .slider-round::before { transform: translateX(18px); background-color: #38bdf8; }
.cont-box { padding-top: 12px; }
.cont-head { display: flex; justify-content: space-between; font-size: 0.78rem; margin-bottom: 8px; color: #cbd5e1; }
.cont-val { color: #38bdf8; font-weight: 700; }
.toast-msg { background: rgba(16, 185, 129, 0.16); border: 1px solid rgba(52, 211, 153, 0.45); color: #6ee7b7; border-radius: 12px; padding: 10px; text-align: center; font-size: 0.76rem; font-weight: 600; }

.signals-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.signal-chip { background: rgba(15, 23, 42, 0.9); border: 1px solid rgba(56, 189, 248, 0.22); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; font-size: 0.72rem; }
.signal-chip strong { color: #7dd3fc; }
.signal-chip span { color: #cbd5e1; word-break: break-word; font-family: monospace; }


.subtab-nav { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.subtab-btn { display: inline-flex; align-items: center; gap: 7px; padding: 8px 14px; border-radius: 12px; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.2); color: #94a3b8; font-size: 0.78rem; font-weight: 600; cursor: pointer; transition: all 0.2s ease; }
.subtab-btn.active { background: rgba(14, 165, 233, 0.18); border-color: #38bdf8; color: #e0f2fe; box-shadow: 0 0 16px rgba(56, 189, 248, 0.15); }
.preset-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin: 12px 0; }
.preset-btn { text-align: left; padding: 10px 12px; border-radius: 12px; background: rgba(15, 23, 42, 0.75); border: 1px solid rgba(148, 163, 184, 0.2); color: #cbd5e1; cursor: pointer; display: flex; flex-direction: column; gap: 2px; transition: all 0.2s ease; }
.preset-btn strong { font-size: 0.78rem; color: #f8fafc; }
.preset-btn span { font-size: 0.68rem; color: #94a3b8; }
.preset-btn.active { background: rgba(14, 165, 233, 0.16); border-color: #38bdf8; }
.bio-profile-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; margin-bottom: 8px; }
.bio-field { display: flex; flex-direction: column; gap: 4px; font-size: 0.7rem; color: #94a3b8; }
.bio-field input { padding: 7px 10px; border-radius: 9px; border: 1px solid rgba(148, 163, 184, 0.24); background: rgba(2, 6, 23, 0.75); color: #f8fafc; font-size: 0.8rem; outline: none; }
.bio-field input:focus { border-color: #38bdf8; }
.kpi-device-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.kpi-device-card { background: rgba(15, 23, 42, 0.86); border: 1px solid rgba(56, 189, 248, 0.22); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.kpi-dev-top { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px; }
.kpi-dev-id { display: flex; align-items: center; gap: 7px; font-size: 0.78rem; color: #f8fafc; }
.kpi-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
.kpi-dot.on { background: #34d399; box-shadow: 0 0 8px #34d399; }
.kpi-dot.idle { background: #f59e0b; }
.kpi-tag { font-size: 0.68rem; color: #7dd3fc; background: rgba(56, 189, 248, 0.14); padding: 2px 7px; border-radius: 999px; }
.kpi-dev-right { display: flex; align-items: center; gap: 8px; }
.kpi-time { font-size: 0.7rem; color: #94a3b8; }
.kpi-del-btn { background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(248, 113, 113, 0.35); color: #fca5a5; border-radius: 7px; padding: 2px 8px; font-size: 0.68rem; cursor: pointer; }
.kpi-metrics-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(84px, 1fr)); gap: 6px; }
.kpi-box { background: rgba(2, 6, 23, 0.65); border: 1px solid rgba(148, 163, 184, 0.14); border-radius: 8px; padding: 6px 8px; display: flex; flex-direction: column; gap: 2px; }
.kpi-box small { font-size: 0.64rem; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; }
.kpi-box b { font-size: 0.82rem; color: #e2e8f0; }


.bio-matrix-box { margin: 12px 0; padding: 12px; border-radius: 12px; background: rgba(2, 6, 23, 0.55); border: 1px solid rgba(56, 189, 248, 0.22); display: flex; flex-direction: column; gap: 10px; }
.bio-matrix-head { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 6px; padding-bottom: 6px; border-bottom: 1px solid rgba(148, 163, 184, 0.14); }
.bio-matrix-head strong { font-size: 0.8rem; color: #e0f2fe; }
.bio-matrix-head span { font-size: 0.68rem; color: #94a3b8; }
.bio-param-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.bio-param-info { display: flex; flex-direction: column; flex: 1; min-width: 170px; }
.bio-param-controls { display: flex; align-items: center; gap: 10px; }
.bio-mode-select { padding: 6px 9px; border-radius: 9px; border: 1px solid rgba(56, 189, 248, 0.3); background: rgba(15, 23, 42, 0.92); color: #e2e8f0; font-size: 0.72rem; outline: none; cursor: pointer; }
.bio-mode-select:disabled { opacity: 0.45; cursor: not-allowed; }

</style>
