<template>
  <div class="bio-root">
    <!-- Aba lateral retrátil posicionada imediatamente abaixo da aba > HUD -->
    <button
      type="button"
      class="bio-edge-tab"
      :class="{ open: isOpen, live: hasLivePulse }"
      @click="toggleOpen"
      title="Abrir Bio-Monitor Corporal"
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="5" r="2.6" />
        <path d="M9 10h6l1 5h-2l-.6 6h-2.8L10 15H8l1-5z" />
      </svg>
      <span class="bio-tab-label">BIO</span>
      <span class="bio-tab-pill" :class="{ pulsing: hasLivePulse }">
        {{ activePerson?.vitals?.heart_rate_bpm ?? '--' }}
      </span>
    </button>

    <!-- Gaveta Expansível Obsidian Glass -->
    <transition name="bio-slide">
      <aside v-if="isOpen" class="bio-drawer" @click.stop>
        <header class="bio-header">
          <div class="bio-title-wrap">
            <span class="bio-live-dot" :class="{ on: hasLivePulse }"></span>
            <div>
              <h3 class="bio-person-name">{{ activePerson?.personName || 'Matheus' }}</h3>
              <span class="bio-updated">
                {{ lastUpdateText }}
              </span>
            </div>
          </div>
          <div class="bio-head-actions">
            <button type="button" class="bio-icon-btn" @click="fetchSummary" title="Atualizar sinais">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
            <button type="button" class="bio-icon-btn" @click="isOpen = false" title="Fechar">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </header>

        <!-- Seletor caso haja mais de uma pessoa monitorada -->
        <div v-if="people.length > 1" class="person-tabs">
          <button
            v-for="p in people"
            :key="p.personName"
            type="button"
            class="person-pill"
            :class="{ active: p.personName === activePerson?.personName }"
            @click="selectedName = p.personName"
          >
            {{ p.personName }}
          </button>
        </div>

        <!-- Palco Anatômico: Boneco HUD + Sinais ao Vivo -->
        <div class="bio-stage" v-if="activePerson">
          <div class="avatar-col">
            <svg viewBox="0 0 140 250" class="human-svg" aria-label="Silhueta biométrica">
              <defs>
                <linearGradient id="bodyGlow" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.55" />
                  <stop offset="100%" stop-color="#0ea5e9" stop-opacity="0.12" />
                </linearGradient>
                <clipPath id="torsoWaterClip">
                  <rect x="46" y="72" width="48" height="68" rx="14" />
                </clipPath>
              </defs>

              <!-- Grades sutis de telemetria -->
              <circle cx="70" cy="122" r="56" fill="none" stroke="rgba(56,189,248,0.12)" stroke-dasharray="3 4" />
              <circle cx="70" cy="122" r="38" fill="none" stroke="rgba(56,189,248,0.09)" />

              <!-- Silhueta Humana Minimalista -->
              <circle cx="70" cy="34" r="17" fill="url(#bodyGlow)" stroke="#38bdf8" stroke-width="1.4" />
              <path
                d="M48 64 C48 56 92 56 92 64 L106 116 C108 122 100 125 97 119 L89 86 L89 144 L95 224 C95 231 85 231 83 224 L74 156 L66 156 L57 224 C55 231 45 231 45 224 L51 144 L51 86 L43 119 C40 125 32 122 34 116 Z"
                fill="url(#bodyGlow)"
                stroke="#38bdf8"
                stroke-width="1.35"
                stroke-linejoin="round"
              />

              <!-- Preenchimento dinâmico de hidratação no tronco -->
              <rect
                x="46"
                :y="140 - Math.round(waterPct * 0.68)"
                width="48"
                :height="Math.round(waterPct * 0.68)"
                fill="rgba(14, 165, 233, 0.35)"
                clip-path="url(#torsoWaterClip)"
              />

              <!-- Ponto Sono (Cabeça) -->
              <circle cx="70" cy="34" r="4" fill="#a78bfa" />

              <!-- Ponto Coração Pulsante -->
              <circle cx="76" cy="86" r="5.5" fill="#fb7185" class="heart-core" :style="heartAnimStyle" />
              <circle cx="76" cy="86" r="10" fill="none" stroke="#fb7185" stroke-width="1.2" class="heart-ring" :style="heartAnimStyle" />

              <!-- Ponto Atividade (Pernas) -->
              <circle cx="70" cy="176" r="4.5" fill="#34d399" />
            </svg>

            <span class="activity-tag">{{ activePerson.vitals.activity_type || 'Repouso' }}</span>
          </div>

          <div class="vitals-col">
            <!-- Card Coração / SpO2 -->
            <div class="v-card heart">
              <div class="v-label">FREQUÊNCIA CARDÍACA</div>
              <div class="v-main">
                <strong>{{ activePerson.vitals.heart_rate_bpm ?? '--' }}</strong>
                <span>BPM</span>
                <small v-if="activePerson.vitals.spo2_pct != null">• SpO2 {{ activePerson.vitals.spo2_pct }}%</small>
              </div>
            </div>

            <!-- Card Atividade & Calorias -->
            <div class="v-card activity">
              <div class="v-label">ATIVIDADE &amp; GASTO</div>
              <div class="v-main">
                <strong>{{ formatNum(activePerson.vitals.steps_today) }}</strong>
                <span>passos</span>
              </div>
              <div class="v-sub">
                {{ activePerson.vitals.calories_kcal || 0 }} kcal • {{ activePerson.vitals.distance_km || 0 }} km
              </div>
              <div class="mini-bar"><i :style="{ width: stepsPct + '%', background: '#34d399' }"></i></div>
            </div>

            <!-- Card Sono & Repouso -->
            <div class="v-card sleep">
              <div class="v-label">SONO &amp; REPOUSO</div>
              <div class="v-main">
                <strong>{{ activePerson.vitals.sleep_hours != null ? activePerson.vitals.sleep_hours + 'h' : '--' }}</strong>
                <span>{{ activePerson.vitals.sleep_quality || 'Aguardando' }}</span>
              </div>
            </div>

            <!-- Card Hidratação -->
            <div class="v-card water">
              <div class="v-label">HIDRATAÇÃO HOJE</div>
              <div class="v-main">
                <strong>{{ formatNum(activePerson.vitals.water_ml) }}</strong>
                <span>/ {{ formatNum(activePerson.goals.water_ml) }} ml</span>
              </div>
              <div class="mini-bar"><i :style="{ width: waterPct + '%', background: '#38bdf8' }"></i></div>
            </div>
          </div>
        </div>

        <!-- Registro Rápido 0 Tokens (Água + Sono) -->
        <div class="quick-log-row">
          <button type="button" class="q-btn" @click="addWater(250)">+250ml Água</button>
          <button type="button" class="q-btn" @click="addWater(500)">+500ml</button>
          <button type="button" class="q-btn sleep-btn" @click="promptSleepLog">Registrar Sono</button>
        </div>

        <!-- Dispositivos alimentando esta pessoa -->
        <div class="dev-strip" v-if="activePerson?.devices?.length">
          <span v-for="d in activePerson.devices" :key="d.eventKey" class="dev-chip">
            {{ d.deviceName }}
            <b v-if="d.metrics?.battery_pct != null">{{ d.metrics.battery_pct }}%</b>
          </span>
        </div>

        <!-- Botão de Análise de Saúde pelo JARVIS -->
        <button type="button" class="analyze-btn" :disabled="analyzing" @click="askJarvisAnalysis">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 2a7 7 0 0 1 7 7c0 2.5-1.4 4.5-3 6l-1 4H9l-1-4c-1.6-1.5-3-3.5-3-6a7 7 0 0 1 7-7z"/><line x1="9" y1="22" x2="15" y2="22"/></svg>
          {{ analyzing ? 'Analisando sinais...' : 'Pedir Análise de Saúde ao JARVIS' }}
        </button>

        <div v-if="analysisText" class="analysis-box">
          <div class="analysis-head">
            <span>Análise do JARVIS</span>
            <button type="button" @click="analysisText = ''">✕</button>
          </div>
          <p>{{ analysisText }}</p>
        </div>
      </aside>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';

