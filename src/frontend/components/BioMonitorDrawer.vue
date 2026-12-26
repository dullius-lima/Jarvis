<template>
  <div class="bio-root">
    <!-- Aba lateral retrátil posicionada imediatamente abaixo da aba > HUD -->
    
  
      <div style="margin-top:8px;padding:8px;border:1px solid rgba(56,189,248,0.28);border-radius:10px;background:rgba(15,23,42,0.75);">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" @click="showManualVitals = !showManualVitals"
            style="flex:1;padding:6px 8px;border-radius:8px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font-size:11px;cursor:pointer;">
            {{ showManualVitals ? '▲ Fechar Manual' : '➕ Sinais Manuais' }}
          </button>
          <button type="button" :disabled="checkingWatchNow" @click="triggerWatchCheckFromDrawer"
            style="flex:1;padding:6px 8px;border-radius:8px;border:1px solid #34d399;background:#064e3b;color:#d1fae5;font-size:11px;cursor:pointer;">
            {{ checkingWatchNow ? '⏳ Medindo...' : '📡 Checar Relógio' }}
          </button>
        </div>

        <div v-if="showManualVitals" style="margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:5px;">
          <input v-model="mvBpm" type="number" placeholder="BPM (ex: 72)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvSpo2" type="number" placeholder="SpO2 % (ex: 98)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvPas" type="number" placeholder="PA Sis (ex: 120)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvPad" type="number" placeholder="PA Dia (ex: 80)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvTemp" type="text" placeholder="Temp °C (36.5)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvFr" type="number" placeholder="FR irpm (16)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvGlu" type="number" placeholder="Glicemia mg/dL" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <input v-model="mvPeso" type="text" placeholder="Peso kg (80.5)" style="padding:5px;border-radius:6px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:11px;" />
          <button type="button" :disabled="savingManualVitals" @click="submitManualVitals"
            style="grid-column:1 / span 2;padding:7px;border-radius:7px;border:none;background:#22d3ee;color:#020617;font-weight:700;font-size:11.5px;cursor:pointer;">
            {{ savingManualVitals ? 'Gravando...' : '💾 Salvar Sinais no Banco' }}
          </button>
        </div>

        <div v-if="manualFeedback" style="margin-top:6px;font-size:10.5px;color:#7dd3fc;">{{ manualFeedback }}</div>
      </div>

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
            <!-- Gauge Circular de Prontidão (0-100) -->
            <div class="readiness-ring" :title="`Índice de Prontidão: ${readinessScore}/100`">
              <svg viewBox="0 0 36 36" width="34" height="34">
                <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="2.8" />
                <circle
                  cx="18" cy="18" r="15" fill="none"
                  :stroke="readinessColor" stroke-width="2.8"
                  stroke-linecap="round"
                  :stroke-dasharray="`${Math.round(readinessScore * 0.942)} 95`"
                  transform="rotate(-90 18 18)"
                />
              </svg>
              <span :style="{ color: readinessColor }">{{ readinessScore }}</span>
            </div>
            <div>
              <div class="name-line">
                <span class="bio-live-dot" :class="{ on: hasLivePulse }"></span>
                <h3 class="bio-person-name">{{ activePerson?.personName || 'Matheus' }}</h3>
              </div>
              <span class="bio-updated">{{ lastUpdateText }}</span>
            </div>
          </div>
          <div class="bio-head-actions">
            <button type="button" class="bio-icon-btn" @click="refreshAll" title="Atualizar sinais e gráfico">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
            <button type="button" class="bio-icon-btn" @click="isOpen = false" title="Fechar">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </header>

        <!-- Seletor de pessoa monitorada (quando > 1) -->
        <div v-if="people.length > 1" class="person-tabs">
          <button
            v-for="p in people"
            :key="p.personName"
            type="button"
            class="person-pill"
            :class="{ active: p.personName === activePerson?.personName }"
            @click="selectPerson(p.personName)"
          >
            {{ p.personName }}
          </button>
        </div>

        <!-- Alerta de Anomalia (só aparece se houver registro nos últimos 30 dias) -->
        <div v-if="anomalies.length > 0" class="anomaly-banner">
          <span class="anom-dot"></span>
          <div class="anom-text">
            <strong>Alerta Biométrico ({{ anomalies.length }})</strong>
            <span>{{ anomalies[0].description }} • {{ formatShortTime(anomalies[0].recordedAt) }}</span>
          </div>
        </div>

        <!-- Palco Anatômico: Boneco HUD 3D + Sinais ao Vivo -->
        <div class="bio-stage" v-if="activePerson">
          <div class="avatar-col">
            <svg viewBox="0 0 140 256" class="human-svg" aria-label="Silhueta biométrica">
              <defs>
                <linearGradient id="bodyGlow" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.58" />
                  <stop offset="100%" stop-color="#0ea5e9" stop-opacity="0.1" />
                </linearGradient>
                <clipPath id="torsoWaterClip">
                  <rect x="46" y="72" width="48" height="68" rx="14" />
                </clipPath>
              </defs>

              <!-- Base orbital em perspectiva 3D -->
              <ellipse cx="70" cy="236" rx="48" ry="11" fill="rgba(14,165,233,0.08)" stroke="rgba(56,189,248,0.4)" stroke-width="1" stroke-dasharray="4 3" />
              <ellipse cx="70" cy="236" rx="28" ry="6" fill="none" stroke="rgba(56,189,248,0.28)" stroke-width="1" />
              <circle cx="70" cy="118" r="54" fill="none" stroke="rgba(56,189,248,0.11)" stroke-dasharray="3 4" />

              <!-- Silhueta Humana -->
              <circle cx="70" cy="34" r="17" fill="url(#bodyGlow)" stroke="#38bdf8" stroke-width="1.4" />
              <path
                d="M48 64 C48 56 92 56 92 64 L106 116 C108 122 100 125 97 119 L89 86 L89 144 L95 224 C95 231 85 231 83 224 L74 156 L66 156 L57 224 C55 231 45 231 45 224 L51 144 L51 86 L43 119 C40 125 32 122 34 116 Z"
                fill="url(#bodyGlow)"
                stroke="#38bdf8"
                stroke-width="1.35"
                stroke-linejoin="round"
              />

              <!-- Preenchimento dinâmico de hidratação -->
              <rect
                x="46"
                :y="140 - Math.round(waterPct * 0.68)"
                width="48"
                :height="Math.round(waterPct * 0.68)"
                fill="rgba(14, 165, 233, 0.38)"
                clip-path="url(#torsoWaterClip)"
              />

              <!-- Pontos anatômicos -->
              <circle cx="70" cy="34" r="4" fill="#a78bfa" />
              <circle cx="76" cy="86" r="5.5" fill="#fb7185" class="heart-core" :style="heartAnimStyle" />
              <circle cx="76" cy="86" r="10" fill="none" stroke="#fb7185" stroke-width="1.2" class="heart-ring" :style="heartAnimStyle" />
              <circle cx="70" cy="176" r="4.5" fill="#34d399" />
            </svg>
            <span class="activity-tag">{{ activePerson.vitals.activity_type || 'Repouso' }}</span>
          </div>

          <div class="vitals-col">
            <div class="v-card heart">
              <div class="v-label">FREQUÊNCIA CARDÍACA</div>
              <div class="v-main">
                <strong>{{ activePerson.vitals.heart_rate_bpm ?? '--' }}</strong>
                <span>BPM</span>
                <small v-if="activePerson.vitals.spo2_pct != null">• SpO2 {{ activePerson.vitals.spo2_pct }}%</small>
              </div>
            </div>

            <div class="v-card activity">
              <div class="v-label">ATIVIDADE &amp; GASTO</div>
              <div class="v-main">
                <strong>{{ formatNum(activePerson.vitals.steps_today) }}</strong>
                <span>passos</span>
              </div>
              <div class="v-sub">{{ activePerson.vitals.calories_kcal || 0 }} kcal • {{ activePerson.vitals.distance_km || 0 }} km</div>
              <div class="mini-bar"><i :style="{ width: stepsPct + '%', background: '#34d399' }"></i></div>
            </div>

            <div class="v-card sleep">
              <div class="v-label">SONO &amp; REPOUSO</div>
              <div class="v-main">
                <strong>{{ activePerson.vitals.sleep_hours != null ? activePerson.vitals.sleep_hours + 'h' : '--' }}</strong>
                <span>{{ activePerson.vitals.sleep_quality || 'Aguardando' }}</span>
              </div>
            </div>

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

        <!-- Gráfico Holográfico 3D Interativo (24h Alta Resolução / 7 Dias) -->
        <section class="holo-chart-card">
          <div class="chart-head">
            <div class="chart-title">
              <span>{{ chartMode === '24h' ? 'CURVA BPM • 24H' : 'EVOLUÇÃO • 7 DIAS' }}</span>
              <small v-if="chartInspectText" class="inspect-pill">{{ chartInspectText }}</small>
            </div>
            <div class="chart-tabs">
              <button type="button" :class="{ active: chartMode === '24h' }" @click="chartMode = '24h'; selectedIdx = null">24h</button>
              <button type="button" :class="{ active: chartMode === '7d' }" @click="chartMode = '7d'; selectedIdx = null">7d</button>
            </div>
          </div>

          <!-- Modo 24h: Curva SVG com perspectiva e brilho -->
          <div v-if="chartMode === '24h'" class="chart-canvas-wrap">
            <svg v-if="bpmPlotPoints.length > 0" viewBox="0 0 300 102" class="holo-svg">
              <defs>
                <linearGradient id="bpmAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.45" />
                  <stop offset="65%" stop-color="#0ea5e9" stop-opacity="0.12" />
                  <stop offset="100%" stop-color="#020617" stop-opacity="0" />
                </linearGradient>
                <filter id="neonGlow" x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="2.2" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              <!-- Plano de piso 3D em perspectiva -->
              <polygon points="24,80 294,80 300,98 14,98" fill="rgba(14,165,233,0.06)" />
              <line x1="24" y1="20" x2="294" y2="20" stroke="rgba(148,163,184,0.12)" stroke-dasharray="2 3" />
              <line x1="24" y1="50" x2="294" y2="50" stroke="rgba(148,163,184,0.12)" stroke-dasharray="2 3" />
              <line x1="24" y1="80" x2="294" y2="80" stroke="rgba(56,189,248,0.28)" />

              <!-- Rótulos eixo Y -->
              <text x="20" y="23" text-anchor="end" class="axis-txt">{{ bpmBounds.max }}</text>
              <text x="20" y="53" text-anchor="end" class="axis-txt">{{ Math.round((bpmBounds.max + bpmBounds.min) / 2) }}</text>
              <text x="20" y="83" text-anchor="end" class="axis-txt">{{ bpmBounds.min }}</text>

              <!-- Área preenchida e curva neon -->
              <path v-if="bpmPlotPoints.length > 1" :d="bpmAreaPath" fill="url(#bpmAreaGrad)" />
              <path v-if="bpmPlotPoints.length > 1" :d="bpmLinePath" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" filter="url(#neonGlow)" />

              <!-- Pontos interativos -->
              <g v-for="(pt, idx) in bpmPlotPoints" :key="idx" @click="selectedIdx = idx" style="cursor:pointer;">
                <line v-if="selectedIdx === idx" :x1="pt.x" y1="12" :x2="pt.x" y2="80" stroke="rgba(56,189,248,0.45)" stroke-dasharray="2 2" />
                <circle
                  :cx="pt.x" :cy="pt.y"
                  :r="selectedIdx === idx ? 4.4 : (bpmPlotPoints.length > 24 ? 2.1 : 3)"
                  :fill="pt.bpm >= 110 ? '#fb7185' : (selectedIdx === idx ? '#f8fafc' : '#38bdf8')"
                  stroke="#020617" stroke-width="1"
                />
              </g>

              <!-- Rótulos eixo X -->
              <text x="26" y="95" text-anchor="start" class="axis-txt">{{ bpmPlotPoints[0].label }}</text>
              <text v-if="bpmPlotPoints.length > 2" x="159" y="95" text-anchor="middle" class="axis-txt">{{ bpmPlotPoints[Math.floor(bpmPlotPoints.length / 2)].label }}</text>
              <text x="292" y="95" text-anchor="end" class="axis-txt">{{ bpmPlotPoints[bpmPlotPoints.length - 1].label }}</text>
            </svg>
            <div v-else class="chart-empty">
              Aguardando novas leituras de BPM para traçar a curva 24h.
            </div>
          </div>

          <!-- Modo 7 Dias: Barras 3D de Passos + Repouso -->
          <div v-else class="chart-canvas-wrap">
            <svg v-if="historyBars.length > 0" viewBox="0 0 300 102" class="holo-svg">
              <defs>
                <linearGradient id="barGrad3d" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#34d399" stop-opacity="0.95" />
                  <stop offset="100%" stop-color="#0284c7" stop-opacity="0.35" />
                </linearGradient>
              </defs>
              <polygon points="14,80 290,80 296,97 8,97" fill="rgba(52,211,153,0.06)" />
              <line x1="14" y1="80" x2="290" y2="80" stroke="rgba(52,211,153,0.28)" />
              <g v-for="(b, idx) in historyBars" :key="b.dateKey" @click="selectedIdx = idx" style="cursor:pointer;">
                <!-- Face lateral 3D -->
                <polygon
                  :points="`${b.x + b.w},${b.y} ${b.x + b.w + 5},${b.y - 4} ${b.x + b.w + 5},76 ${b.x + b.w},80`"
                  fill="rgba(14,165,233,0.35)"
                />
                <!-- Topo 3D -->
                <polygon
                  :points="`${b.x},${b.y} ${b.x + 5},${b.y - 4} ${b.x + b.w + 5},${b.y - 4} ${b.x + b.w},${b.y}`"
                  fill="#6ee7b7"
                />
                <!-- Frente da barra -->
                <rect
                  :x="b.x" :y="b.y" :width="b.w" :height="Math.max(3, 80 - b.y)"
                  rx="2" fill="url(#barGrad3d)"
                  :stroke="selectedIdx === idx ? '#f8fafc' : 'rgba(110,231,183,0.45)'"
                  stroke-width="0.9"
                />
                <text :x="b.x + b.w / 2" y="94" text-anchor="middle" class="axis-txt">{{ b.shortDay }}</text>
              </g>
            </svg>
            <div v-else class="chart-empty">
              O histórico diário será preenchido automaticamente conforme os sinais chegam.
            </div>
          </div>
        </section>

        <!-- Último ECG registrado (se existir) -->
        <div v-if="latestEcg" class="ecg-strip">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#fb7185" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
          <span>Último ECG: <strong>{{ latestEcg.classification }}</strong>{{ latestEcg.avgBpm ? ` (${latestEcg.avgBpm} BPM)` : '' }} • {{ formatShortTime(latestEcg.recordedAt) }}</span>
        </div>

        <!-- Registro Rápido 0 Tokens (Água + Sono + ECG) -->
        <div class="quick-log-row">
          <button type="button" class="q-btn" @click="addWater(250)">+250ml</button>
          <button type="button" class="q-btn" @click="addWater(500)">+500ml</button>
          <button type="button" class="q-btn sleep-btn" @click="promptSleepLog">+ Sono</button>
          <button type="button" class="q-btn ecg-btn" @click="promptEcgLog">+ ECG</button>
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

function bioAuthHeaders(extra: Record<string, string> = {}) {
  const tok = localStorage.getItem('jarvis_token') || localStorage.getItem('token') || localStorage.getItem('jwt') || '';
  return tok ? { Authorization: `Bearer ${tok}`, ...extra } : { ...extra };
}

import { ref, computed, onMounted, onUnmounted } from 'vue';

const isOpen = ref(false);
const people = ref<any[]>([]);
const selectedName = ref('');
const intradayPoints = ref<any[]>([]);
const history7d = ref<any[]>([]);
const anomalies = ref<any[]>([]);
const ecgRecords = ref<any[]>([]);
const chartMode = ref<'24h' | '7d'>('24h');
const selectedIdx = ref<number | null>(null);
const analyzing = ref(false);
const analysisText = ref('');
let pollTimer: any = null;

const activePerson = computed(() => {
  if (!people.value.length) return null;
  return people.value.find((p) => p.personName === selectedName.value) || people.value[0];
});

const latestEcg = computed(() => ecgRecords.value[0] || null);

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

const readinessScore = computed(() => {
  const v = activePerson.value?.vitals;
  if (!v) return 70;
  const sl = v.sleep_hours;
  const sleepPts = sl == null ? 20 : sl >= 7 ? 35 : sl >= 6 ? 27 : sl >= 5 ? 18 : 10;
  const waterPts = Math.round((waterPct.value / 100) * 25);
  const actPts = Math.round((stepsPct.value / 100) * 25);
  const bpm = v.heart_rate_bpm;
  const hrPts = bpm == null ? 10 : (bpm >= 50 && bpm <= 85) ? 15 : (bpm >= 45 && bpm <= 100) ? 11 : 6;
  return Math.max(0, Math.min(100, sleepPts + waterPts + actPts + hrPts));
});

const readinessColor = computed(() => {
  if (readinessScore.value >= 75) return '#34d399';
  if (readinessScore.value >= 50) return '#38bdf8';
  return '#f59e0b';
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

// Preparação dos pontos 24h (usa intraday; fallback para curva horária ou BPM atual)
const rawBpmSeries = computed(() => {
  const pts = intradayPoints.value
    .filter((p) => p && p.bpm != null && Number(p.bpm) > 30)
    .slice(-48)
    .map((p) => ({
      bpm: Number(p.bpm),
      label: formatHourMin(p.recordedAt),
      activity: p.activity_type || 'Repouso'
    }));
  if (pts.length > 0) return pts;

  const todayH = history7d.value[0]?.hourly_bpm;
  if (todayH && typeof todayH === 'object') {
    return Object.keys(todayH).sort().map((hr) => ({
      bpm: Number(todayH[hr].avg || 0),
      label: `${hr}:00`,
      activity: 'Média horária'
    })).filter((x) => x.bpm > 30);
  }

  const liveBpm = activePerson.value?.vitals?.heart_rate_bpm;
  if (liveBpm != null) {
    return [{ bpm: Number(liveBpm), label: 'Agora', activity: activePerson.value?.vitals?.activity_type || 'Repouso' }];
  }
  return [];
});

const bpmBounds = computed(() => {
  const arr = rawBpmSeries.value.map((x) => x.bpm);
  if (!arr.length) return { min: 50, max: 120 };
  const min = Math.max(40, Math.floor((Math.min(...arr) - 8) / 5) * 5);
  const max = Math.min(210, Math.ceil((Math.max(...arr) + 8) / 5) * 5);
  return { min, max: Math.max(min + 20, max) };
});

const bpmPlotPoints = computed(() => {
  const list = rawBpmSeries.value;
  if (!list.length) return [];
  const { min, max } = bpmBounds.value;
  const span = Math.max(1, max - min);
  return list.map((item, idx) => {
    const x = list.length === 1 ? 159 : 26 + (idx / (list.length - 1)) * 266;
    const y = 16 + (1 - (item.bpm - min) / span) * 64;
    return { ...item, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  });
});

const bpmLinePath = computed(() => {
  const pts = bpmPlotPoints.value;
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const cx = ((pts[i - 1].x + pts[i].x) / 2).toFixed(1);
    d += ` Q ${cx} ${pts[i - 1].y}, ${cx} ${((pts[i - 1].y + pts[i].y) / 2).toFixed(1)} T ${pts[i].x} ${pts[i].y}`;
  }
  return d;
});

const bpmAreaPath = computed(() => {
  const pts = bpmPlotPoints.value;
  if (pts.length < 2) return '';
  return `${bpmLinePath.value} L ${pts[pts.length - 1].x} 80 L ${pts[0].x} 80 Z`;
});

const historyBars = computed(() => {
  const list = [...history7d.value].slice(0, 7).reverse();
  if (!list.length) return [];
  const maxSteps = Math.max(1000, ...list.map((d) => Number(d.steps_today || 0)));
  const slot = 266 / list.length;
  const w = Math.min(26, Math.max(12, slot - 12));
  return list.map((d, idx) => {
    const steps = Number(d.steps_today || 0);
    const h = Math.round((steps / maxSteps) * 60);
    const x = Math.round(18 + idx * slot + (slot - w) / 2);
    const y = 80 - Math.max(4, h);
    const parts = String(d.dateKey || '').split('-');
    const shortDay = parts.length === 3 ? `${parts[2]}/${parts[1]}` : String(idx + 1);
    return {
      dateKey: d.dateKey || String(idx),
      shortDay,
      steps,
      kcal: Number(d.calories_kcal || 0),
      restBpm: d.resting_bpm_avg ?? null,
      sleep: d.sleep_hours ?? null,
      x,
      y,
      w
    };
  });
});

const chartInspectText = computed(() => {
  if (chartMode.value === '24h') {
    const pts = bpmPlotPoints.value;
    if (!pts.length) return '';
    const pt = selectedIdx.value != null && pts[selectedIdx.value] ? pts[selectedIdx.value] : pts[pts.length - 1];
    return `${pt.label} • ${pt.bpm} BPM (${pt.activity})`;
  } else {
    const bars = historyBars.value;
    if (!bars.length) return '';
    const b = selectedIdx.value != null && bars[selectedIdx.value] ? bars[selectedIdx.value] : bars[bars.length - 1];
    return `${b.shortDay} • ${formatNum(b.steps)}p • ${b.kcal}kcal${b.restBpm ? ` • ${b.restBpm}bpm` : ''}`;
  }
});

function formatNum(n: any) {
  return Number(n || 0).toLocaleString('pt-BR');
}

function formatHourMin(iso?: string) {
  if (!iso) return '--:--';
  try {
    return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '--:--';
  }
}

function formatShortTime(iso?: string) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

async function fetchSummary() {
  try {
    const r = await fetch('/api/v1/sensors/summary', { headers: bioAuthHeaders() });
    const j = await r.json();
    if (j?.success && Array.isArray(j.data)) {
      people.value = j.data;
      if (!selectedName.value && j.data[0]?.personName) {
        selectedName.value = j.data[0].personName;
      }
    }
  } catch {}
}

async function fetchChartsAndEvents() {
  const person = encodeURIComponent(activePerson.value?.personName || selectedName.value || 'Matheus');
  await Promise.all([
    fetch(`/api/v1/sensors/intraday?hours=24&person=${person}`).then((r) => r.json()).then((j) => {
      if (j?.success && Array.isArray(j.data)) intradayPoints.value = j.data;
    }).catch(() => {}),
    fetch(`/api/v1/sensors/history?days=7&person=${person}`).then((r) => r.json()).then((j) => {
      if (j?.success && Array.isArray(j.data)) history7d.value = j.data;
    }).catch(() => {}),
    fetch(`/api/v1/sensors/anomalies?days=30&person=${person}`).then((r) => r.json()).then((j) => {
      if (j?.success && Array.isArray(j.data)) anomalies.value = j.data;
    }).catch(() => {}),
    fetch(`/api/v1/sensors/ecg?person=${person}`).then((r) => r.json()).then((j) => {
      if (j?.success && Array.isArray(j.data)) ecgRecords.value = j.data;
    }).catch(() => {})
  ]);
}

async function refreshAll() {
  await fetchSummary();
  await fetchChartsAndEvents();
}

function selectPerson(name: string) {
  selectedName.value = name;
  selectedIdx.value = null;
  fetchChartsAndEvents();
}

function toggleOpen() {
  isOpen.value = !isOpen.value;
  if (isOpen.value) refreshAll();
}

async function addWater(ml: number) {
  try {
    const r = await fetch('/api/v1/sensors/daily-log', {
      method: 'POST',
      headers: bioAuthHeaders({ 'Content-Type': 'application/json' }),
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
      headers: bioAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ personName: activePerson.value?.personName || 'Matheus', sleepHours: hrs })
    });
    const j = await r.json();
    if (j?.summary) people.value = j.summary;
    else await fetchSummary();
  } catch {}
}

async function promptEcgLog() {
  const cls = window.prompt('Resultado do ECG (Samsung Health Monitor):', 'Ritmo Sinusal');
  if (!cls) return;
  const bpmStr = window.prompt('BPM médio do ECG (opcional):', String(activePerson.value?.vitals?.heart_rate_bpm || ''));
  const avgBpm = bpmStr ? Number(bpmStr) : null;
  try {
    await fetch('/api/v1/sensors/ecg', {
      method: 'POST',
      headers: bioAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        personName: activePerson.value?.personName || 'Matheus',
        classification: cls.trim(),
        avgBpm: avgBpm && !isNaN(avgBpm) ? avgBpm : null,
        source: 'Samsung Health Monitor'
      })
    });
    await fetchChartsAndEvents();
  } catch {}
}

