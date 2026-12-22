<!-- src/frontend/App.vue -->
<template>
  <div class="jarvis-universe">
    <!-- 1. TELA DE LOGIN / AUTENTICAÇÃO -->
    <div v-if="!isAuthenticated" class="auth-overlay">
      <div class="auth-card">
        <div class="auth-core-ring"><div class="auth-core-inner"></div></div>
        <h1 class="auth-title">JARVIS CORE</h1>
        <p class="auth-subtitle">Acesso Restrito ao Ecossistema Neural</p>

        <form @submit.prevent="handleLogin" class="auth-form">
          <div class="auth-field">
            <label>E-mail do Administrador</label>
            <input
              v-model="loginEmail"
              type="email"
              placeholder="matheus_dullius@hotmail.com"
              required
              autocomplete="username"
            />
          </div>
          <div class="auth-field">
            <label>Senha de Acesso</label>
            <input
              v-model="loginPassword"
              type="password"
              placeholder="••••••••"
              required
              autocomplete="current-password"
            />
          </div>
          <div v-if="loginError" class="auth-error">⚠️ {{ loginError }}</div>
          <button type="submit" class="auth-submit-btn" :disabled="isLoggingIn">
            {{ isLoggingIn ? 'Autenticando...' : '🔓 Desbloquear JARVIS' }}
          </button>
        </form>
      </div>
    </div>

    <!-- 2. ECOSSISTEMA PRINCIPAL 3D -->
    <template v-else>
      <!-- TOPO MINIMALISTA COM ÍCONES CURVOS -->
            <header class="minimal-top-bar">
        <div class="brand-cluster">
          <div class="brand-row">
            <span class="core-status-led" :class="{ awake: isJarvisAwake, speaking: isJarvisSpeaking, processing: isProcessing }"></span>
            <span class="brand-title">J.A.R.V.I.S.</span>
          </div>
          <div class="metrics-pill">
            <span>{{ dynamicAgents.length }} AG</span>
            <i></i>
            <span>{{ activeSharedNodesCount }} NÓS</span>
            <i></i>
            <span>{{ Math.max(storedCognitiveMemories.length, memoryDots.length) }} MEM</span>
          </div>
        </div>

        <div class="top-actions">
          <button type="button" class="curved-icon-btn" :class="{ highlight: showAllTools }" @click="showAllTools = !showAllTools" :title="showAllTools ? 'Modo Limpo' : 'Expandir Conexões'">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2" /><polyline points="2 17 12 22 22 17" /><polyline points="2 12 12 17 22 12" /></svg>
          </button>
          <button type="button" class="curved-icon-btn" :class="{ highlight: showMemories3D }" @click="showMemories3D = !showMemories3D" :title="showMemories3D ? 'Ocultar Memórias 3D' : 'Mostrar Memórias 3D'">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
        </button>
        <button v-if="activeAgentForTools || selectedSubNode || selectedMemoryDot || cameraZoom !== 1" type="button" class="curved-icon-btn highlight" @click="resetViewAndSelection" title="Centralizar Visão 3D">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7" /><line x1="12" y1="2" x2="12" y2="5" /><line x1="12" y1="19" x2="12" y2="22" /><line x1="2" y1="12" x2="5" y2="12" /><line x1="19" y1="12" x2="22" y2="12" /></svg>
          </button>
          <button type="button" class="curved-icon-btn" @click="showPasswordModal = true" title="Segurança">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
          </button>
          <a href="/settings.html" class="curved-icon-btn" title="Configurações">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
          </a>
          <button type="button" class="curved-icon-btn danger" @click="handleLogout(stopAllEngines)" title="Sair">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>
          </button>
        </div>
      </header>
      <div v-if="showMemories3D || Math.abs(cameraZoom-1)>0.05" class="spatial-hud-strip"><div v-if="showMemories3D" class="layer-filter-bar"><button v-for="ly in memoryLayerOptions" :key="ly.id" type="button" class="layer-chip" :class="{active:activeMemoryLayer===ly.id}" @click="activeMemoryLayer=ly.id"><i v-if="ly.color" class="layer-dot" :style="{background:ly.color}"></i><span>{{ly.label}}</span></button></div><button v-if="Math.abs(cameraZoom-1)>0.05" type="button" class="zoom-hud-pill" @click="resetViewAndSelection">{{cameraZoom.toFixed(1)}}x</button></div>

      <!-- PALCO CANVAS 3D INTERATIVO -->
      <div
        class="canvas-stage" @contextmenu.prevent @mousedown="onMouseDown"
        @mousemove="onMouseMove"
        @mouseup="onMouseUp"
        @mouseleave="onMouseUp"
        @wheel.prevent="onWheel"
        @touchstart.passive="onTouchStart"
        @touchmove.prevent="onTouchMove"
        @touchend="onTouchEnd"
      >
        <canvas ref="neuralCanvas"></canvas>

        <!-- Modais e Inspetores -->
        <PasswordModal
          v-if="showPasswordModal"
          :initial-email="loginEmail"
          :feedback="credFeedback"
          @close="showPasswordModal = false"
          @save="onSaveCredentials"
        />

        <AgentToolsPopover
          v-if="activeAgentForTools"
          :agent="activeAgentForTools"
          :catalog="savedConnectionsCatalog"
          :memory-count="getAgentMemoryCount(activeAgentForTools)"
          :feedback="connSaveFeedback"
          :get-meta="getConnectionMeta"
          :get-agents-using="getAgentsUsingTool"
          :is-linked="(toolId) => isConnectionLinked(activeAgentForTools, toolId)"
          @close="activeAgentForTools = null"
          @toggle-tool="(toolId) => toggleAgentConnection(activeAgentForTools, toolId)"
          @create-tool="(form) => createAndAttachConnection(form, activeAgentForTools)"
        />

        <SubNodeInspector
          :node="selectedSubNode"
          :agents="dynamicAgents"
          :is-linked="isConnectionLinked"
          :get-agents-using="getAgentsUsingTool"
          @close="selectedSubNode = null"
          @toggle-agent="(ag, toolId) => toggleAgentConnection(ag, toolId)"
        />

        <MemoryInspector
          :memory="selectedMemoryDot"
          @close="selectedMemoryDot = null"
        />

        <MediaPreview :remote-active="remoteSensory.active" :remote-modality="remoteSensory.modality" :device-label="remoteSensory.deviceLabel" :identified-name="remoteSensory.identifiedName" :is-familiar="remoteSensory.isFamiliar"
          ref="mediaPreviewComponent"
          :is-camera-active="isCameraActive"
          :is-screen-active="isScreenActive"
          @close="handleCloseMediaPreview"
        />

        <ResponseBubble :response="lastResponse" @close="lastResponse = null" />
        <AgentTelemetryBadge
          :telemetry="lastTelemetry"
          @replay="replayLastTrace"
          @focus-agent="focusAgentFromSidebar"
        />
        <BioMonitorDrawer />
      </div>

      <!-- BARRA DE COMANDO MODULAR -->
      <MissionControlSidebar ref="missionControlRef" @focus-agent="focusAgentFromSidebar" />

      <CommandDock
        ref="commandDockRef"
        v-model="promptText"
        :is-processing="isProcessing"
        :is-jarvis-awake="isJarvisAwake"
        :is-jarvis-speaking="isJarvisSpeaking"
        :is-recording-audio="isRecordingAudio"
        :is-camera-active="isCameraActive"
        :is-screen-active="isScreenActive"
        :voice-status-text="voiceStatusText"
        @toggle-mic="onJarvisCoreClick((t) => promptText = t)"
        @toggle-cam="toggleWebcam"
        @toggle-screen="toggleScreenShare"
        @send="sendCommand()"
      />
    </template>
  </div>

  <BioMonitorDrawer />
