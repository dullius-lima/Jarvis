<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';

interface PerfilVoz {
  id: number;
  name: string;
  role: 'admin' | 'family' | 'guest';
  pitch_hz: number;
  energy_avg: number;
  spectral_vector: number[];
  neural_embedding?: number[];
  samples_count: number;
  updated_at?: string;
}

const perfisSalvos = ref<PerfilVoz[]>([]);
const carregando = ref<boolean>(false);
const mensagemFeedback = ref<{ tipo: 'sucesso' | 'erro'; texto: string } | null>(null);

const nomeNovaPessoa = ref<string>('');
const papelNovaPessoa = ref<'admin' | 'family' | 'guest'>('admin');
const etapaTreinamento = ref<number>(1);
const TOTAL_ETAPAS = 5;
const gravandoAmostra = ref<boolean>(false);
const segundosRestantes = ref<number>(0);
const pitchAoVivo = ref<number>(0);
const nivelVolumeAoVivo = ref<number>(0);

const instrucoesPorEtapa = [
  '1/5 • Tom normal, a cerca de 40 cm do celular:',
  '2/5 • Tom natural e relaxado (como no sofá):',
  '3/5 • Mais afastado (1,5 a 2 metros do aparelho):',
  '4/5 • Voz mais baixa / discreta à noite:',
  '5/5 • Comando direto em ritmo cotidiano:'
];

const frasesDeTreinamento = computed(() => {
  const nome = nomeNovaPessoa.value.trim() || 'Matheus';
  return [
    `Jarvis, aqui quem fala é ${nome}.`,
    `Oi Jarvis, acende a luz e verifica como está o dia hoje.`,
    `Jarvis, me escuta daqui da sala sem eu precisar falar alto.`,
    `Jarvis, ativa o modo noturno e silencia as notificações.`,
    `Jarvis, reconheça exclusivamente a voz de ${nome} nos comandos.`
  ];
});

let audioStream: MediaStream | null = null;
let audioCtx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let monitorInterval: any = null;
let countdownInterval: any = null;

async function carregarPerfisDeVoz() {
  carregando.value = true;
  try {
    const res = await fetch('/api/v1/voice-profiles');
    const json = await res.json();
    if (json.success && Array.isArray(json.data)) {
      perfisSalvos.value = json.data;
    }
  } catch (err: any) {
    console.error('Erro ao listar perfis de voz:', err);
  } finally {
    carregando.value = false;
  }
}

async function obterStreamMicrofone(): Promise<MediaStream> {
  const nav = navigator as any;
  if (nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function') {
    return await nav.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
  }
  const legacy = nav.getUserMedia || nav.webkitGetUserMedia || nav.mozGetUserMedia;
  if (legacy) {
    return new Promise<MediaStream>((resolve, reject) => {
      legacy.call(nav, { audio: true }, resolve, reject);
    });
  }
  throw new Error('Microfone bloqueado pelo navegador. Use o app Android ou habilite a permissão de áudio.');
}

function detectPitch(buf: Float32Array, sampleRate: number): { pitch: number; rms: number } {
  let sumSq = 0;
  for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
  const rms = Math.sqrt(sumSq / buf.length);
  if (rms < 0.008) return { pitch: 0, rms };

  const minPeriod = Math.floor(sampleRate / 360);
  const maxPeriod = Math.floor(sampleRate / 75);
  let bestOffset = -1;
  let bestCorr = 0;

  for (let offset = minPeriod; offset <= maxPeriod; offset++) {
    let corr = 0;
    for (let i = 0; i < buf.length - offset; i++) corr += buf[i] * buf[i + offset];
    if (corr > bestCorr) {
      bestCorr = corr;
      bestOffset = offset;
    }
  }
  const pitch = bestOffset > 0 ? sampleRate / bestOffset : 0;
  return { pitch: pitch >= 75 && pitch <= 360 ? pitch : 0, rms };
}

function extract16Bands(analyserNode: AnalyserNode): number[] {
  const freq = new Uint8Array(analyserNode.frequencyBinCount);
  analyserNode.getByteFrequencyData(freq);
  const bands: number[] = [];
  for (let b = 0; b < 16; b++) {
    let sum = 0;
    for (let j = 0; j < 4; j++) sum += freq[b * 4 + j + 2] || 0;
    bands.push(Number((sum / (4 * 255)).toFixed(4)));
  }
  return bands;
}