async function askJarvisAnalysis() {
  if (analyzing.value || !activePerson.value) return;
  analyzing.value = true;
  analysisText.value = '';
  const name = activePerson.value.personName;
  const prompt = `Faça uma análise objetiva e prática da saúde de ${name} com base nos sinais reais, curva de 24h, histórico recente e ECG (se houver): avalie batimentos, sono/repouso, atividade física, gasto calórico, hidratação e eventuais anomalias, e dê 2 recomendações diretas.`;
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
  pollTimer = setInterval(() => {
    fetchSummary();
    if (isOpen.value) fetchChartsAndEvents();
  }, 25000);
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});

const showManualVitals = ref(false);
const savingManualVitals = ref(false);
const checkingWatchNow = ref(false);
const manualFeedback = ref('');
const mvBpm = ref('');
const mvPas = ref('');
const mvPad = ref('');
const mvSpo2 = ref('');
const mvTemp = ref('');
const mvFr = ref('');
const mvGlu = ref('');
const mvPeso = ref('');

async function submitManualVitals() {
  savingManualVitals.value = true;
  manualFeedback.value = 'Salvando no banco...';
  try {
    const res = await fetch('/api/v1/sensors/manual-vitals', {
      method: 'POST',
      headers: bioAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        heart_rate_bpm: mvBpm.value || undefined,
        blood_pressure_sys: mvPas.value || undefined,
        blood_pressure_dia: mvPad.value || undefined,
        spo2_pct: mvSpo2.value || undefined,
        temperature_c: mvTemp.value || undefined,
        respiratory_rate: mvFr.value || undefined,
        glucose_mg_dl: mvGlu.value || undefined,
        weight_kg: mvPeso.value || undefined
      })
    });
    const j = await res.json();
    if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
    manualFeedback.value = '✅ Salvo: ' + (j.savedFields || []).join(', ');
    mvBpm.value = mvPas.value = mvPad.value = mvSpo2.value = mvTemp.value = mvFr.value = mvGlu.value = mvPeso.value = '';
    if (typeof loadBioSummary === 'function') await loadBioSummary();
    else if (typeof fetchSummary === 'function') await fetchSummary();
  } catch (e: any) {
    manualFeedback.value = '❌ ' + (e?.message || 'Erro ao salvar');
  } finally {
    savingManualVitals.value = false;
  }
}