</template>

<script setup lang="ts">
import BioMonitorDrawer from './components/BioMonitorDrawer.vue';
import { registrarFerramentaWebMcp } from "./services/webMcpBridge";
import { ref, onMounted, onUnmounted, watchEffect } from 'vue';

// Composables do Ecossistema
import { useAuth } from './composables/useAuth';
import { useEcosystem } from './composables/useEcosystem';
import { useMediaStream } from './composables/useMediaStream';
import { useMemoryOrbs } from './composables/useMemoryOrbs';
import { useVoiceAndAudio } from './composables/useVoiceAndAudio';
import { useNeuralCanvas } from './composables/useNeuralCanvas';

// Componentes da Interface
import CommandDock from './components/CommandDock.vue';
import MissionControlSidebar from './components/MissionControlSidebar.vue';
import ResponseBubble from './components/ResponseBubble.vue';
import MediaPreview from './components/MediaPreview.vue';
import AgentTelemetryBadge from './components/AgentTelemetryBadge.vue';

// Modais
import PasswordModal from './components/modals/PasswordModal.vue';
import AgentToolsPopover from './components/modals/AgentToolsPopover.vue';
import SubNodeInspector from './components/modals/SubNodeInspector.vue';
import MemoryInspector from './components/modals/MemoryInspector.vue';

