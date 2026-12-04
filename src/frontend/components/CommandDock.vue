<template>
  <footer class="command-dock-wrapper">
    <button type="button" class="hud-status-badge" :class="{ awake: isJarvisAwake, speaking: isJarvisSpeaking, processing: isProcessing }" @click="$emit('toggle-mic')">
      <span v-if="isJarvisSpeaking || isJarvisAwake" class="eq-bars"><i></i><i></i><i></i></span>
      <span v-else class="status-dot"></span>
      <span>{{ cleanStatusText }}</span>
    </button>
    <div class="command-dock">
      <div class="dock-controls">
        <button type="button" @click="$emit('toggle-mic')" class="dock-icon-btn" :class="{ active: isJarvisAwake || isRecordingAudio }" title="Microfone">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><line x1="12" y1="19" x2="12" y2="22" /></svg>
        </button>
        <button type="button" @click="$emit('toggle-cam')" class="dock-icon-btn" :class="{ active: isCameraActive }" title="Câmara">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg>
        </button>
        <button type="button" @click="$emit('toggle-screen')" class="dock-icon-btn" :class="{ active: isScreenActive }" title="Partilhar Ecrã">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" /></svg>
        </button>
      </div>
      <div class="dock-input-wrapper">
        <textarea ref="textareaRef" :value="modelValue" @input="onInput" @keydown="handleKeydown" rows="1" placeholder="Comando ou diga 'Jarvis'..." class="dock-textarea"></textarea>
      </div>
      <button type="button" @click="$emit('send')" class="send-icon-btn" :class="{ busy: isProcessing }" :disabled="!modelValue.trim() && !isProcessing" :title="isProcessing ? 'Cancelar' : 'Enviar'">
        <svg v-if="!isProcessing" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
        <span v-else class="spin-ring"></span>
      </button>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { ref, computed, nextTick } from 'vue';
const props = defineProps<{ modelValue: string; isProcessing: boolean; isJarvisAwake: boolean; isJarvisSpeaking: boolean; isRecordingAudio: boolean; isCameraActive: boolean; isScreenActive: boolean; voiceStatusText: string; }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void; (e: 'toggle-mic'): void; (e: 'toggle-cam'): void; (e: 'toggle-screen'): void; (e: 'send'): void; }>();
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const cleanStatusText = computed(() => String(props.voiceStatusText || 'Vigília ativa: diga "Jarvis"').replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\s]+/gu, '').trim() || 'Pronto');
function autoResize() { nextTick(() => { const el = textareaRef.value; if (!el) return; el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 110)}px`; }); }
function onInput(e: Event) { emit('update:modelValue', (e.target as HTMLTextAreaElement).value); autoResize(); }
function handleKeydown(e: KeyboardEvent) { if (e.key === 'Enter' && !e.shiftKey) { const isMobile = window.innerWidth < 768 || 'ontouchstart' in window; if (!isMobile) { e.preventDefault(); emit('send'); } } }
defineExpose({ resetHeight: () => { if (textareaRef.value) textareaRef.value.style.height = 'auto'; } });
</script>

<style scoped>
.command-dock-wrapper { position: fixed; bottom: max(env(safe-area-inset-bottom, 12px), 12px); left: 0; right: 0; z-index: 50; display: flex; flex-direction: column; align-items: center; padding: 0 12px; pointer-events: none; }
.hud-status-badge { display: inline-flex; align-items: center; gap: 7px; background: rgba(6, 11, 22, 0.72); border: 1px solid rgba(148, 163, 184, 0.16); padding: 4px 12px; border-radius: 999px; font-size: 10.5px; letter-spacing: 0.02em; color: #94a3b8; margin-bottom: 8px; cursor: pointer; pointer-events: auto; backdrop-filter: blur(14px); max-width: 90%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: all 0.25s ease; }
.hud-status-badge.awake { border-color: rgba(125, 211, 252, 0.45); color: #e0f2fe; }
.hud-status-badge.speaking { border-color: rgba(45, 212, 191, 0.5); color: #ccfbf1; }
.hud-status-badge.processing { border-color: rgba(245, 158, 11, 0.5); color: #fef3c7; }
.status-dot { width: 6px; height: 6px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 8px rgba(56, 189, 248, 0.7); }
.eq-bars { display: inline-flex; align-items: flex-end; gap: 2px; height: 10px; }
.eq-bars i { display: block; width: 2px; height: 4px; border-radius: 2px; background: #38bdf8; animation: eqPulse 0.7s ease-in-out infinite alternate; }
.eq-bars i:nth-child(2) { animation-delay: 0.18s; }
.eq-bars i:nth-child(3) { animation-delay: 0.36s; }
@keyframes eqPulse { from { height: 3px; opacity: 0.55; } to { height: 10px; opacity: 1; } }
.command-dock { pointer-events: auto; width: min(560px, 100%); display: flex; align-items: flex-end; gap: 8px; background: rgba(7, 12, 24, 0.78); border: 1px solid rgba(148, 163, 184, 0.18); border-top-color: rgba(226, 232, 240, 0.22); border-radius: 22px; padding: 6px 8px; box-shadow: 0 18px 40px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.05); backdrop-filter: blur(22px); box-sizing: border-box; }
.dock-controls { display: flex; gap: 4px; align-items: center; margin-bottom: 1px; }
.dock-icon-btn { width: 32px; height: 32px; border-radius: 12px; background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(148, 163, 184, 0.14); color: #94a3b8; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: all 0.2s ease; flex-shrink: 0; }
.dock-icon-btn:hover { color: #f8fafc; border-color: rgba(56, 189, 248, 0.4); background: rgba(30, 41, 59, 0.8); }
.dock-icon-btn.active { color: #e0f2fe; background: rgba(14, 165, 233, 0.24); border-color: rgba(56, 189, 248, 0.65); box-shadow: 0 0 14px rgba(56, 189, 248, 0.28); }
.dock-input-wrapper { flex: 1; min-width: 0; display: flex; align-items: center; }
.dock-textarea { width: 100%; background: transparent; border: none; outline: none; resize: none; color: #f1f5f9; font-size: 13px; line-height: 1.45; padding: 6px 4px; max-height: 110px; font-family: inherit; }
.dock-textarea::placeholder { color: #64748b; }
.send-icon-btn { width: 34px; height: 34px; border-radius: 14px; border: none; flex-shrink: 0; background: linear-gradient(135deg, #38bdf8, #0284c7); color: #031525; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: all 0.2s ease; box-shadow: 0 4px 14px rgba(56, 189, 248, 0.3); }
.send-icon-btn:disabled { opacity: 0.32; cursor: default; box-shadow: none; background: rgba(51, 65, 85, 0.7); color: #94a3b8; }
.spin-ring { width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(3, 21, 37, 0.25); border-top-color: #031525; animation: sp 0.75s linear infinite; }
@keyframes sp { to { transform: rotate(360deg); } }
</style>
