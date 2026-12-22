import { createApp } from 'vue';
import SettingsApp from './SettingsApp.vue';

const origFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith('/api/')) {
    const tok =
      localStorage.getItem('jarvis_auth_jwt_token') ||
      localStorage.getItem('jarvis_jwt_token') ||
      localStorage.getItem('jarvis_token') ||
      localStorage.getItem('token') ||
      localStorage.getItem('jarvis_paired_device_token') ||
      '';
    const headers = new Headers(init?.headers || {});
    if (tok && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${tok}`);
    }
    const res = await origFetch(input, { ...init, headers });
    if (res.status === 401 && !url.includes('/auth/')) {
      alert('Sua sessão expirou após a atualização de segurança. Faça login na tela inicial e volte em Configurações.');
      window.location.href = '/';
    }
    return res;
  }
  return origFetch(input, init);
};

createApp(SettingsApp).mount('#app');


// Trava automática anti-interrupção: silencia PC/Celular/TV sempre que o painel abrir o microfone para gravação
if (typeof window !== 'undefined' && navigator.mediaDevices?.getUserMedia && !(window as any).__jarvisRecordingLockHook) {
  (window as any).__jarvisRecordingLockHook = true;
  const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const notifyLock = (active: boolean) => {
    const until = active ? Date.now() + 25000 : 0;
    try { localStorage.setItem('jarvis_recording_lock_until', String(until)); } catch {}
    try {
      const bc = new BroadcastChannel('jarvis_audio_bus');
      bc.postMessage({ type: active ? 'recording_start' : 'recording_stop', until });
      bc.close();
    } catch {}
    try {
      const jwt = localStorage.getItem('jarvis_auth_jwt_token') || localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('token') || '';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (jwt) headers['Authorization'] = `Bearer ${jwt}`;
      fetch('/api/v1/voice-profiles/recording-lock', {
        method: 'POST',
        headers,
        body: JSON.stringify({ active, durationMs: 25000 })
      }).catch(() => {});
    } catch {}
  };
  navigator.mediaDevices.getUserMedia = async (constraints: MediaStreamConstraints) => {
    const hasAudio = Boolean(constraints && constraints.audio);
    if (hasAudio) notifyLock(true);
    try {
      const stream = await origGum(constraints);
      if (hasAudio) {
        const renew = setInterval(() => notifyLock(true), 12000);
        const release = () => { clearInterval(renew); notifyLock(false); };
        stream.getAudioTracks().forEach((tr) => {
          const origStop = tr.stop.bind(tr);
          tr.stop = () => { origStop(); release(); };
          tr.addEventListener('ended', release, { once: true });
        });
      }
      return stream;
    } catch (err) {
      if (hasAudio) notifyLock(false);
      throw err;
    }
  };
}