const isOpen = ref(false);
const people = ref<any[]>([]);
const selectedName = ref('');
const analyzing = ref(false);
const analysisText = ref('');
let pollTimer: any = null;

const activePerson = computed(() => {
  if (!people.value.length) return null;
  return people.value.find((p) => p.personName === selectedName.value) || people.value[0];
});

const waterPct = computed(() => {
  const v = Number(activePerson.value?.vitals?.water_ml || 0);
  const g = Number(activePerson.value?.goals?.water_ml || 2500);
  return Math.min(100, Math.round((v / Math.max(1, g)) * 100));
});

const stepsPct = computed(() => {
  const v = Number(activePerson.value?.vitals?.steps_today || 0);
  const g = Number(activePerson.value?.goals?.steps || 8000);
  return Math.min(100, Math.round((v / Math.max(1, g)) * 100));
});

const hasLivePulse = computed(() => {
  const ts = activePerson.value?.updatedAt;
  if (!ts) return false;
  return Date.now() - new Date(ts).getTime() < 15 * 60 * 1000;
});

const lastUpdateText = computed(() => {
  const ts = activePerson.value?.updatedAt;
  if (!ts) return 'Aguardando sincronização';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (diffSec < 60) return `Atualizado há ${diffSec}s`;
  if (diffSec < 3600) return `Atualizado há ${Math.floor(diffSec / 60)} min`;
  return `Atualizado há ${Math.floor(diffSec / 3600)}h`;
});