const sessionId = ref<string>(localStorage.getItem('jarvis_active_session_id') || 'sess_main_admin');
const promptText = ref<string>('');
const isProcessing = ref<boolean>(false);
const lastResponse = ref<{ agent: string; text: string; executionTimeMs?: number } | null>(null);
const neuralCanvas = ref<HTMLCanvasElement | null>(null);
const showAllTools = ref<boolean>(false);
const activeMemoryLayer = ref<string>("all");
const memoryLayerOptions=[{id:"all",label:"Todas",color:""},{id:"curto_prazo",label:"Curto",color:"#38bdf8"},{id:"medio_prazo",label:"Médio",color:"#f59e0b"},{id:"longo_prazo",label:"Longo",color:"#10b981"},{id:"grafo",label:"Grafo",color:"#a855f7"},{id:"conduta",label:"Conduta",color:"#eab308"}];
const commandDockRef = ref<any>(null);
const missionControlRef = ref<any>(null);
function focusAgentFromSidebar(slugOrName: string) {
  const low = String(slugOrName || '').toLowerCase();
  const found = dynamicAgents.value.find((a: any) => String(a.slug || '').toLowerCase() === low || String(a.name || '').toLowerCase() === low);
  if (found) {
    highlightedAgentSlug.value = found.slug;
    activeAgentForTools.value = found;
  }
}

// Elementos Ativos de Inspeção
const activeAgentForTools = ref<any | null>(null);
const selectedSubNode = ref<any | null>(null);
const selectedMemoryDot = ref<any | null>(null);

// 1. Ponte de Vídeo para MediaPreview
const mediaPreviewComponent = ref<any>(null);
watchEffect(() => {
  if (mediaPreviewComponent.value?.videoRef) {
    videoElement.value = mediaPreviewComponent.value.videoRef;
  }
});

// 2. Ponte de Credenciais do PasswordModal
async function onSaveCredentials(payload: { email: string; password: string }) {
  newEmailInput.value = payload.email;
  newPasswordInput.value = payload.password;
  await updateAdminCredentials();
}

// 3. Inicialização dos Composables
const {
  isAuthenticated, loginEmail, loginPassword, loginError, isLoggingIn,
  showPasswordModal, newEmailInput, newPasswordInput, credFeedback,
  handleLogin, updateAdminCredentials, handleLogout
} = useAuth(async () => { await bootAuthenticatedUniverse(); });

const {
  dynamicAgents, savedConnectionsCatalog, memoryDots, connSaveFeedback,
  activeSharedNodesCount, getConnectionMeta, getAgentsUsingTool,
  isConnectionLinked, getAgentMemoryCount, loadEcosystemData,
  toggleAgentConnection, createAndAttachConnection
} = useEcosystem(sessionId.value);

const {
  videoElement, isCameraActive, isScreenActive,
  requiresCameraActivation, captureCurrentVideoFrame,
  ensureCameraAndCaptureFrame, toggleWebcam, toggleScreenShare, stopAllMedia
} = useMediaStream();

// Desestruturação de highlightedToolSlugs de useMemoryOrbs
const {
  lastTelemetry, highlightedAgentSlug, highlightedStatusColor,
  highlightedToolSlugs,
  fetchSessionMemoryOrbs, registerAgentExecution, drawMemoryOrbsOnCanvas, showMemories3D, storedCognitiveMemories,
  replayLastTrace,
  connectPipelineSocket
} = useMemoryOrbs();

const {
  isJarvisAwake, isJarvisSpeaking, isRecordingAudio, voiceStatusText,
  onJarvisCoreClick, stopMicrophoneSession, speakJarvisResponse, stopAllAudio,
  setupAudioUnlockListener
} = useVoiceAndAudio((spokenText, audioBase64) => {
  sendCommand(spokenText, audioBase64);
});

