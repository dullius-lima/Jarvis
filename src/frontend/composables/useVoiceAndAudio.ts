import { ref, onMounted, onUnmounted } from 'vue';

export interface JarvisAudioPrefs {
  listen_screen_off: boolean;
  listen_only_unlocked: boolean;
  listen_only_app_open: boolean;
  push_to_talk_only: boolean;
  silent_text_only: boolean;
  chime_enabled: boolean;
  edge_glow_enabled: boolean;
  wake_screen_on_call: boolean;
  privacy_lock_camera: boolean;
  continuous_chat_seconds: number;
  mic_sensitivity: 'high' | 'balanced' | 'noisy' | number;
}

const DEFAULT_PREFS: JarvisAudioPrefs = {
  listen_screen_off: true,
  listen_only_unlocked: false,
  listen_only_app_open: false,
  push_to_talk_only: false,
  silent_text_only: false,
  chime_enabled: true,
  edge_glow_enabled: true,
  wake_screen_on_call: true,
  privacy_lock_camera: false,
  continuous_chat_seconds: 15,
  mic_sensitivity: 'balanced'
};

export function useVoiceAndAudio(
  onCommandDetected: (text: string, audioSample?: string) => Promise<void> | void
) {
  const isListening = ref(false);
  const isJarvisAwake = ref(false);
  const isJarvisSpeaking = ref(false);
  const isRecordingAudio = ref(false);
  const isVoiceMuted = ref(false);
  const isVoiceSupported = ref(true);
  const voiceStatusText = ref('🟢 Vigília ativa: Diga "Jarvis"...');
  const activeVoiceProfileName = ref<string>('Matheus');
  const currentPitchHz = ref<number>(0);
  const latestAudioBase64 = ref<string | null>(null);

  let recognition: any = null;
  let awakeTimer: any = null;
  let restartTimer: any = null;
  let lastChimeAt = 0;
  let audioUnlocked = false;
  let currentTtsAudio: HTMLAudioElement | null = null;
  let shouldBeListening = true;
  let userPrefs: JarvisAudioPrefs = { ...DEFAULT_PREFS };
  let activeTranscriptCallback: ((text: string) => void) | null = null;

  // === PC_BIOMETRIC_DSP_ENGINE: Amplificador Web Audio + Ring Buffer 16kHz + Trava entre Abas ===
  const isDesktopBrowser =
    typeof window !== 'undefined' &&
    !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '') &&
    window.location.protocol !== 'capacitor:' &&
    !(window as any).Capacitor?.isNativePlatform?.();

  let pcAudioCtx: AudioContext | null = null;
  let pcMicStream: MediaStream | null = null;
  let pcGainNode: GainNode | null = null;
  let pcProcessor: ScriptProcessorNode | null = null;
  const PC_TARGET_SR = 16000;
  const PC_RING_LEN = PC_TARGET_SR * 5; // 5s em 16kHz (~160KB RAM)
  const pcRingBuf = new Float32Array(PC_RING_LEN);
  let pcRingPos = 0;
  let pcRingFilled = 0;
  let pcAmpStarting = false;
  let externalRecLockUntil = 0;
  let audioBusChannel: BroadcastChannel | null = null;

  function isExternalRecordingLocked(): boolean {
    const now = Date.now();
    if (now < externalRecLockUntil) return true;
    try {
      const lsUntil = Number(localStorage.getItem('jarvis_recording_lock_until') || '0');
      if (now < lsUntil) {
        externalRecLockUntil = lsUntil;
        return true;
      }
    } catch {}
    return false;
  }

  function computePcTargetGain(): number {
    const raw = userPrefs.mic_sensitivity;
    let sens = 1.4;
    if (typeof raw === 'number' && !Number.isNaN(raw)) {
      sens = Math.max(0.6, Math.min(2.5, raw));
    } else if (String(raw).toLowerCase() === 'high') {
      sens = 2.1;
    } else if (String(raw).toLowerCase() === 'noisy') {
      sens = 0.95;
    }
    return Math.max(1.15, Math.min(2.6, 0.95 + sens * 0.65));
  }

  function updatePcAmpGain() {
    if (pcGainNode && pcAudioCtx) {
      try {
        pcGainNode.gain.setTargetAtTime(computePcTargetGain(), pcAudioCtx.currentTime, 0.05);
      } catch {}
    }
  }

  function clearPcRingBuffer() {
    pcRingBuf.fill(0);
    pcRingPos = 0;
    pcRingFilled = 0;
  }

  async function initPcAudioAmplifier() {
    if (!isDesktopBrowser || pcAudioCtx || pcAmpStarting || isExternalRecordingLocked()) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    pcAmpStarting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx: AudioContext = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);

      // Cadeia Amplificadora DSP (Voz Limpa 120Hz–3.8kHz + Compressor + Ganho)
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 120;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3800;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -28;
      comp.knee.value = 24;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.18;

      const gain = ctx.createGain();
      gain.gain.value = computePcTargetGain();

      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const silentOut = ctx.createGain();
      silentOut.gain.value = 0;

      const ratio = ctx.sampleRate / PC_TARGET_SR;
      proc.onaudioprocess = (ev) => {
        if (isJarvisSpeaking.value || isExternalRecordingLocked() || document.hidden) return;
        const input = ev.inputBuffer.getChannelData(0);
        const outLen = Math.floor(input.length / ratio);
        for (let i = 0; i < outLen; i++) {
          const idx = i * ratio;
          const i0 = Math.floor(idx);
          const i1 = Math.min(input.length - 1, i0 + 1);
          const frac = idx - i0;
          const sample = input[i0] + (input[i1] - input[i0]) * frac;
          pcRingBuf[pcRingPos] = sample;
          pcRingPos = (pcRingPos + 1) % PC_RING_LEN;
          if (pcRingFilled < PC_RING_LEN) pcRingFilled++;
        }
      };

      src.connect(hp);
      hp.connect(lp);
      lp.connect(comp);
      comp.connect(gain);
      gain.connect(proc);
      proc.connect(silentOut);
      silentOut.connect(ctx.destination);

      pcMicStream = stream;
      pcAudioCtx = ctx;
      pcGainNode = gain;
      pcProcessor = proc;
    } catch {
      // Sem permissão de getUserMedia: mantém SpeechRecognition normalmente
    } finally {
      pcAmpStarting = false;
    }
  }

  function stopPcAudioAmplifier() {
    try { if (pcProcessor) { pcProcessor.onaudioprocess = null; pcProcessor.disconnect(); } } catch {}
    try { if (pcMicStream) pcMicStream.getTracks().forEach((t) => t.stop()); } catch {}
    try { if (pcAudioCtx && pcAudioCtx.state !== 'closed') pcAudioCtx.close().catch(() => {}); } catch {}
    pcProcessor = null;
    pcGainNode = null;
    pcMicStream = null;
    pcAudioCtx = null;
    clearPcRingBuffer();
  }

  function capturePcAmplifiedWavBase64(seconds = 3.6): string | null {
    if (!isDesktopBrowser || pcRingFilled < PC_TARGET_SR * 0.7) return null;
    const count = Math.min(pcRingFilled, Math.floor(PC_TARGET_SR * seconds));
    const samples = new Float32Array(count);
    const start = (pcRingPos - count + PC_RING_LEN) % PC_RING_LEN;
    let sumSq = 0;
    let active = 0;
    for (let i = 0; i < count; i++) {
      const v = pcRingBuf[(start + i) % PC_RING_LEN];
      samples[i] = v;
      if (Math.abs(v) > 0.008) { sumSq += v * v; active++; }
    }
    const rms = active > 40 ? Math.sqrt(sumSq / active) : 0;
    if (rms < 0.004) return null;

    // Amplificação adaptativa RMS + limitador suave tanh (sem distorcer / sem Pico:1)
    const boost = Math.max(1.0, Math.min(4.0, 0.17 / rms));
    const pcmLen = count * 2;
    const wavBuf = new ArrayBuffer(44 + pcmLen);
    const view = new DataView(wavBuf);
    const writeStr = (off: number, str: string) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + pcmLen, true);
    writeStr(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, PC_TARGET_SR, true);
    view.setUint32(28, PC_TARGET_SR * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, pcmLen, true);
    for (let i = 0; i < count; i++) {
      const soft = Math.tanh((samples[i] * boost) / 0.94) * 0.94;
      const s16 = Math.max(-32768, Math.min(32767, Math.round(soft * 32767)));
      view.setInt16(44 + i * 2, s16, true);
    }
    const bytes = new Uint8Array(wavBuf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return `data:audio/wav;base64,${btoa(bin)}`;
  }

  function initCrossTabAudioGuard() {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    try {
      audioBusChannel = new BroadcastChannel('jarvis_audio_bus');
      audioBusChannel.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.type === 'recording_start') {
          externalRecLockUntil = Number(msg.until || (Date.now() + 20000));
          stopAllAudio();
          stopRecognitionInstance();
          clearPcRingBuffer();
          voiceStatusText.value = '⏸️ Pausado: gravação de áudio ativa em outra aba';
        } else if (msg.type === 'recording_stop') {
          externalRecLockUntil = 0;
          if (!userPrefs.push_to_talk_only && !document.hidden) {
            setTimeout(() => startContinuousVigilance(false), 600);
          }
        }
      };
    } catch {}
  }


  function buildClientAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { ...extra };
    try {
      const jwt = localStorage.getItem('jarvis_auth_jwt_token') || localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jarvis_auth_token') || localStorage.getItem('token') || '';
      if (jwt) h['Authorization'] = `Bearer ${jwt}`;
      const devId = localStorage.getItem('jarvis_paired_device_id') || '';
      const devTok = localStorage.getItem('jarvis_paired_device_token') || '';
      if (devId) h['x-device-id'] = devId;
      if (devTok) h['x-device-token'] = devTok;
    } catch {}
    return h;
  }

  function loadCachedPrefs() {
    try {
      const raw = localStorage.getItem('jarvis_user_prefs');
      if (raw) {
        userPrefs = { ...DEFAULT_PREFS, ...JSON.parse(raw) };
      }
    } catch {}
    applyPrefsState();
  }

  function applyPrefsState() {
    updatePcAmpGain();
    isVoiceMuted.value = Boolean(userPrefs.silent_text_only);
    if (userPrefs.push_to_talk_only) {
      shouldBeListening = false;
      if (!isJarvisAwake.value) {
        stopRecognitionInstance();
        voiceStatusText.value = '🎙️ Modo Push-to-Talk: toque no Globo para falar';
      }
    } else {
      shouldBeListening = true;
      if (!isListening.value && !isJarvisSpeaking.value && !document.hidden) {
        voiceStatusText.value = isJarvisAwake.value
          ? '🎙️ Conversa ativa... pode falar'
          : '🟢 Vigília ativa: Diga "Jarvis"...';
      }
    }
  }

  async function syncFrontendAudioPrefs() {
    loadCachedPrefs();
    try {
      const res = await fetch('/api/v1/preferences', { headers: buildClientAuthHeaders() });
      const data = await res.json();
      if (data?.success && data?.data) {
        userPrefs = { ...DEFAULT_PREFS, ...data.data };
        localStorage.setItem('jarvis_user_prefs', JSON.stringify(userPrefs));
        applyPrefsState();
      }
    } catch {}
  }

  function handlePrefsEvent(e: Event) {
    const custom = e as CustomEvent<Partial<JarvisAudioPrefs>>;
    if (custom?.detail) {
      userPrefs = { ...userPrefs, ...custom.detail };
      localStorage.setItem('jarvis_user_prefs', JSON.stringify(userPrefs));
      applyPrefsState();
      if (!userPrefs.push_to_talk_only && !isListening.value && !isJarvisSpeaking.value) {
        startContinuousVigilance();
      }
    } else {
      loadCachedPrefs();
    }
  }

  function ensureAudioUnlocked() {
    if (audioUnlocked) return;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const finish = () => {
          if (ctx.state === 'running') audioUnlocked = true;
          if (ctx.state !== 'closed') ctx.close().catch(() => {});
        };
        if (ctx.state === 'suspended') {
          ctx.resume().then(finish).catch(() => {
            if (ctx.state !== 'closed') ctx.close().catch(() => {});
          });
        } else {
          finish();
        }
      } else {
        audioUnlocked = true;
      }
      if ('speechSynthesis' in window) window.speechSynthesis.resume();
      initPcAudioAmplifier();
    } catch {}
  }

  function setupAudioUnlockListener() {
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', ensureAudioUnlocked, { once: true });
      window.addEventListener('touchstart', ensureAudioUnlocked, { once: true });
      window.addEventListener('keydown', ensureAudioUnlocked, { once: true });
    }
  }

  function playActivationSignal(type: 'wake' | 'confirm' | 'send' = 'wake') {
    if (!userPrefs.chime_enabled || userPrefs.silent_text_only) return;
    const now = Date.now();
    if (type === 'wake' && now - lastChimeAt < 900) return;
    lastChimeAt = now;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(type === 'wake' ? 660 : 880, ctx.currentTime);
      osc.frequency.setValueAtTime(type === 'wake' ? 990 : 1174, ctx.currentTime + 0.06);
      gain.gain.setValueAtTime(0.16, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.16);
      setTimeout(() => ctx.close().catch(() => {}), 220);
    } catch {}
  }

  function closeAwakeWindow() {
    if (awakeTimer) {
      clearTimeout(awakeTimer);
      awakeTimer = null;
    }
    isJarvisAwake.value = false;
    isRecordingAudio.value = false;
    voiceStatusText.value = userPrefs.push_to_talk_only
      ? '🎙️ Modo Push-to-Talk: toque no Globo para falar'
      : '🟢 Vigília ativa: Diga "Jarvis"...';
    if (userPrefs.push_to_talk_only) {
      stopRecognitionInstance();
    }
  }

  function keepAwakeWindow(seconds?: number) {
    const windowSec =
      typeof seconds === 'number' && seconds > 0
        ? seconds
        : Math.max(10, Number(userPrefs.continuous_chat_seconds ?? 15));

    isJarvisAwake.value = true;
    isRecordingAudio.value = true;
    voiceStatusText.value = `🎙️ Ouvindo (${windowSec}s)... pode falar`;

    if (awakeTimer) clearTimeout(awakeTimer);
    awakeTimer = setTimeout(() => {
      closeAwakeWindow();
    }, windowSec * 1000);
  }

  function stopAllAudio() {
    if (currentTtsAudio) {
      try {
        currentTtsAudio.pause();
        currentTtsAudio = null;
      } catch {}
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    isJarvisSpeaking.value = false;
  }

  
  // Fila ordenada para reprodução imediata frase a frase via WebSocket (/ws)
  const jarvisVoiceStreamQueue: Array<{ seq: number; text: string; audioBase64: string; mimeType: string; isFinal: boolean }> = [];
  let isPlayingStreamQueue = false;
  let activeStreamId = '';
  let lastStreamedReplyAt = 0;
  let voiceStreamWs: WebSocket | null = null;

  function playNextStreamChunk() {
    if (isPlayingStreamQueue) return;
    jarvisVoiceStreamQueue.sort((a, b) => a.seq - b.seq);
    const next = jarvisVoiceStreamQueue.shift();
    if (!next) return;

    isPlayingStreamQueue = true;
    isJarvisSpeaking.value = true;
    if (recognition && isListening.value) {
      try { recognition.stop(); } catch {}
    }

    const doneChunk = () => {
      isPlayingStreamQueue = false;
      if (jarvisVoiceStreamQueue.length > 0) {
        playNextStreamChunk();
      } else if (next.isFinal) {
        isJarvisSpeaking.value = false;
        voiceStatusText.value = '🟢 Vigília ativa: Diga "Jarvis" ou toque no Globo';
        if (shouldBeListening && !isListening.value) {
          setTimeout(() => { try { recognition.start(); } catch {} }, 250);
        }
      }
    };

    if (isVoiceMuted.value || isExternalRecordingLocked()) {
      doneChunk();
      return;
    }

    if (next.audioBase64) {
      const audio = new Audio(`data:${next.mimeType || 'audio/mpeg'};base64,${next.audioBase64}`);
      audio.onended = doneChunk;
      audio.onerror = () => (next.text ? (() => { doneChunk(); })() : doneChunk());
      audio.play().catch(() => (next.text ? (() => { doneChunk(); })() : doneChunk()));
    } else if (next.text) {
      (() => { doneChunk(); })();
    } else {
      doneChunk();
    }
  }

  function handleIncomingVoiceStreamChunk(chunk: any) {
    if (!chunk || chunk.type !== 'voice_stream_chunk') return;
    if (chunk.streamId && chunk.streamId !== activeStreamId) {
      activeStreamId = chunk.streamId;
      jarvisVoiceStreamQueue.length = 0;
    }
    lastStreamedReplyAt = Date.now();
    jarvisVoiceStreamQueue.push({
      seq: Number(chunk.seq || 0),
      text: String(chunk.text || ''),
      audioBase64: String(chunk.audioBase64 || ''),
      mimeType: String(chunk.mimeType || 'audio/mpeg'),
      isFinal: Boolean(chunk.isFinal)
    });
    playNextStreamChunk();
  }

  let voiceStreamReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let isVoiceStreamDisposed = false;

  function getStoredVoiceJwt(): string {
    try {
      const keys = ['jarvis_auth_jwt_token', 'jarvis_jwt_token', 'jarvis_auth_token', 'jarvis_token', 'token'];
      for (const k of keys) {
        const v = String(localStorage.getItem(k) || '').trim();
        if (v && v.split('.').length === 3) return v;
      }
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const v = String(localStorage.getItem(k) || '').trim();
        if (v.startsWith('eyJ') && v.split('.').length === 3) return v;
      }
    } catch {}
    return '';
  }

  function buildVoiceWsUrl(jwt: string): string {
    const isCapacitor =
      window.location.protocol === 'capacitor:' ||
      (window.location.hostname === 'localhost' && !window.location.port);
    const base = isCapacitor
      ? 'wss://163.176.111.18.sslip.io/ws'
      : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
    return `${base}?token=${encodeURIComponent(jwt)}`;
  }

  function closeVoiceStreamSocket() {
    if (voiceStreamReconnectTimer) {
      clearTimeout(voiceStreamReconnectTimer);
      voiceStreamReconnectTimer = null;
    }
    if (voiceStreamWs) {
      try {
        voiceStreamWs.onclose = null;
        voiceStreamWs.close();
      } catch {}
      voiceStreamWs = null;
    }
  }

  function initVoiceStreamSocket() {
    if (typeof window === 'undefined' || isVoiceStreamDisposed) return;
    if (voiceStreamWs && (voiceStreamWs.readyState === WebSocket.OPEN || voiceStreamWs.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const jwt = getStoredVoiceJwt();
    if (!jwt) {
      if (voiceStreamReconnectTimer) clearTimeout(voiceStreamReconnectTimer);
      voiceStreamReconnectTimer = setTimeout(initVoiceStreamSocket, 2500);
      return;
    }

    try {
      voiceStreamWs = new WebSocket(buildVoiceWsUrl(jwt));

      voiceStreamWs.onopen = () => {
        try {
          voiceStreamWs?.send(JSON.stringify({ type: 'auth', token: jwt }));
        } catch {}
      };

      voiceStreamWs.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          const meta = parsed?.metadata || parsed;
          if (meta?.type === 'voice_stream_chunk') {
            handleIncomingVoiceStreamChunk(meta);
          }
        } catch {}
      };

      voiceStreamWs.onclose = () => {
        voiceStreamWs = null;
        if (!isVoiceStreamDisposed) {
          if (voiceStreamReconnectTimer) clearTimeout(voiceStreamReconnectTimer);
          voiceStreamReconnectTimer = setTimeout(initVoiceStreamSocket, 3500);
        }
      };
    } catch {
      voiceStreamWs = null;
    }
  }
  initVoiceStreamSocket();

  async function speakJarvisResponse(rawText: string, forceKeepAwake?: boolean) {
    const cleanText = (rawText || '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/[*#_~`>|]/g, '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const followUpAfterReply = () => {
      isJarvisSpeaking.value = false;
      clearPcRingBuffer();
      const configuredSec = Number(userPrefs.continuous_chat_seconds ?? 15);
      const normReply = cleanText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const jarvisAskedQuestion =
        cleanText.endsWith('?') ||
        /\b(qual deles|qual contato|qual aparelho|qual comodo|confirma|deseja|quer que eu|pode repetir)\b/.test(normReply);

      const nextWindowSec =
        configuredSec > 0 ? configuredSec : jarvisAskedQuestion || forceKeepAwake ? 12 : 0;

      if (nextWindowSec > 0 && !document.hidden) {
        keepAwakeWindow(nextWindowSec);
        setTimeout(() => startContinuousVigilance(true), 220);
      } else {
        closeAwakeWindow();
        if (!userPrefs.push_to_talk_only && !document.hidden) {
          setTimeout(() => startContinuousVigilance(false), 220);
        }
      }
    };

    if (isVoiceMuted.value || userPrefs.silent_text_only || !cleanText || isExternalRecordingLocked()) {
      followUpAfterReply();
      return;
    }

    isJarvisSpeaking.value = true;
    stopRecognitionInstance();

    try {
      const res = await fetch('/api/v1/audio/speak', {
        method: 'POST',
        headers: buildClientAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: cleanText, mode: 'auto' })
      });
      const data = await res.json();
      if (data.success && data.audioBase64) {
        if (currentTtsAudio) currentTtsAudio.pause();
        currentTtsAudio = new Audio(`data:${data.mimeType || 'audio/mpeg'};base64,${data.audioBase64}`);
        currentTtsAudio.onended = followUpAfterReply;
        currentTtsAudio.onerror = followUpAfterReply;
        await currentTtsAudio.play();
        return;
      }
    } catch {}

    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        setTimeout(() => {
          window.speechSynthesis.resume();
          const utter = new SpeechSynthesisUtterance(cleanText);
          utter.lang = 'pt-BR';
          utter.rate = 1.06;
          utter.onend = followUpAfterReply;
          utter.onerror = followUpAfterReply;
          window.speechSynthesis.speak(utter);
        }, 60);
        return;
      } catch {}
    }

    followUpAfterReply();
  }

  function stopRecognitionInstance() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.onerror = null;
        recognition.stop();
      } catch {}
      recognition = null;
    }
    isListening.value = false;
  }

  function startContinuousVigilance(forceManualPush = false) {
    if (userPrefs.push_to_talk_only && !forceManualPush && !isJarvisAwake.value) {
      shouldBeListening = false;
      stopRecognitionInstance();
      voiceStatusText.value = '🎙️ Modo Push-to-Talk: toque no Globo para falar';
      return;
    }

    shouldBeListening = !userPrefs.push_to_talk_only;
    if (isJarvisSpeaking.value || document.hidden || isExternalRecordingLocked()) return;

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      isVoiceSupported.value = false;
      voiceStatusText.value = '🟢 Escuta nativa em segundo plano ativa';
      return;
    }

    stopRecognitionInstance();
    recognition = new SpeechRecognition();
    recognition.lang = 'pt-BR';
    recognition.continuous = !userPrefs.push_to_talk_only;
    recognition.interimResults = true;

    recognition.onstart = () => {
      isListening.value = true;
      voiceStatusText.value = isJarvisAwake.value
        ? '🎙️ Ouvindo... pode falar'
        : '🟢 Vigília ativa: Diga "Jarvis"...';
    };

    recognition.onresult = async (event: any) => {
      if (isJarvisSpeaking.value) return;

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const rawTranscript = result[0].transcript.trim();
        const normalized = rawTranscript
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        const hasWakeWord = /\b(jarvis|javis|jarves|jaives|javes|iarvis|yarvis|djarvis|jarbas)\b/i.test(normalized);

        if (hasWakeWord && !isJarvisAwake.value) {
          playActivationSignal('wake');
          keepAwakeWindow();
        }

        if (isJarvisAwake.value && activeTranscriptCallback && rawTranscript) {
          activeTranscriptCallback(rawTranscript);
        }

        if (result.isFinal && (hasWakeWord || isJarvisAwake.value)) {
          const cleanedCommand = rawTranscript
            .replace(/^(?:oi|ol[aá]|ei|ok|fala|e\s*a[ií])?[\s,.-]*(?:jarvis|j[aá]vis|jarves|jaives|javes|iarvis|yarvis|djarvis|jarbas|j\.a\.r\.v\.i\.s\.?)[\s,.:!?-]*/i, '')
            .trim();

          if (cleanedCommand.length < 2) {
            playActivationSignal('wake');
            keepAwakeWindow();
            return;
          }

          const normCmd = cleanedCommand
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f?!.]/g, '')
            .trim();
          if (/^(obrigado|obrigada|valeu|so isso|pode descansar|dispensado|tchau|encerrar|parar)$/.test(normCmd)) {
            activeTranscriptCallback = null;
            closeAwakeWindow();
            return;
          }

          activeTranscriptCallback = null;
          playActivationSignal('confirm');
          keepAwakeWindow();
          voiceStatusText.value = `⚡ Executando: "${cleanedCommand}"`;
          const pcSample = capturePcAmplifiedWavBase64(3.6);
          if (pcSample) latestAudioBase64.value = pcSample;
          clearPcRingBuffer();
          await onCommandDetected(cleanedCommand, latestAudioBase64.value || undefined);
          return;
        }
      }
    };

    recognition.onerror = (event: any) => {
      isListening.value = false;
      if (event?.error === 'not-allowed') {
        shouldBeListening = false;
        voiceStatusText.value = '🔴 Permissão de microfone negada';
      }
    };

    recognition.onend = () => {
      isListening.value = false;
      if ((shouldBeListening || isJarvisAwake.value) && !isJarvisSpeaking.value && !document.hidden) {
        restartTimer = setTimeout(() => startContinuousVigilance(isJarvisAwake.value), 250);
      } else if (userPrefs.push_to_talk_only) {
        closeAwakeWindow();
      }
    };

    try {
      recognition.start();
    } catch {
      restartTimer = setTimeout(() => startContinuousVigilance(forceManualPush), 450);
    }
  }

  function stopContinuousVigilance() {
    shouldBeListening = false;
    activeTranscriptCallback = null;
    closeAwakeWindow();
    stopRecognitionInstance();
  }

  function toggleMicrophone(onInterimTranscript?: (text: string) => void) {
    ensureAudioUnlocked();
    if (onInterimTranscript) {
      activeTranscriptCallback = onInterimTranscript;
    }
    playActivationSignal('wake');
    keepAwakeWindow(Math.max(15, Number(userPrefs.continuous_chat_seconds || 15)));
    startContinuousVigilance(true);
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      stopRecognitionInstance();
      clearPcRingBuffer();
    } else {
      syncFrontendAudioPrefs().finally(() => {
        if (!userPrefs.push_to_talk_only) {
          setTimeout(() => startContinuousVigilance(false), 300);
        }
      });
    }
  }

  onMounted(() => {
    initCrossTabAudioGuard();
    initPcAudioAmplifier();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('jarvis-prefs-updated', handlePrefsEvent);
    window.addEventListener('storage', loadCachedPrefs);
    window.addEventListener('storage', initVoiceStreamSocket);
    window.addEventListener('focus', initVoiceStreamSocket);
    syncFrontendAudioPrefs().finally(() => {
      if (!userPrefs.push_to_talk_only) {
        setTimeout(() => startContinuousVigilance(false), 350);
      }
    });
  });

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('jarvis-prefs-updated', handlePrefsEvent);
    isVoiceStreamDisposed = true;
    closeVoiceStreamSocket();
    window.removeEventListener('storage', loadCachedPrefs);
    window.removeEventListener('storage', initVoiceStreamSocket);
    window.removeEventListener('focus', initVoiceStreamSocket);
    stopContinuousVigilance();
    stopPcAudioAmplifier();
    try { audioBusChannel?.close(); } catch {}
  });

  return {
    isListening,
    isJarvisAwake,
    isJarvisSpeaking,
    isRecordingAudio,
    isVoiceMuted,
    isVoiceSupported,
    voiceStatusText,
    activeVoiceProfileName,
    currentPitchHz,
    latestAudioBase64,
    ensureAudioUnlocked,
    setupAudioUnlockListener,
    startContinuousVigilance,
    stopContinuousVigilance,
    stopMicrophoneSession: stopContinuousVigilance,
    toggleMicrophone,
    onJarvisCoreClick: (cb?: (text: string) => void) => toggleMicrophone(cb),
    speakJarvisResponse,
    stopAllAudio,
    playActivationSignal,
    playJarvisChime: () => playActivationSignal('wake')
  };
}