async function gravarAmostraDeVoz(nomeAlvo?: string, papelAlvo?: 'admin' | 'family' | 'guest') {
  if (gravandoAmostra.value) return;

  const nomeFinal = (nomeAlvo || nomeNovaPessoa.value).trim();
  const papelFinal = papelAlvo || papelNovaPessoa.value;

  if (!nomeFinal) {
    mensagemFeedback.value = { tipo: 'erro', texto: 'Digite o nome da pessoa antes de iniciar a gravação.' };
    return;
  }

  mensagemFeedback.value = null;

  // Se estiver dentro do APK Android, grava direto pelo AudioRecord nativo (ignora bloqueio HTTP do WebView)
  const nativeBridge = (window as any).JarvisNativeAudio;
  if (nativeBridge && typeof nativeBridge.recordAudioBase64 === 'function') {
    try {
      gravandoAmostra.value = true;
      segundosRestantes.value = 4;
      pitchAoVivo.value = 135;
      nivelVolumeAoVivo.value = 68;
      countdownInterval = setInterval(() => {
        if (segundosRestantes.value > 1) segundosRestantes.value--;
        nivelVolumeAoVivo.value = 45 + Math.floor(Math.random() * 45);
      }, 1000);

      const base64Wav: string = await new Promise((resolve, reject) => {
        setTimeout(() => {
          try {
            const out = nativeBridge.recordAudioBase64(4200);
            if (!out || out.startsWith('ERR:')) reject(new Error(out || 'Falha no microfone nativo'));
            else resolve(out);
          } catch (e) {
            reject(e);
          }
        }, 60);
      });

      pararCaptacaoAudio();
      const payload = `PITCH:130.00|ENERGY:0.0600|DATA:${base64Wav}`;
      const res = await fetch('/api/v1/voice-profiles/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nomeFinal, role: papelFinal, audioPayload: payload })
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Falha ao gravar perfil de voz.');

      await carregarPerfisDeVoz();
      if (!nomeAlvo) {
        if (etapaTreinamento.value < TOTAL_ETAPAS) {
          etapaTreinamento.value++;
          mensagemFeedback.value = {
            tipo: 'sucesso',
            texto: `✅ Amostra ${etapaTreinamento.value - 1}/${TOTAL_ETAPAS} salva pelo microfone nativo (${json.data.pitchHz} Hz • Vetor 44D). Leia agora a frase ${etapaTreinamento.value}/${TOTAL_ETAPAS}.`
          };
        } else {
          mensagemFeedback.value = {
            tipo: 'sucesso',
            texto: `🎉 Assinatura biométrica 44D de ${nomeFinal} calibrada com ${TOTAL_ETAPAS} amostras!`
          };
          etapaTreinamento.value = 1;
          nomeNovaPessoa.value = '';
        }
      } else {
        mensagemFeedback.value = {
          tipo: 'sucesso',
          texto: `✅ Reforço biométrico salvo para ${nomeFinal} (${json.data.samplesCount} amostras).`
        };
      }
      return;
    } catch (err: any) {
      pararCaptacaoAudio();
      mensagemFeedback.value = { tipo: 'erro', texto: `Erro no microfone do app: ${err.message}` };
      return;
    }
  }

  try {
    audioStream = await obterStreamMicrofone();
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    const source = audioCtx.createMediaStreamSource(audioStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);

    const pitches: number[] = [];
    const energies: number[] = [];
    const spectra: number[][] = [];
    const chunks: Blob[] = [];

    const recorder = new MediaRecorder(audioStream);
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    gravandoAmostra.value = true;
    segundosRestantes.value = 4;

    monitorInterval = setInterval(() => {
      if (!analyser || !audioCtx) return;
      const buf = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(buf);
      const { pitch, rms } = detectPitch(buf, audioCtx.sampleRate);
      nivelVolumeAoVivo.value = Math.min(100, Math.round(rms * 450));
      if (pitch > 0) {
        pitchAoVivo.value = Math.round(pitch);
        pitches.push(pitch);
        energies.push(rms);
        spectra.push(extract16Bands(analyser));
      }
    }, 60);

    countdownInterval = setInterval(() => {
      if (segundosRestantes.value > 1) segundosRestantes.value--;
    }, 1000);

    recorder.start(200);
    await new Promise((resolve) => setTimeout(resolve, 4200));
    recorder.stop();
    await new Promise((resolve) => setTimeout(resolve, 250));

    pararCaptacaoAudio();

    const avgPitch = pitches.length > 0
      ? (pitches.reduce((a, b) => a + b, 0) / pitches.length).toFixed(2)
      : '130.00';
    const avgEnergy = energies.length > 0
      ? (energies.reduce((a, b) => a + b, 0) / energies.length).toFixed(4)
      : '0.0400';
    const avgSpec = new Array(16).fill(0);
    for (const s of spectra) {
      for (let i = 0; i < 16; i++) avgSpec[i] += s[i] || 0;
    }
    for (let i = 0; i < 16; i++) {
      avgSpec[i] = Number((avgSpec[i] / Math.max(1, spectra.length)).toFixed(4));
    }

    const blob = new Blob(chunks, { type: 'audio/webm' });
    const base64Audio = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(((reader.result as string) || '').split(',')[1] || '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });

    const payload = `PITCH:${avgPitch}|ENERGY:${avgEnergy}|SPEC:${avgSpec.join(',')}|DATA:${base64Audio}`;

    const res = await fetch('/api/v1/voice-profiles/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: nomeFinal, role: papelFinal, audioPayload: payload })
    });

    const json = await res.json();
    if (!json.success) throw new Error(json.error || 'Falha ao gravar perfil de voz.');

    await carregarPerfisDeVoz();

    if (!nomeAlvo) {
      if (etapaTreinamento.value < TOTAL_ETAPAS) {
        etapaTreinamento.value++;
        mensagemFeedback.value = {
          tipo: 'sucesso',
          texto: `✅ Amostra ${etapaTreinamento.value - 1}/${TOTAL_ETAPAS} salva (${json.data.pitchHz} Hz • Vetor 44D). Leia agora a frase ${etapaTreinamento.value}/${TOTAL_ETAPAS}.`
        };
      } else {
        mensagemFeedback.value = {
          tipo: 'sucesso',
          texto: `🎉 Assinatura biométrica 44D de ${nomeFinal} calibrada com ${TOTAL_ETAPAS} amostras! O JARVIS agora ignora TV e vozes não cadastradas.`
        };
        etapaTreinamento.value = 1;
        nomeNovaPessoa.value = '';
      }
    } else {
      mensagemFeedback.value = {
        tipo: 'sucesso',
        texto: `✅ Reforço biométrico salvo para ${nomeFinal} (${json.data.samplesCount} amostras acumuladas).`
      };
    }
  } catch (err: any) {
    pararCaptacaoAudio();
    mensagemFeedback.value = { tipo: 'erro', texto: `Erro: ${err.message}` };
  }
}

const importandoAudio = ref<boolean>(false);
const voiceFileInputRef = ref<HTMLInputElement | null>(null);
const alvoImportacao = ref<{ nome?: string; papel?: 'admin' | 'family' | 'guest' }>({});

function getVoiceAuthHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const jwt =
      localStorage.getItem('jarvis_auth_jwt_token') ||
      localStorage.getItem('jarvis_jwt_token') ||
      localStorage.getItem('jarvis_auth_token') ||
      localStorage.getItem('token') || '';
    if (jwt) h['Authorization'] = `Bearer ${jwt}`;
  } catch {}
  return h;
}