// Repasse de highlightedToolSlugs para useNeuralCanvas
const {
  cameraZoom, resetView, startNeuralCanvasLoop, stopAnimationLoop,
  onMouseDown, onMouseMove, onMouseUp, onWheel, onTouchStart, onTouchMove, onTouchEnd
} = useNeuralCanvas({
  neuralCanvas,
  dynamicAgents,
  memoryDots,
  getConnectionMeta,
  getAgentsUsingTool,
  drawMemoryOrbsOnCanvas,
  highlightedAgentSlug,
  highlightedStatusColor,
  highlightedToolSlugs,
  showAllTools,
  activeMemoryLayer,
  isJarvisAwake,
  isJarvisSpeaking,
  isProcessing,
  onSelectAgent: (ag) => { selectedSubNode.value = null; selectedMemoryDot.value = null; activeAgentForTools.value = ag; },
  onSelectSubNode: (sub) => { activeAgentForTools.value = null; selectedMemoryDot.value = null; selectedSubNode.value = sub; },
  onSelectMemory: (mem) => { activeAgentForTools.value = null; selectedSubNode.value = null; selectedMemoryDot.value = mem; },
  onCoreTap: () => onJarvisCoreClick((t) => promptText.value = t)
});

function resetViewAndSelection(){activeAgentForTools.value=null;selectedSubNode.value=null;selectedMemoryDot.value=null;activeMemoryLayer.value="all";resetView();}

// 4. Envio de Comandos Unificado (Texto e Voz Desacoplados para Nunca Travar a UI)
let isVoiceRequestInFlight = false;
let activeRequestController: AbortController | null = null;

// 4. Envio de Comandos Unificado (Com trava de concorrência para Voz e Texto)

function detectWebClientIdentity() {
  const pairedId = localStorage.getItem('jarvis_paired_device_id') || '';
  const pairedTok = localStorage.getItem('jarvis_paired_device_token') || '';
  const pairedName = localStorage.getItem('jarvis_paired_device_name') || '';
  const ua = navigator.userAgent || '';
  const isWin = /Windows/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isIos = /iPhone|iPad/i.test(ua);
  const isMac = /Macintosh|Mac OS/i.test(ua) && !isIos;
  const deviceType = /iPad|Tablet/i.test(ua) ? 'tablet' : (isAndroid || isIos ? 'phone' : 'pc');
  const platform = isWin ? 'windows' : (isAndroid ? 'android' : (isIos || isMac ? 'apple' : 'web'));
  const deviceName = pairedName || (isWin ? 'Navegador Web (PC Windows)' : isAndroid ? 'Navegador Web (Android)' : isIos ? 'Navegador Web (iPhone/iPad)' : isMac ? 'Navegador Web (Mac)' : 'Navegador Web');
  const jwt = localStorage.getItem('jarvis_auth_jwt_token') || localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jarvis_auth_token') || localStorage.getItem('token') || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-client-device-name': deviceName,
    'x-client-device-type': deviceType,
    'x-client-platform': platform
  };
  if (jwt) headers['Authorization'] = `Bearer ${jwt}`;
  if (pairedId) headers['x-device-id'] = pairedId;
  if (pairedTok) headers['x-device-token'] = pairedTok;
  return { deviceId: pairedId || `web_${deviceType}`, deviceToken: pairedTok, deviceName, deviceType, platform, headers };
}