const heartAnimStyle = computed(() => {
  const bpm = Number(activePerson.value?.vitals?.heart_rate_bpm || 72);
  const dur = Math.max(0.45, Math.min(1.4, 60 / Math.max(40, bpm)));
  return { animationDuration: `${dur.toFixed(2)}s` };
});

function formatNum(n: any) {
  return Number(n || 0).toLocaleString('pt-BR');
}

async function fetchSummary() {
  try {
    const r = await fetch('/api/v1/sensors/summary');
    const j = await r.json();
    if (j?.success && Array.isArray(j.data)) {
      people.value = j.data;
      if (!selectedName.value && j.data[0]?.personName) {
        selectedName.value = j.data[0].personName;
      }
    }
  } catch {}
}

function toggleOpen() {
  isOpen.value = !isOpen.value;
  if (isOpen.value) fetchSummary();
}

async function addWater(ml: number) {
  try {
    const r = await fetch('/api/v1/sensors/daily-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personName: activePerson.value?.personName || 'Matheus', addWaterMl: ml })
    });
    const j = await r.json();
    if (j?.summary) people.value = j.summary;
    else await fetchSummary();
  } catch {}
}

async function promptSleepLog() {
  const val = window.prompt('Quantas horas de sono você teve na última noite? (ex.: 7.5)', '7.5');
  if (!val) return;
  const hrs = parseFloat(val.replace(',', '.'));
  if (isNaN(hrs) || hrs <= 0 || hrs > 18) return;
  try {
    const r = await fetch('/api/v1/sensors/daily-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personName: activePerson.value?.personName || 'Matheus', sleepHours: hrs })
    });
    const j = await r.json();
    if (j?.summary) people.value = j.summary;
    else await fetchSummary();
  } catch {}
}

async function askJarvisAnalysis() {
  if (analyzing.value || !activePerson.value) return;
  analyzing.value = true;
  analysisText.value = '';
  const name = activePerson.value.personName;
  const prompt = `Faça uma análise objetiva e prática da saúde de ${name} hoje com base nos dados reais: avalie batimentos, sono/repouso, atividade física, gasto calórico e ingesta de água, e dê 2 recomendações diretas para o restante do dia.`;
  try {
    const token = localStorage.getItem('jarvis_auth_jwt_token') || '';
    const sessionId = localStorage.getItem('jarvis_active_session_id') || 'sess_main_admin';
    const r = await fetch('/api/v1/webhook/ingress', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        identityToken: `${name}-Bio`,
        sessionId,
        sensorData: { type: 'chat_prompt', textPrompt: prompt }
      })
    });
    const j = await r.json();
    analysisText.value = j?.response || j?.data?.response || 'Não foi possível concluir a análise agora.';
  } catch {
    analysisText.value = 'Falha de conexão ao solicitar análise ao JARVIS.';
  } finally {
    analyzing.value = false;
  }
}