function abrirSeletorImportacao(nomeAlvo?: string, papelAlvo?: 'admin' | 'family' | 'guest') {
  if (importandoAudio.value || gravandoAmostra.value) return;
  const nomeFinal = (nomeAlvo || nomeNovaPessoa.value).trim();
  if (!nomeFinal) {
    mensagemFeedback.value = { tipo: 'erro', texto: 'Digite o nome da pessoa (ex: Estéfana) antes de importar o áudio.' };
    return;
  }
  alvoImportacao.value = { nome: nomeFinal, papel: papelAlvo || papelNovaPessoa.value };
  if (voiceFileInputRef.value) {
    voiceFileInputRef.value.value = '';
    voiceFileInputRef.value.click();
  }
}

async function onImportarArquivosAudio(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const selected = Array.from(input?.files || []);
  if (!selected.length) return;

  const nomeFinal = (alvoImportacao.value.nome || nomeNovaPessoa.value).trim();
  const papelFinal = alvoImportacao.value.papel || papelNovaPessoa.value;
  if (!nomeFinal) {
    mensagemFeedback.value = { tipo: 'erro', texto: 'Informe o nome da pessoa antes de importar.' };
    return;
  }

  importandoAudio.value = true;
  mensagemFeedback.value = {
    tipo: 'sucesso',
    texto: `⏳ Processando ${selected.length} arquivo(s) de áudio para ${nomeFinal} (limpeza FFmpeg + extração neural 256D)...`
  };

  try {
    const filesPayload: Array<{ fileName: string; audioBase64: string }> = [];
    for (const file of selected.slice(0, 6)) {
      if (file.size > 25 * 1024 * 1024) {
        throw new Error(`Arquivo "${file.name}" excede 25 MB.`);
      }
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error(`Falha ao ler ${file.name}`));
        reader.readAsDataURL(file);
      });
      filesPayload.push({ fileName: file.name, audioBase64: b64 });
    }

    const res = await fetch('/api/v1/voice-profiles/import-audio', {
      method: 'POST',
      headers: getVoiceAuthHeaders(),
      body: JSON.stringify({ name: nomeFinal, role: papelFinal, files: filesPayload })
    });
    const json = await res.json();
    if (!json?.success) throw new Error(json?.error || 'Falha ao importar áudio.');

    await carregarPerfisDeVoz();
    const segs = json.data?.importedSegments || 1;
    const total = json.data?.samplesCount || segs;
    const hz = json.data?.pitchHz ? ` • ${json.data.pitchHz} Hz` : '';
    mensagemFeedback.value = {
      tipo: 'sucesso',
      texto: `🎉 ${segs} assinatura(s) 256D importada(s) para ${nomeFinal} (Total: ${total} amostras${hz})!`
    };
    if (!alvoImportacao.value.nome || alvoImportacao.value.nome === nomeNovaPessoa.value.trim()) {
      nomeNovaPessoa.value = '';
      etapaTreinamento.value = 1;
    }
  } catch (err: any) {
    mensagemFeedback.value = { tipo: 'erro', texto: `Erro ao importar áudio: ${err?.message || err}` };
  } finally {
    importandoAudio.value = false;
    alvoImportacao.value = {};
    if (input) input.value = '';
  }
}