async function sendCommand(overrideText?: string, audioSnippetBase64?: string) {
  const textToSend = (typeof overrideText === 'string' ? overrideText : promptText.value).trim();
  if (!textToSend) return;
  try { const jd = (window as any)?.Capacitor?.Plugins?.JarvisDevice; if (jd?.executeScreenCommand) { const r = await jd.executeScreenCommand({ command: textToSend }); if (r?.handled && r?.reply) { lastResponse.value = { agent: 'JARVIS', text: r.reply, executionTimeMs: 40 }; speakJarvisResponse(r.reply); return; } } } catch {}

  const isBackgroundVoiceCheck =
    textToSend === '__WAKE_WORD_CHECK__' || textToSend === '__VAD_AUDIO_ONLY__';

  if (isBackgroundVoiceCheck) {
    // Impede empilhamento de requisições de áudio enquanto o backend ou o TTS ainda está ativo
    if (isVoiceRequestInFlight || isProcessing.value || isJarvisSpeaking.value) return;
    isVoiceRequestInFlight = true;
  } else {
    if (isProcessing.value) {
      if (!overrideText && activeRequestController) {
        try { activeRequestController.abort(); } catch {}
        activeRequestController = null;
        isProcessing.value = false;
        voiceStatusText.value = 'Requisição cancelada. Pronto.';
      }
      return;
    }
    isProcessing.value = true;
    if (!overrideText) promptText.value = '';
    if (commandDockRef.value?.resetHeight) commandDockRef.value.resetHeight();
  }

  let currentWebcamFrame = isCameraActive.value ? captureCurrentVideoFrame() : null;
  if (!isBackgroundVoiceCheck && requiresCameraActivation(textToSend)) {
    voiceStatusText.value = '📷 Ativando visão da câmera...';
    const autoFrame = await ensureCameraAndCaptureFrame();
    if (autoFrame) currentWebcamFrame = autoFrame;
  }
  const screenFrame = isScreenActive.value ? captureCurrentVideoFrame() : null;

  const reqCtrl = new AbortController();
  if (!isBackgroundVoiceCheck) activeRequestController = reqCtrl;
  const reqTimeout = setTimeout(() => reqCtrl.abort(), 95000);
  try {
    const webClient = detectWebClientIdentity();
    const res = await fetch('/api/v1/webhook/ingress', {
      method: 'POST',
      signal: reqCtrl.signal,
      headers: webClient.headers,
      body: JSON.stringify({
        identityToken: 'Matheus-Admin',
        sessionId: sessionId.value,
        deviceId: webClient.deviceId,
        deviceToken: webClient.deviceToken || undefined,
        deviceName: webClient.deviceName,
        deviceType: webClient.deviceType,
        platform: webClient.platform,
        sensorData: {
          deviceId: webClient.deviceId,
          deviceName: webClient.deviceName,
          deviceType: webClient.deviceType,
          type: 'voice_or_text',
          prompt: textToSend,
          textPrompt: textToSend,
          webcamFrame: currentWebcamFrame || undefined,
          faceFrameBase64: currentWebcamFrame || undefined,
          screenFrame: screenFrame || undefined,
          audioBase64: audioSnippetBase64 || undefined
        }
      })
    });

    const json = await res.json().catch(() => ({}));
    const payload = json.data || json;

    // Se foi apenas conversa alheia ou ruído sem a palavra "Jarvis", ignora em silêncio
    if (payload?.silentIgnore || json?.silentIgnore || payload?.ignored) {
      if (!isJarvisAwake.value) {
        voiceStatusText.value = '🟢 Vigília Ativa: Diga "Jarvis"...';
      }
      return;
    }

    registerAgentExecution(json);
      if ((json?.memoryTrace || json?.data?.memoryTrace || []).some((m: any) => m?.action === 'write')) { setTimeout(() => fetchSessionMemoryOrbs(sessionId.value), 1200); }
    missionControlRef.value?.refresh?.();

    const replyText =
      payload?.response ||
      payload?.data?.response ||
      json?.response ||
      (json?.error ? `⚠️ Falha: ${json.error}` : null) ||
      (json?.message ? `⚠️ Detalhe: ${json.message}` : null) ||
      'O sistema não retornou uma resposta textual. Verifique os logs do modelo.';

    lastResponse.value = {
      agent: payload?.agent || json?.agent || 'JARVIS',
      text: replyText,
      executionTimeMs: payload?.executionTimeMs || json?.executionTimeMs || 0
    };

    const shouldKeepAwake = Boolean(
      payload?.keepAwake || json?.keepAwake || isBackgroundVoiceCheck
    );

    speakJarvisResponse(replyText, shouldKeepAwake);
    await loadEcosystemData(); sessionId.value=localStorage.getItem("jarvis_active_session_id")||sessionId.value;
  sessionId.value = localStorage.getItem('jarvis_active_session_id') || sessionId.value;
  } catch (err: any) {
    if (!isBackgroundVoiceCheck) {
      console.error('Falha no envio do comando:', err);
      const isAbort = err?.name === 'AbortError';
      const msg = isAbort
        ? 'Requisição cancelada ou tempo limite (95s) atingido. Pode enviar novamente.'
        : 'Erro de comunicação com o núcleo do JARVIS.';
      lastResponse.value = { agent: 'JARVIS', text: msg, executionTimeMs: 0 };
      if (!isAbort) speakJarvisResponse(msg, false);
    } else {
      voiceStatusText.value = '🟢 Vigília Ativa: Diga "Jarvis"...';
    }
  } finally {
    clearTimeout(reqTimeout);
    if (!isBackgroundVoiceCheck && activeRequestController === reqCtrl) activeRequestController = null;
    if (isBackgroundVoiceCheck) {
      isVoiceRequestInFlight = false;
    } else {
      isProcessing.value = false;
    }
  }
}