async function triggerWatchCheckFromDrawer() {
  checkingWatchNow.value = true;
  manualFeedback.value = '📡 Acionando sensor do relógio...';
  try {
    const res = await fetch('/api/v1/sensors/check-watch', {
      method: 'POST',
      headers: bioAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ deviceId: 'watch' })
    });
    const j = await res.json();
    manualFeedback.value = (j.live ? '✅ ' : '⚠️ ') + (j.message || 'Concluído');
    if (typeof loadBioSummary === 'function') await loadBioSummary();
    else if (typeof fetchSummary === 'function') await fetchSummary();
  } catch (e: any) {
    manualFeedback.value = '❌ ' + (e?.message || 'Falha de rede');
  } finally {
    checkingWatchNow.value = false;
  }
}

</script>

<style scoped>
.bio-root { position: fixed; inset: 0; pointer-events: none; z-index: 95; }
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
.bio-tab-label { writing-mode: vertical-rl; font-size: 9.5px; font-weight: 700; letter-spacing: 0.16em; }
.bio-tab-pill {
  min-width: 24px; padding: 2px 4px; border-radius: 999px;
  background: rgba(56, 189, 248, 0.18); border: 1px solid rgba(56, 189, 248, 0.45);
  color: #7dd3fc; font-size: 9px; font-weight: 700; text-align: center; font-variant-numeric: tabular-nums;
}
.bio-tab-pill.pulsing { background: rgba(16, 185, 129, 0.22); border-color: rgba(52, 211, 153, 0.6); color: #6ee7b7; }

.bio-drawer {
  pointer-events: auto;
  position: fixed;
  left: 10px;
  top: max(env(safe-area-inset-top, 16px) + 64px, 84px);
  bottom: calc(env(safe-area-inset-bottom, 12px) + 92px);
  width: min(362px, calc(100vw - 20px));
  background: rgba(6, 11, 22, 0.94);
  border: 1px solid rgba(56, 189, 248, 0.34);
  border-top-color: rgba(186, 230, 253, 0.32);
  border-radius: 20px;
  padding: 13px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow-y: auto;
  backdrop-filter: blur(22px);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.82);
  box-sizing: border-box;
}
.bio-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.bio-title-wrap { display: flex; align-items: center; gap: 9px; }
.readiness-ring { position: relative; width: 34px; height: 34px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.readiness-ring span { position: absolute; font-size: 10px; font-weight: 800; font-variant-numeric: tabular-nums; }
.name-line { display: flex; align-items: center; gap: 6px; }
.bio-live-dot { width: 7px; height: 7px; border-radius: 50%; background: #64748b; }
.bio-live-dot.on { background: #34d399; box-shadow: 0 0 9px #34d399; }
.bio-person-name { margin: 0; font-size: 14px; font-weight: 700; color: #f8fafc; }
.bio-updated { font-size: 10px; color: #94a3b8; }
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
  background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(148, 163, 184, 0.2); color: #94a3b8; cursor: pointer;
}
.person-pill.active { background: rgba(14, 165, 233, 0.2); border-color: #38bdf8; color: #e0f2fe; }

.anomaly-banner {
  display: flex; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 11px;
  background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(248, 113, 113, 0.42);
}
.anom-dot { width: 8px; height: 8px; border-radius: 50%; background: #f87171; box-shadow: 0 0 8px #ef4444; flex-shrink: 0; }
.anom-text { display: flex; flex-direction: column; gap: 1px; font-size: 10px; color: #fecaca; }
.anom-text strong { font-size: 10.5px; color: #fee2e2; }

.bio-stage { display: grid; grid-template-columns: 108px 1fr; gap: 9px; align-items: center; }
.avatar-col {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  background: radial-gradient(circle at 50% 45%, rgba(14, 165, 233, 0.14), rgba(2, 6, 23, 0.55));
  border: 1px solid rgba(56, 189, 248, 0.18); border-radius: 14px; padding: 7px 4px;
}
.human-svg { width: 96px; height: 180px; }
.heart-core { transform-origin: 76px 86px; animation: beatCore 0.85s infinite ease-in-out; }
.heart-ring { transform-origin: 76px 86px; animation: beatRing 0.85s infinite ease-out; }
@keyframes beatCore { 0%, 100% { transform: scale(1); } 25% { transform: scale(1.25); } }
@keyframes beatRing { 0% { transform: scale(0.7); opacity: 0.9; } 100% { transform: scale(1.75); opacity: 0; } }
.activity-tag {
  margin-top: 2px; font-size: 9px; font-weight: 700; text-transform: uppercase;
  letter-spacing: 0.08em; color: #6ee7b7; background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.35); border-radius: 999px; padding: 2px 7px;
}

.vitals-col { display: flex; flex-direction: column; gap: 6px; }
.v-card {
  background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.16);
  border-left: 2.5px solid #38bdf8; border-radius: 10px; padding: 6px 8px;
}
.v-card.heart { border-left-color: #fb7185; }
.v-card.activity { border-left-color: #34d399; }
.v-card.sleep { border-left-color: #a78bfa; }
.v-card.water { border-left-color: #38bdf8; }
.v-label { font-size: 8.5px; font-weight: 700; letter-spacing: 0.08em; color: #64748b; }
.v-main { display: flex; align-items: baseline; gap: 5px; margin-top: 1px; color: #cbd5e1; font-size: 10.5px; }
.v-main strong { font-size: 15px; color: #f8fafc; font-variant-numeric: tabular-nums; }
.v-main small { color: #94a3b8; font-size: 9.5px; }
.v-sub { font-size: 9.5px; color: #94a3b8; }
.mini-bar { height: 4px; background: rgba(30, 41, 59, 0.9); border-radius: 999px; overflow: hidden; margin-top: 4px; }
.mini-bar i { display: block; height: 100%; border-radius: 999px; transition: width 0.35s ease; }

.holo-chart-card {
  background: linear-gradient(180deg, rgba(15, 23, 42, 0.78), rgba(2, 6, 23, 0.85));
  border: 1px solid rgba(56, 189, 248, 0.24);
  border-radius: 13px;
  padding: 9px 10px;
}
.chart-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 6px; margin-bottom: 5px; }
.chart-title { display: flex; flex-direction: column; gap: 2px; }
.chart-title span { font-size: 9px; font-weight: 800; letter-spacing: 0.09em; color: #7dd3fc; }
.inspect-pill { font-size: 10px; color: #e2e8f0; font-variant-numeric: tabular-nums; }
.chart-tabs { display: flex; gap: 3px; background: rgba(2, 6, 23, 0.8); padding: 2px; border-radius: 8px; border: 1px solid rgba(148, 163, 184, 0.16); }
.chart-tabs button {
  padding: 3px 8px; border: none; border-radius: 6px; background: transparent;
  color: #94a3b8; font-size: 9.5px; font-weight: 700; cursor: pointer;
}
.chart-tabs button.active { background: rgba(14, 165, 233, 0.28); color: #e0f2fe; }
.chart-canvas-wrap { width: 100%; }
.holo-svg { width: 100%; height: 98px; display: block; overflow: visible; }
.axis-txt { font-size: 8.5px; fill: #64748b; font-variant-numeric: tabular-nums; }
.chart-empty { text-align: center; padding: 18px 8px; font-size: 10.5px; color: #64748b; }

.ecg-strip {
  display: flex; align-items: center; gap: 6px; padding: 6px 9px; border-radius: 9px;
  background: rgba(251, 113, 133, 0.09); border: 1px solid rgba(251, 113, 133, 0.25);
  font-size: 10px; color: #fda4af;
}
.ecg-strip strong { color: #ffe4e6; }

.quick-log-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
.q-btn {
  padding: 7px 4px; border-radius: 9px; font-size: 10px; font-weight: 700; cursor: pointer;
  background: rgba(14, 165, 233, 0.14); border: 1px solid rgba(56, 189, 248, 0.35); color: #bae6fd;
}
.q-btn:hover { background: rgba(14, 165, 233, 0.28); }
.q-btn.sleep-btn { background: rgba(167, 139, 250, 0.14); border-color: rgba(167, 139, 250, 0.38); color: #ddd6fe; }
.q-btn.ecg-btn { background: rgba(251, 113, 133, 0.14); border-color: rgba(251, 113, 133, 0.38); color: #fecdd3; }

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