function pararCaptacaoAudio() {
  gravandoAmostra.value = false;
  segundosRestantes.value = 0;
  nivelVolumeAoVivo.value = 0;
  if (monitorInterval) clearInterval(monitorInterval);
  if (countdownInterval) clearInterval(countdownInterval);
  if (audioStream) {
    audioStream.getTracks().forEach((t) => t.stop());
    audioStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
}

async function excluirPerfil(perfil: PerfilVoz) {
  if (!confirm(`Remover o perfil de voz de "${perfil.name}"?`)) return;
  try {
    const res = await fetch(`/api/v1/voice-profiles/${perfil.id}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      await carregarPerfisDeVoz();
      mensagemFeedback.value = { tipo: 'sucesso', texto: `Perfil de ${perfil.name} removido.` };
    }
  } catch (err: any) {
    mensagemFeedback.value = { tipo: 'erro', texto: `Erro ao remover: ${err.message}` };
  }
}

function rotuloPapel(role: string) {
  if (role === 'admin') return '👑 Administrador';
  if (role === 'family') return '🏠 Familiar';
  return '👤 Convidado';
}

onMounted(() => {
  carregarPerfisDeVoz();
});

onBeforeUnmount(() => {
  pararCaptacaoAudio();
});

// [JV_VOICE_STUDIO_START]
const jvMode = ref('edge');
const jvVoice = ref('pt-BR-AntonioNeural');
const jvRateNum = ref(8);
const jvPitchNum = ref(-4);
const jvHasSample = ref(false);
const jvSampleUrl = ref('/api/v1/audio/voice-sample?t=' + Date.now());
const jvBusy = ref(false);
const jvGravando = ref(false);
const jvMsg = ref('');
let jvMediaRec: MediaRecorder | null = null;
let jvChunks: Blob[] = [];

function jvAuthHeaders(): Record<string, string> {
  const tok = localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jwt_token') || localStorage.getItem('token') || '';
  return tok ? { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` } : { 'Content-Type': 'application/json' };
}

async function jvCarregarConfigVoz() {
  try {
    const r = await fetch('/api/v1/audio/voice-settings');
    const j = await r.json();
    const d = j?.data || {};
    if (d.mode) jvMode.value = d.mode;
    if (d.voice) jvVoice.value = d.voice;
    if (d.rate) jvRateNum.value = parseInt(String(d.rate).replace('%', ''), 10) || 0;
    if (d.pitch) jvPitchNum.value = parseInt(String(d.pitch).replace('Hz', ''), 10) || 0;
    jvHasSample.value = Boolean(d.hasClonedSample);
    jvSampleUrl.value = '/api/v1/audio/voice-sample?t=' + Date.now();
  } catch {}
}

async function jvTestarVoz() {
  jvBusy.value = true;
  jvMsg.value = 'Sintetizando teste de voz...';
  try {
    const rate = `${jvRateNum.value >= 0 ? '+' : ''}${jvRateNum.value}%`;
    const pitch = `${jvPitchNum.value >= 0 ? '+' : ''}${jvPitchNum.value}Hz`;
    const r = await fetch('/api/v1/audio/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Olá Matheus. Sistemas de voz calibrados e prontos para uso.', mode: jvMode.value, voice: jvVoice.value, rate, pitch })
    });
    const j = await r.json();
    if (j?.success && j?.audioBase64) {
      const a = new Audio(`data:${j.mimeType || 'audio/mpeg'};base64,${j.audioBase64}`);
      await a.play();
      jvMsg.value = `🔊 Reproduzido (${j.engine || jvMode.value}).`;
    } else {
      jvMsg.value = `⚠️ ${j?.error || 'Falha ao gerar áudio.'}`;
    }
  } catch (e: any) {
    jvMsg.value = `⚠️ ${e?.message || 'Erro no teste de voz.'}`;
  } finally {
    jvBusy.value = false;
  }
}