let refreshIntervalId: any = null;

function stopAllEngines() {
  stopAnimationLoop();
  stopAllMedia();
  stopAllAudio();
  if (refreshIntervalId) clearInterval(refreshIntervalId);
}

async function bootAuthenticatedUniverse() {
  await loadEcosystemData(); sessionId.value=localStorage.getItem("jarvis_active_session_id")||sessionId.value;
  sessionId.value = localStorage.getItem('jarvis_active_session_id') || sessionId.value;
  await fetchSessionMemoryOrbs(sessionId.value);
  startNeuralCanvasLoop();
  connectPipelineSocket((partialTxt, partialAgent) => {
    if (isProcessing.value) lastResponse.value = { agent: partialAgent, text: partialTxt, executionTimeMs: 0 };
  });

  if (refreshIntervalId) clearInterval(refreshIntervalId);
  refreshIntervalId = setInterval(() => {
    if (isAuthenticated.value) loadEcosystemData();
  }, 15000);
}

onMounted(async () => {
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
  if (isAuthenticated.value) await bootAuthenticatedUniverse();
  setupAudioUnlockListener();
});

onUnmounted(() => { stopAllEngines(); });

registrarFerramentaWebMcp({
  name: "abrir_painel_configuracoes",
  description: "Abre o painel de configurações do JARVIS (settings.html) no dispositivo ativo.",
  inputSchema: { type: "object", properties: {} },
  execute: () => {
    window.location.href = "/settings.html";
    return { success: true, mensagem: "Navegando para o painel de configurações." };
  }
});


registrarFerramentaWebMcp({
  name: "trocar_aba_configuracoes",
  description: 'Muda a aba visível no painel APENAS quando o usuário ordenar explicitamente abrir ou navegar para uma aba. NUNCA acione em perguntas informativas.',
  inputSchema: {
    type: "object",
    properties: {
      aba: { type: "string", enum: ["brain", "security", "voices", "agents", "connectors", "memory", "prefs", "manual"] }
    },
    required: ["aba"]
  },
  execute: ({ aba }) => {
    try { localStorage.setItem("jarvis_active_tab", aba); } catch {}
    setTimeout(() => { window.location.href = `/settings.html?aba=${encodeURIComponent(aba)}`; }, 150);
    return { success: true, mensagem: `Abrindo painel na aba ${aba}.` };
  }
});

if (typeof window !== 'undefined' && !(window as any)['__jarvisSensoryHook']) {
  (window as any)['__jarvisSensoryHook'] = true;
  const _f = window.fetch.bind(window);
  window.fetch = async (u: any, o?: any) => {
    const url = typeof u === 'string' ? u : (u && u.url) || '';
    if (url.includes('/api/v1/webhook/ingress') && o && typeof o.body === 'string') {
      try {
        const b = JSON.parse(o.body);
        const t = String(b.prompt || b.message || b.text || b.command || (b.sensorData && b.sensorData.textPrompt) || '');
        const md = navigator.mediaDevices;
        if (!b.webcamFrame && md && md.getUserMedia && /ative\s+a\s+c[aâ]mera|liga\s+a\s+c[aâ]mera|est[aá]\s+me\s+vendo|t[aá]\s+me\s+vendo|consegue\s+me\s+ver/i.test(t)) {
          const st = await md.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } });
          const v = document.createElement('video'); v.srcObject = st; v.muted = true; await v.play();
          await new Promise(r => setTimeout(r, 350));
          const c = document.createElement('canvas'); c.width = v.videoWidth || 640; c.height = v.videoHeight || 480;
          c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height); st.getTracks().forEach(x => x.stop());
          b.webcamFrame = c.toDataURL('image/jpeg', 0.78);
        }
        if (!b.screenFrame && md && (md as any).getDisplayMedia && /veja\s+minha\s+tela|olhe\s+minha\s+tela|visualiz[ae]\s+minha\s+tela|o\s+que\s+est[aá]\s+na\s+tela/i.test(t)) {
          const st = await (md as any).getDisplayMedia({ video: true });
          const v = document.createElement('video'); v.srcObject = st; await v.play();
          await new Promise(r => setTimeout(r, 300));
          const c = document.createElement('canvas'); c.width = v.videoWidth || 1280; c.height = v.videoHeight || 720;
          c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height); st.getTracks().forEach(x => x.stop());
          b.screenFrame = c.toDataURL('image/jpeg', 0.75);
        }
        o = Object.assign({}, o, { body: JSON.stringify(b) });
      } catch (e) {}
    }
    return _f(u, o);
  };
}