onMounted(() => {
  fetchSummary();
  pollTimer = setInterval(fetchSummary, 25000);
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});
</script>

<style scoped>
.bio-root { position: fixed; inset: 0; pointer-events: none; z-index: 44; }
.bio-edge-tab {
  pointer-events: auto;
  position: fixed;
  left: 0;
  top: calc(50% + 74px);
  width: 38px;
  padding: 10px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: rgba(7, 12, 24, 0.84);
  border: 1px solid rgba(56, 189, 248, 0.3);
  border-left: none;
  border-radius: 0 14px 14px 0;
  color: #cbd5e1;
  cursor: pointer;
  backdrop-filter: blur(14px);
  box-shadow: 4px 6px 20px rgba(0, 0, 0, 0.55);
  transition: all 0.22s ease;
}
.bio-edge-tab:hover, .bio-edge-tab.open {
  background: rgba(12, 24, 46, 0.94);
  border-color: rgba(56, 189, 248, 0.65);
  color: #e0f2fe;
}
.bio-tab-label {
  writing-mode: vertical-rl;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
}
.bio-tab-pill {
  min-width: 24px;
  padding: 2px 4px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.18);
  border: 1px solid rgba(56, 189, 248, 0.45);
  color: #7dd3fc;
  font-size: 9px;
  font-weight: 700;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.bio-tab-pill.pulsing {
  background: rgba(16, 185, 129, 0.22);
  border-color: rgba(52, 211, 153, 0.6);
  color: #6ee7b7;
}