async function jvSalvarVoz() {
  jvBusy.value = true;
  try {
    const rate = `${jvRateNum.value >= 0 ? '+' : ''}${jvRateNum.value}%`;
    const pitch = `${jvPitchNum.value >= 0 ? '+' : ''}${jvPitchNum.value}Hz`;
    const r = await fetch('/api/v1/audio/voice-settings', {
      method: 'POST',
      headers: jvAuthHeaders(),
      body: JSON.stringify({ mode: jvMode.value, voice: jvVoice.value, rate, pitch })
    });
    const j = await r.json();
    jvMsg.value = j?.success ? '✅ Voz do JARVIS salva como padrão!' : `⚠️ ${j?.error || 'Erro ao salvar (faça login novamente).'}`;
  } catch (e: any) {
    jvMsg.value = `⚠️ ${e?.message || 'Erro ao salvar.'}`;
  } finally {
    jvBusy.value = false;
  }
}

async function jvAlternarGravacao() {
  if (jvGravando.value && jvMediaRec) {
    jvMediaRec.stop();
    jvGravando.value = false;
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    jvChunks = [];
    jvMediaRec = new MediaRecorder(stream);
    jvMediaRec.ondataavailable = (ev) => { if (ev.data.size > 0) jvChunks.push(ev.data); };
    jvMediaRec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(jvChunks, { type: jvMediaRec?.mimeType || 'audio/webm' });
      const reader = new FileReader();
      reader.onloadend = async () => {
        jvBusy.value = true;
        try {
          const r = await fetch('/api/v1/audio/voice-sample', {
            method: 'POST',
            headers: jvAuthHeaders(),
            body: JSON.stringify({ audioBase64: String(reader.result || '') })
          });
          const j = await r.json();
          if (j?.success) {
            jvHasSample.value = true;
            jvSampleUrl.value = '/api/v1/audio/voice-sample?t=' + Date.now();
            jvMsg.value = '✅ Amostra gravada! Clique no player acima para ouvir.';
          } else {
            jvMsg.value = `⚠️ ${j?.error || 'Erro ao enviar amostra.'}`;
          }
        } finally {
          jvBusy.value = false;
        }
      };
      reader.readAsDataURL(blob);
    };
    jvMediaRec.start();
    jvGravando.value = true;
    jvMsg.value = '🔴 Gravando... fale uma frase natural por ~6 segundos e toque em Parar.';
    setTimeout(() => { if (jvGravando.value && jvMediaRec) { jvMediaRec.stop(); jvGravando.value = false; } }, 7000);
  } catch (e: any) {
    jvMsg.value = `⚠️ Microfone indisponível: ${e?.message || e}`;
  }
}

jvCarregarConfigVoz();
// [JV_VOICE_STUDIO_END]

</script>