const remoteSensory = ref({ active: false, modality: 'camera', deviceLabel: 'Galaxy S25', identifiedName: '', isFamiliar: false });
setInterval(async () => {
  if (typeof document !== 'undefined' && document.hidden) return;
  try {
    const r = await fetch('/api/v1/sensory/status');
    const j = await r.json();
    if (j && j.success) remoteSensory.value = j;
  } catch {}
}, 3000);


async function handleCloseMediaPreview() {
  stopAllMedia();
  if (typeof remoteSensory !== 'undefined' && remoteSensory.value) {
    remoteSensory.value.active = false;
  }
  try { await fetch('/api/v1/sensory/stop', { method: 'POST' }); } catch {}
}


const showDevicePairBox = ref(false);
const devicePairCodeInput = ref('');
const devicePairError = ref('');
const isPairingDevice = ref(false);

async function pairWithDeviceCode() {
  devicePairError.value = '';
  const code = devicePairCodeInput.value.trim().toUpperCase();
  if (!code) { devicePairError.value = 'Informe o código gerado na aba Dispositivos.'; return; }
  isPairingDevice.value = true;
  try {
    const r = await fetch('/api/v1/devices/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingCode: code,
        platform: 'web',
        deviceType: 'pc',
        modelInfo: navigator.platform || 'Navegador Web'
      })
    });
    const j = await r.json();
    if (j.success && j.deviceToken) {
      localStorage.setItem('jarvis_paired_device_id', j.deviceId);
      localStorage.setItem('jarvis_paired_device_token', j.deviceToken);
      localStorage.setItem('jarvis_paired_device_name', j.customName || 'Dispositivo Web');
      localStorage.setItem('jarvis_authenticated_session', 'true');
      isAuthenticated.value = true;
      await bootAuthenticatedUniverse();
    } else {
      devicePairError.value = j.error || 'Código inválido ou bloqueado.';
    }
  } catch (e: any) {
    devicePairError.value = e.message || 'Erro de conexão.';
  } finally {
    isPairingDevice.value = false;
  }
}

</script>