.bio-drawer {
  pointer-events: auto;
  position: fixed;
  left: 10px;
  top: max(env(safe-area-inset-top, 16px) + 64px, 84px);
  bottom: calc(env(safe-area-inset-bottom, 12px) + 92px);
  width: min(356px, calc(100vw - 20px));
  background: rgba(6, 11, 22, 0.93);
  border: 1px solid rgba(56, 189, 248, 0.34);
  border-top-color: rgba(186, 230, 253, 0.3);
  border-radius: 20px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  backdrop-filter: blur(22px);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.8);
  box-sizing: border-box;
}
.bio-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.bio-title-wrap { display: flex; align-items: center; gap: 9px; }
.bio-live-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
.bio-live-dot.on { background: #34d399; box-shadow: 0 0 10px #34d399; }
.bio-person-name { margin: 0; font-size: 14.5px; font-weight: 700; color: #f8fafc; letter-spacing: 0.02em; }
.bio-updated { font-size: 10.5px; color: #94a3b8; }
.bio-head-actions { display: flex; gap: 6px; }
.bio-icon-btn {
  width: 28px; height: 28px; border-radius: 9px;
  background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(148, 163, 184, 0.2);
  color: #94a3b8; display: flex; align-items: center; justify-content: center; cursor: pointer;
}
.bio-icon-btn:hover { color: #f8fafc; border-color: rgba(56, 189, 248, 0.5); }

.person-tabs { display: flex; gap: 6px; overflow-x: auto; }
.person-pill {
  padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
  background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(148, 163, 184, 0.2);
  color: #94a3b8; cursor: pointer;
}
.person-pill.active { background: rgba(14, 165, 233, 0.2); border-color: #38bdf8; color: #e0f2fe; }

.bio-stage { display: grid; grid-template-columns: 112px 1fr; gap: 10px; align-items: center; }
.avatar-col {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  background: radial-gradient(circle at 50% 45%, rgba(14, 165, 233, 0.14), rgba(2, 6, 23, 0.55));
  border: 1px solid rgba(56, 189, 248, 0.18);
  border-radius: 14px; padding: 8px 4px;
}
.human-svg { width: 100px; height: 186px; }
.heart-core { transform-origin: 76px 86px; animation: beatCore 0.85s infinite ease-in-out; }
.heart-ring { transform-origin: 76px 86px; animation: beatRing 0.85s infinite ease-out; }
@keyframes beatCore { 0%, 100% { transform: scale(1); } 25% { transform: scale(1.25); } }
@keyframes beatRing { 0% { transform: scale(0.7); opacity: 0.9; } 100% { transform: scale(1.75); opacity: 0; } }
.activity-tag {
  margin-top: 2px; font-size: 9.5px; font-weight: 700; text-transform: uppercase;
  letter-spacing: 0.08em; color: #6ee7b7; background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.35); border-radius: 999px; padding: 2px 8px;
}

.vitals-col { display: flex; flex-direction: column; gap: 7px; }
.v-card {
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-left: 2.5px solid #38bdf8;
  border-radius: 11px; padding: 7px 9px;
}
.v-card.heart { border-left-color: #fb7185; }
.v-card.activity { border-left-color: #34d399; }
.v-card.sleep { border-left-color: #a78bfa; }
.v-card.water { border-left-color: #38bdf8; }
.v-label { font-size: 9px; font-weight: 700; letter-spacing: 0.08em; color: #64748b; }
.v-main { display: flex; align-items: baseline; gap: 5px; margin-top: 2px; color: #cbd5e1; font-size: 11px; }
.v-main strong { font-size: 16px; color: #f8fafc; font-variant-numeric: tabular-nums; }
.v-main small { color: #94a3b8; font-size: 10px; }
.v-sub { font-size: 10px; color: #94a3b8; margin-top: 1px; }
.mini-bar { height: 4px; background: rgba(30, 41, 59, 0.9); border-radius: 999px; overflow: hidden; margin-top: 5px; }
.mini-bar i { display: block; height: 100%; border-radius: 999px; transition: width 0.35s ease; }

.quick-log-row { display: grid; grid-template-columns: 1fr 0.8fr 1fr; gap: 6px; }
.q-btn {
  padding: 7px 6px; border-radius: 10px; font-size: 10.5px; font-weight: 600; cursor: pointer;
  background: rgba(14, 165, 233, 0.14); border: 1px solid rgba(56, 189, 248, 0.35); color: #bae6fd;
}
.q-btn:hover { background: rgba(14, 165, 233, 0.28); }
.q-btn.sleep-btn { background: rgba(167, 139, 250, 0.14); border-color: rgba(167, 139, 250, 0.38); color: #ddd6fe; }

.dev-strip { display: flex; flex-wrap: wrap; gap: 5px; }
.dev-chip {
  font-size: 10px; color: #94a3b8; background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.18); border-radius: 999px; padding: 2px 8px;
}
.dev-chip b { color: #6ee7b7; margin-left: 4px; }

.analyze-btn {
  width: 100%; padding: 9px 12px; border-radius: 12px; border: 1px solid rgba(56, 189, 248, 0.5);
  background: linear-gradient(135deg, rgba(14, 165, 233, 0.28), rgba(2, 132, 199, 0.42));
  color: #f0f9ff; font-size: 11.5px; font-weight: 700; cursor: pointer;
  display: flex; align-items: center; justify-content: center; gap: 7px;
}
.analyze-btn:disabled { opacity: 0.6; cursor: wait; }

.analysis-box {
  background: rgba(2, 6, 23, 0.85); border: 1px solid rgba(56, 189, 248, 0.35);
  border-radius: 12px; padding: 9px 10px; font-size: 11.5px; line-height: 1.45; color: #e2e8f0;
}
.analysis-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; font-size: 10px; font-weight: 700; color: #38bdf8; text-transform: uppercase; }
.analysis-head button { background: none; border: none; color: #94a3b8; cursor: pointer; }
.analysis-box p { margin: 0; white-space: pre-wrap; }

.bio-slide-enter-active, .bio-slide-leave-active { transition: all 0.24s ease; }
.bio-slide-enter-from, .bio-slide-leave-to { opacity: 0; transform: translateX(-22px); }
</style>