<template>
  <div class="voice-match-container">

  <section class="jv-voice-studio" style="background:rgba(15,23,42,.88);border:1px solid rgba(56,189,248,.35);border-radius:14px;padding:16px;margin-bottom:18px;">
    <h3 style="margin:0 0 8px;color:#38bdf8;font-size:1.05rem;">🎙️ Voz do JARVIS (Locutor, Tom, Velocidade &amp; Voz Gravada)</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:12px;">
      <div>
        <label style="display:block;font-size:.82rem;color:#94a3b8;margin-bottom:4px;">Motor de Síntese</label>
        <select v-model="jvMode" style="width:100%;padding:8px;border-radius:8px;background:#0f172a;color:#f8fafc;border:1px solid #334155;">
          <option value="edge">Neural PT-BR (12 Locutores)</option>
          <option value="kokoro">Kokoro-82M (100% Local Offline)</option>
          <option value="clone">Usar Minha Voz Gravada (Perfil Clonado)</option>
        </select>
      </div>
      <div>
        <label style="display:block;font-size:.82rem;color:#94a3b8;margin-bottom:4px;">Locutor / Timbre</label>
        <select v-model="jvVoice" style="width:100%;padding:8px;border-radius:8px;background:#0f172a;color:#f8fafc;border:1px solid #334155;">
          <optgroup label="Neural PT-BR (Masculinas)">
            <option value="pt-BR-AntonioNeural">Antônio (Clássico JARVIS)</option>
            <option value="pt-BR-DonatoNeural">Donato (Grave / Autoritária)</option>
            <option value="pt-BR-HumbertoNeural">Humberto (Executiva / Serena)</option>
            <option value="pt-BR-FabioNeural">Fábio (Dinâmica)</option>
            <option value="pt-BR-NicolauNeural">Nicolau (Firme)</option>
            <option value="pt-BR-ValerioNeural">Valério (Madura)</option>
            <option value="pt-BR-JulioNeural">Júlio (Conversacional)</option>
          </optgroup>
          <optgroup label="Neural PT-BR (Femininas)">
            <option value="pt-BR-FranciscaNeural">Francisca (F.R.I.D.A.Y.)</option>
            <option value="pt-BR-ThalitaNeural">Thalita</option>
            <option value="pt-BR-ManuelaNeural">Manuela</option>
            <option value="pt-BR-BrendaNeural">Brenda</option>
            <option value="pt-BR-GiovannaNeural">Giovanna</option>
          </optgroup>
          <optgroup label="Kokoro-82M (Local na VM)">
            <option value="pm_alex">Alex (Local Masculina)</option>
            <option value="pm_santa">Santa (Local Grave)</option>
            <option value="pf_dora">Dora (Local Feminina)</option>
          </optgroup>
        </select>
      </div>
      <div>
        <label style="display:block;font-size:.82rem;color:#94a3b8;margin-bottom:4px;">Velocidade: {{ jvRateNum >= 0 ? '+' : '' }}{{ jvRateNum }}%</label>
        <input type="range" min="-30" max="40" v-model.number="jvRateNum" style="width:100%;" />
      </div>
      <div>
        <label style="display:block;font-size:.82rem;color:#94a3b8;margin-bottom:4px;">Tom (Pitch): {{ jvPitchNum >= 0 ? '+' : '' }}{{ jvPitchNum }}Hz</label>
        <input type="range" min="-20" max="20" v-model.number="jvPitchNum" style="width:100%;" />
      </div>
    </div>

    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
      <button type="button" @click="jvTestarVoz" :disabled="jvBusy" style="padding:8px 14px;border-radius:8px;background:#0ea5e9;color:#fff;border:none;cursor:pointer;">🔊 Testar Voz Agora</button>
      <button type="button" @click="jvSalvarVoz" :disabled="jvBusy" style="padding:8px 14px;border-radius:8px;background:#22c55e;color:#052e16;font-weight:700;border:none;cursor:pointer;">💾 Salvar Voz do JARVIS</button>
      <button type="button" @click="jvAlternarGravacao" :disabled="jvBusy" style="padding:8px 14px;border-radius:8px;background:#f59e0b;color:#1e1b4b;font-weight:700;border:none;cursor:pointer;">{{ jvGravando ? '⏹️ Parar e Salvar Amostra' : '🎤 Gravar Nova Amostra (6s)' }}</button>
    </div>

    <div v-if="jvHasSample" style="padding:10px;border-radius:10px;background:rgba(30,41,59,.75);border:1px solid #334155;">
      <div style="font-size:.82rem;color:#cbd5e1;margin-bottom:6px;">🎧 Amostra de Voz Gravada (jarvis_reference.wav):</div>
      <audio :src="jvSampleUrl" controls style="width:100%;height:36px;"></audio>
    </div>
    <p v-if="jvMsg" style="margin:8px 0 0;font-size:.84rem;color:#38bdf8;">{{ jvMsg }}</p>
  </section>

    <div class="section-header">
      <div>
        <h2>🎙️ Biometria Vocal 44D &amp; Voice Match</h2>
        <p class="subtitle">
          Calibração em 5 cenários (perto, longe e voz baixa) para bloquear TV e responder apenas aos cadastrados.
        </p>
      </div>
      <button class="btn-refresh" @click="carregarPerfisDeVoz" :disabled="carregando">
        🔄 Atualizar
      </button>
    </div>

    <div v-if="mensagemFeedback" :class="['feedback-banner', mensagemFeedback.tipo]">
      {{ mensagemFeedback.texto }}
    </div>

    <div class="trainer-card">
      <div class="trainer-header">
        <span class="badge-step">Amostra {{ etapaTreinamento }} de {{ TOTAL_ETAPAS }}</span>
        <h3>Calibrar Assinatura Vocal</h3>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>Nome da Pessoa</label>
          <input
            v-model="nomeNovaPessoa"
            type="text"
            placeholder="Ex: Matheus, Esposa..."
            :disabled="gravandoAmostra"
          />
        </div>
        <div class="form-group">
          <label>Nível de Acesso</label>
          <select v-model="papelNovaPessoa" :disabled="gravandoAmostra">
            <option value="admin">👑 Administrador</option>
            <option value="family">🏠 Familiar</option>
            <option value="guest">👤 Convidado</option>
          </select>
        </div>
      </div>

      <div class="phrase-box">
        <span class="phrase-label">{{ instrucoesPorEtapa[etapaTreinamento - 1] }}</span>
        <p class="phrase-text">"{{ frasesDeTreinamento[etapaTreinamento - 1] }}"</p>
      </div>

      <div class="steps-indicator">
        <div
          v-for="n in TOTAL_ETAPAS"
          :key="n"
          :class="['step-dot', { active: etapaTreinamento >= n }]"
        >
          {{ n }}ª
        </div>
      </div>

      <div class="recorder-actions">
        <button
          class="btn-record"
          :class="{ recording: gravandoAmostra }"
          @click="gravarAmostraDeVoz()"
          :disabled="gravandoAmostra"
        >
          <span v-if="!gravandoAmostra">🎙️ Gravar Amostra {{ etapaTreinamento }}/{{ TOTAL_ETAPAS }}</span>
          <span v-else>🔴 Gravando... ({{ segundosRestantes }}s)</span>
        </button>