<style scoped>
.jarvis-universe { position: fixed; inset: 0; width: 100vw; height: 100dvh; background: #020408; color: #f8fafc; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; overflow: hidden; user-select: none; -webkit-font-smoothing: antialiased; }
.minimal-top-bar { position: fixed; top: 0; left: 0; right: 0; z-index: 45; padding: max(env(safe-area-inset-top, 16px), 28px) 16px 10px; display: flex; justify-content: space-between; align-items: center; pointer-events: none; }
.brand-cluster { pointer-events: auto; display: flex; flex-direction: column; gap: 5px; }
.brand-row { display: flex; align-items: center; gap: 8px; }
.core-status-led { width: 7px; height: 7px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 10px rgba(56, 189, 248, 0.85); transition: all 0.25s ease; }
.core-status-led.awake { background: #7dd3fc; box-shadow: 0 0 12px #7dd3fc; }
.core-status-led.speaking { background: #2dd4bf; box-shadow: 0 0 12px #2dd4bf; }
.core-status-led.processing { background: #f59e0b; box-shadow: 0 0 12px #f59e0b; }
.brand-title { font-size: 11px; font-weight: 700; letter-spacing: 0.28em; color: #e2e8f0; text-shadow: 0 0 14px rgba(56, 189, 248, 0.25); }
.metrics-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 9.5px; font-variant-numeric: tabular-nums; letter-spacing: 0.06em; color: #94a3b8; background: rgba(7, 12, 24, 0.68); border: 1px solid rgba(148, 163, 184, 0.15); padding: 3px 9px; border-radius: 999px; backdrop-filter: blur(14px); }
.metrics-pill i { display: inline-block; width: 2.5px; height: 2.5px; border-radius: 50%; background: rgba(148, 163, 184, 0.45); }
.top-actions { pointer-events: auto; display: flex; align-items: center; gap: 7px; }
.curved-icon-btn { width: 34px; height: 34px; border-radius: 12px; background: rgba(7, 12, 24, 0.72); border: 1px solid rgba(148, 163, 184, 0.16); border-top-color: rgba(226, 232, 240, 0.22); color: #94a3b8; display: flex; align-items: center; justify-content: center; text-decoration: none; cursor: pointer; backdrop-filter: blur(16px); transition: all 0.2s ease; }
.curved-icon-btn:hover { border-color: rgba(56, 189, 248, 0.48); color: #f8fafc; background: rgba(15, 23, 42, 0.9); transform: translateY(-1px); }
.curved-icon-btn.highlight { color: #e0f2fe; border-color: rgba(56, 189, 248, 0.6); background: rgba(14, 165, 233, 0.18); box-shadow: 0 0 14px rgba(56, 189, 248, 0.25); }
.curved-icon-btn.danger:hover { border-color: rgba(248, 113, 113, 0.55); color: #fecaca; }
.auth-overlay { position: fixed; inset: 0; z-index: 200; display: flex; align-items: center; justify-content: center; padding: 16px; background: radial-gradient(circle at 50% 38%, #0a192e 0%, #020408 100%); }
.auth-card { width: 100%; max-width: 344px; background: rgba(7, 12, 24, 0.88); border: 1px solid rgba(148, 163, 184, 0.18); border-top-color: rgba(226, 232, 240, 0.24); border-radius: 22px; padding: 26px 22px; box-shadow: 0 28px 64px rgba(0, 0, 0, 0.85); text-align: center; backdrop-filter: blur(20px); }
.auth-core-ring { width: 52px; height: 52px; margin: 0 auto 12px; border-radius: 50%; border: 1px solid rgba(56, 189, 248, 0.45); display: flex; align-items: center; justify-content: center; box-shadow: 0 0 24px rgba(56, 189, 248, 0.2); }
.auth-core-inner { width: 22px; height: 22px; border-radius: 50%; background: radial-gradient(circle, #e0f2fe 0%, #38bdf8 45%, #0284c7 100%); box-shadow: 0 0 16px rgba(56, 189, 248, 0.8); }
.auth-title { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: 0.26em; color: #f1f5f9; }
.auth-subtitle { margin: 6px 0 18px; font-size: 11px; color: #64748b; }
.auth-form { display: flex; flex-direction: column; gap: 11px; text-align: left; }
.auth-field label { display: block; font-size: 10.5px; color: #94a3b8; margin-bottom: 4px; letter-spacing: 0.03em; }
.auth-field input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 12px; border: 1px solid rgba(148, 163, 184, 0.2); background: rgba(2, 6, 15, 0.85); color: #f8fafc; font-size: 13px; outline: none; }
.auth-field input:focus { border-color: rgba(56, 189, 248, 0.65); }
.auth-error { font-size: 11px; color: #fca5a5; background: rgba(127, 29, 29, 0.32); padding: 7px 10px; border-radius: 10px; }
.auth-submit-btn { margin-top: 4px; padding: 11px; border-radius: 12px; border: none; background: linear-gradient(135deg, #38bdf8, #0284c7); color: #031525; font-weight: 700; font-size: 12.5px; letter-spacing: 0.04em; cursor: pointer; }
.spatial-hud-strip{position:fixed;top:calc(max(env(safe-area-inset-top,16px),28px) + 46px);left:12px;right:12px;z-index:42;display:flex;justify-content:center;align-items:center;gap:6px;flex-wrap:wrap;pointer-events:none}
.layer-filter-bar{pointer-events:auto;display:inline-flex;align-items:center;gap:3px;padding:3px;border-radius:999px;background:rgba(7,12,24,.74);border:1px solid rgba(148,163,184,.18);backdrop-filter:blur(16px);max-width:100%;overflow-x:auto}
.layer-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;border:1px solid transparent;background:transparent;color:#94a3b8;font-size:10px;font-weight:500;cursor:pointer;white-space:nowrap}
.layer-chip.active{color:#f8fafc;background:rgba(14,165,233,.22);border-color:rgba(56,189,248,.5)}
.layer-dot{width:6px;height:6px;border-radius:50%}
.zoom-hud-pill{pointer-events:auto;padding:4px 10px;border-radius:999px;background:rgba(7,12,24,.8);border:1px solid rgba(56,189,248,.42);color:#bae6fd;font-size:10px;font-weight:600;cursor:pointer;backdrop-filter:blur(16px)}
.canvas-stage { position: relative; width: 100%; height: 100%; touch-action: none; }
canvas { display: block; width: 100%; height: 100%; }
</style>