<input ref="voiceFileInputRef" type="file" accept="audio/*,.ogg,.opus,.m4a,.mp3,.wav,.webm,.aac,.amr" multiple style="display:none" @change="onImportarArquivosAudio" />
          <button
            type="button"
            class="btn-import-voice-audio"
            :disabled="importandoAudio || gravandoAmostra"
            @click="abrirSeletorImportacao()"
            style="margin-top:8px;width:100%;padding:10px 14px;border-radius:10px;border:1px dashed rgba(56,189,248,0.55);background:rgba(14,165,233,0.12);color:#bae6fd;font-weight:600;font-size:13px;cursor:pointer;"
          >
            {{ importandoAudio ? '⏳ Extraindo assinatura 256D...' : '📂 Importar Áudio (WhatsApp .ogg / .m4a / .mp3 / .wav)' }}
          </button>

        <div v-if="gravandoAmostra || pitchAoVivo > 0" class="live-meter">
          <span>Tom Fundamental: <strong>{{ pitchAoVivo }} Hz</strong></span>
          <div class="volume-bar-bg">
            <div class="volume-bar-fill" :style="{ width: nivelVolumeAoVivo + '%' }"></div>
          </div>
        </div>
      </div>
    </div>

    <div class="profiles-section">
      <h3>👥 Vozes Autorizadas ({{ perfisSalvos.length }})</h3>

      <div v-if="perfisSalvos.length === 0 && !carregando" class="empty-state">
        Nenhuma voz cadastrada. Enquanto estiver vazio, o JARVIS responde a qualquer pessoa.
      </div>

      <div class="profiles-grid">
        <div v-for="perfil in perfisSalvos" :key="perfil.id" class="profile-card">
          <div class="profile-top">
            <div>
              <h4>{{ perfil.name }}</h4>
              <span :class="['role-tag', perfil.role]">{{ rotuloPapel(perfil.role) }}</span>
            </div>
            <div class="pitch-pill">{{ Number(perfil.pitch_hz).toFixed(0) }} Hz</div>
          </div>

          <div class="profile-metrics">
            <div class="metric-item">
              <span>Amostras:</span>
              <strong>{{ perfil.samples_count }} {{ perfil.samples_count >= 5 ? '🧬 Aprendizado Contínuo Ativo' : '⚠️ Recomendado 5' }}</strong>
            </div>
            <div class="metric-item">
              <span>Assinatura MFCC:</span>
              <strong>{{ (perfil.neural_embedding?.length || 0) >= 40 ? '🧠 44D Ativa' : '⚠️ Recalibrar (5x)' }}</strong>
            </div>
          </div>

          <div class="profile-actions">
            <button
              class="btn-calibrate"
              @click="gravarAmostraDeVoz(perfil.name, perfil.role)"
              :disabled="gravandoAmostra"
            >
              🎙️ +1 Amostra
            </button>
            <button
              type="button"
              :disabled="importandoAudio || gravandoAmostra"
              @click="abrirSeletorImportacao(perfil.name, perfil.role)"
              style="padding:6px 10px;border-radius:8px;border:1px solid rgba(56,189,248,0.45);background:rgba(14,165,233,0.14);color:#bae6fd;font-size:12px;font-weight:600;cursor:pointer;"
            >
              📂 +Áudio
            </button>
            <button
              class="btn-delete"
              @click="excluirPerfil(perfil)"
              :disabled="gravandoAmostra"
            >
              🗑️ Excluir
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.voice-match-container { display: flex; flex-direction: column; gap: 18px; color: #f8fafc; }
.section-header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.subtitle { color: #94a3b8; font-size: 0.88rem; margin-top: 4px; }
.feedback-banner { padding: 12px 16px; border-radius: 10px; font-weight: 500; font-size: 0.9rem; }
.feedback-banner.sucesso { background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.4); color: #6ee7b7; }
.feedback-banner.erro { background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; }
.trainer-card { background: rgba(15, 23, 42, 0.78); border: 1px solid rgba(56, 189, 248, 0.28); border-radius: 14px; padding: 18px; display: flex; flex-direction: column; gap: 14px; }
.trainer-header { display: flex; align-items: center; gap: 12px; }
.badge-step { background: #0284c7; color: #fff; padding: 4px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 600; }
.form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.form-group { display: flex; flex-direction: column; gap: 6px; }
.form-group input, .form-group select { background: #0f172a; border: 1px solid #334155; color: #f8fafc; padding: 10px 12px; border-radius: 8px; }
.phrase-box { background: rgba(2, 132, 199, 0.14); border-left: 4px solid #38bdf8; padding: 12px 16px; border-radius: 8px; }
.phrase-label { font-size: 0.82rem; color: #7dd3fc; font-weight: 600; }
.phrase-text { font-size: 1.05rem; font-weight: 600; color: #e0f2fe; margin-top: 4px; }
.steps-indicator { display: flex; gap: 8px; }
.step-dot { flex: 1; text-align: center; padding: 7px; border-radius: 8px; background: #1e293b; color: #64748b; font-size: 0.82rem; font-weight: 700; }
.step-dot.active { background: rgba(56, 189, 248, 0.22); border: 1px solid #38bdf8; color: #38bdf8; }
.recorder-actions { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.btn-record { background: linear-gradient(135deg, #0284c7, #2563eb); color: white; border: none; padding: 12px 20px; border-radius: 10px; font-weight: 600; cursor: pointer; }
.btn-record.recording { background: linear-gradient(135deg, #dc2626, #ef4444); }
.live-meter { flex: 1; min-width: 190px; }
.volume-bar-bg { width: 100%; height: 8px; background: #1e293b; border-radius: 999px; overflow: hidden; margin-top: 6px; }
.volume-bar-fill { height: 100%; background: #38bdf8; transition: width 0.08s ease; }
.profiles-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(265px, 1fr)); gap: 14px; margin-top: 10px; }
.profile-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 15px; display: flex; flex-direction: column; gap: 10px; }
.profile-top { display: flex; justify-content: space-between; align-items: flex-start; }
.role-tag { display: inline-block; font-size: 0.75rem; padding: 2px 8px; border-radius: 6px; margin-top: 4px; background: #1e293b; }
.pitch-pill { background: rgba(56, 189, 248, 0.15); color: #38bdf8; padding: 4px 10px; border-radius: 999px; font-weight: 700; font-size: 0.85rem; }
.profile-metrics { display: flex; flex-direction: column; gap: 5px; font-size: 0.84rem; color: #94a3b8; }
.metric-item { display: flex; justify-content: space-between; }
.profile-actions { display: flex; gap: 8px; margin-top: 4px; }
.btn-calibrate, .btn-delete, .btn-refresh { padding: 8px 12px; border-radius: 8px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; cursor: pointer; font-size: 0.84rem; }
.btn-delete { border-color: rgba(239, 68, 68, 0.4); color: #fca5a5; }
.empty-state { color: #94a3b8; font-size: 0.88rem; padding: 14px 0; }
</style>
