<template>
  <section class="brain-unified-wrapper">
    <!-- FAIXA COMPACTA DO NÚCLEO FIXO (JARVIS) -->
    <div class="jarvis-core-strip" :class="{ open: expandido }" @click="expandido = !expandido">
      <div class="core-left">
        <div class="core-avatar">👑</div>
        <div class="core-info">
          <div class="core-title-row">
            <h2>{{ configuracoesCerebro.agent_name || 'JARVIS' }}</h2>
            <span class="core-pill fixed">NÚCLEO FIXO</span>
            <span class="core-pill online">● Orquestrador</span>
            <span v-if="configuracoesCerebro.saved_keys?.[configuracoesCerebro.provider]" class="core-pill vault">🔒 Cofre</span>
          </div>
          <div class="core-meta-row">
            <span>🧠 {{ String(configuracoesCerebro.provider || 'groq').toUpperCase() }} • <code>{{ configuracoesCerebro.model }}</code></span>
            <span>🌡️ {{ configuracoesCerebro.temperature }}</span>
            <span class="core-webhook-inline" @click.stop="copiarTexto(jarvisWebhookUrl, 'ingress')" :title="jarvisWebhookUrl">
              🪝 /api/v1/webhook/ingress <strong>{{ copiadoChave === 'ingress' ? '✅' : '📋' }}</strong>
            </span>
          </div>
        </div>
      </div>

      <div class="core-actions" @click.stop>
        <button type="button" @click="copiarTexto(jarvisWebhookUrl, 'ingress')" class="btn-webhook-sm">
          {{ copiadoChave === 'ingress' ? '✅ Webhook Copiado' : '🪝 Copiar Webhook' }}
        </button>
        <button type="button" @click="testarConexaoIA" :disabled="testandoIA" class="btn-test-sm">
          {{ testandoIA ? '⏳...' : '⚡ Testar IA' }}
        </button>
        <button type="button" @click="expandido = !expandido" class="btn-toggle-core">
          {{ expandido ? '▲ Recolher' : '⚙️ Configurar Núcleo' }}
        </button>
      </div>
    </div>

    <div v-if="!expandido && resultadoTesteIA" :class="['alert-box compact-alert', resultadoTesteIA.success ? 'alert-success' : 'alert-error']">
      {{ resultadoTesteIA.message }}
    </div>

    <!-- PAINEL EXPANSÍVEL DO CÉREBRO CENTRAL -->
    <div v-if="expandido" class="card brain-card">
      <!-- WEBHOOK DE ENTRADA DO ORQUESTRADOR -->
      <div class="core-webhook-box">
        <div class="core-webhook-head">
          <strong>🪝 Webhook de Entrada do Orquestrador (JARVIS)</strong>
          <span class="wh-method-pill">POST • Triagem IA + Memória</span>
        </div>
        <div class="wh-line">
          <span class="wh-lbl">Externo</span>
          <input type="text" readonly :value="jarvisWebhookUrl" @focus="($event.target as HTMLInputElement)?.select()" class="wh-input" />
          <button type="button" @click="copiarTexto(jarvisWebhookUrl, 'ingress')" class="btn-wh-copy">
            {{ copiadoChave === 'ingress' ? '✅ Copiado' : '📋 Copiar' }}
          </button>
        </div>
        <div class="wh-line">
          <span class="wh-lbl">Local VM</span>
          <input type="text" readonly :value="jarvisLocalWebhookUrl" @focus="($event.target as HTMLInputElement)?.select()" class="wh-input" />
          <button type="button" @click="copiarTexto(jarvisLocalWebhookUrl, 'ingress_local')" class="btn-wh-copy">
            {{ copiadoChave === 'ingress_local' ? '✅ Copiado' : '📋 Copiar' }}
          </button>
          <button type="button" @click="copiarTexto(jarvisWebhookPayload, 'ingress_json')" class="btn-secondary-sm">
            {{ copiadoChave === 'ingress_json' ? '✅ JSON Copiado' : '{ } Copiar JSON' }}
          </button>
        </div>
      </div>

      <div class="brain-toolbar">
        <span class="sync-meta">
          Catálogo LLM: <strong>{{ rotuloFonteGist }}</strong>
          <span v-if="ultimaSincronizacao"> ({{ formatarHora(ultimaSincronizacao) }})</span>
        </span>
        <button type="button" @click="carregarModelosHomologados(true)" :disabled="sincronizandoGist" class="btn-secondary-sm">
          {{ sincronizandoGist ? '⏳ Sincronizando...' : '🔄 Atualizar Modelos (GitHub Gist)' }}
        </button>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>Nome do Agente Líder</label>
          <input type="text" v-model="configuracoesCerebro.agent_name" class="input-field" placeholder="JARVIS" />
        </div>
        <div class="form-group">
          <label v-pre>URL Base Local ({{BASE_URL}} / {{SERVER_IP}})</label>
          <input type="text" v-model="configuracoesCerebro.server_base_url" class="input-field" placeholder="http://localhost:3333" />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>Provedor de IA Principal (Todas as LLMs)</label>
          <select v-model="configuracoesCerebro.provider" @change="aoMudarProvedorCerebro" class="input-field">
            <option v-for="p in provedoresDisponiveis" :key="p.value" :value="p.value">{{ p.label }}</option>
          </select>
        </div>

        <div class="form-group">
          <label>Modelo da LLM (Catálogo + Manual)</label>
          <select v-model="opcaoModeloSelecionado" @change="aoMudarModeloCerebro" class="input-field">
            <option v-for="mod in modelosDoProvedorAtual(configuracoesCerebro.provider)" :key="mod.value" :value="mod.value">
              {{ mod.label }}
            </option>
          </select>
        </div>
      </div>

      <div v-if="opcaoModeloSelecionado === 'CUSTOM_INPUT'" class="form-group custom-model-box">
        <label>✍️ ID exato do Modelo ({{ String(configuracoesCerebro.provider || '').toUpperCase() }})</label>
        <input
          type="text"
          v-model="modeloCustomizado"
          @input="configuracoesCerebro.model = modeloCustomizado.trim()"
          class="input-field"
          placeholder="Ex: llama-3.3-70b-versatile, gemini-2.5-flash, deepseek-chat, openai/gpt-oss-120b..."
        />
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>
            Chave de API ({{ String(configuracoesCerebro.provider || '').toUpperCase() }})
            <span class="saved-badge" v-if="configuracoesCerebro.saved_keys?.[configuracoesCerebro.provider]">🔒 Salva no Cofre</span>
          </label>
          <input
            type="password"
            v-model="configuracoesCerebro.api_key"
            @focus="limparMascaraAoFocar"
            class="input-field"
            placeholder="Cole a chave (gsk_..., AIza..., sk-..., sk-or-...)"
          />
        </div>
        <div class="form-group">
          <label>Base URL do Provedor (OpenAI-Compatible)</label>
          <input type="text" v-model="configuracoesCerebro.base_url" class="input-field" placeholder="https://api.groq.com/openai/v1" />
        </div>
        <div class="form-group" style="max-width: 130px;">
          <label>Temperatura ({{ configuracoesCerebro.temperature }})</label>
          <input type="number" step="0.1" min="0" max="1.5" v-model.number="configuracoesCerebro.temperature" class="input-field" />
        </div>
      </div>

      <div class="form-group">
        <label>System Prompt Permanente do {{ configuracoesCerebro.agent_name || 'JARVIS' }}</label>
        <textarea v-model="configuracoesCerebro.system_prompt" rows="5" class="input-field" placeholder="Instruções mestras de orquestração..."></textarea>
      </div>

      <div class="actions-row">
        <button type="button" @click="testarConexaoIA" :disabled="testandoIA" class="btn-test">
          {{ testandoIA ? '⏳ Validando...' : '⚡ Testar Conexão da IA' }}
        </button>
        <button type="button" @click="salvarConfiguracoesCerebro" :disabled="salvandoCerebro" class="btn-primary">
          {{ salvandoCerebro ? '⏳ Salvando...' : '💾 Salvar Configuração do JARVIS' }}
        </button>
      </div>

      <div v-if="resultadoTesteIA" :class="['alert-box', resultadoTesteIA.success ? 'alert-success' : 'alert-error']">
        {{ resultadoTesteIA.message }}
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';

const props = withDefaults(defineProps<{ modoCompacto?: boolean; expandidoInicial?: boolean }>(), {
  modoCompacto: true,
  expandidoInicial: false
});

const expandido = ref<boolean>(!props.modoCompacto || props.expandidoInicial);
watch(() => props.expandidoInicial, (val) => { if (val) expandido.value = true; });

const salvandoCerebro = ref(false);
const testandoConexao = ref(false);
const testandoIA = testandoConexao;
const resultadoTesteIA = ref<{ success: boolean; message: string } | null>(null);
const copiadoChave = ref('');

const ENDPOINTS_PADRAO: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1'
};

const ROTULOS_PROVEDORES: Record<string, string> = {
  groq: 'Groq (LPU Ultra-Rápido)',
  gemini: 'Google Gemini Oficial',
  openai: 'OpenAI Oficial (GPT / o3)',
  deepseek: 'DeepSeek Oficial (V3 / R1)',
  openrouter: 'OpenRouter (Claude, Llama, Free & Multi-Modelos)',
  ollama: 'Ollama (100% Local / Offline na VM)'
};

const CATALOGO_BASE: Record<string, Array<{ label: string; value: string }>> = {
  groq: [
    { label: 'GPT-OSS 20B (Ultra-Rápido)', value: 'openai/gpt-oss-20b' },
    { label: 'GPT-OSS 120B (Reasoning & Agentes)', value: 'openai/gpt-oss-120b' },
    { label: 'Llama 3.3 70B Versatile', value: 'llama-3.3-70b-versatile' },
    { label: 'Qwen 3.8 27B', value: 'qwen/qwen3.8-27b' },
    { label: '✍️ Inserir ID Manual da Groq', value: 'CUSTOM_INPUT' }
  ],
  gemini: [
    { label: 'Gemini 2.5 Flash (Recomendado)', value: 'gemini-2.5-flash' },
    { label: 'Gemini 2.5 Pro', value: 'gemini-2.5-pro' },
    { label: 'Gemini 2.0 Flash', value: 'gemini-2.0-flash' },
    { label: '✍️ Inserir ID Manual do Gemini', value: 'CUSTOM_INPUT' }
  ],
  openai: [
    { label: 'GPT-4o Mini', value: 'gpt-4o-mini' },
    { label: 'GPT-4o', value: 'gpt-4o' },
    { label: 'o3-mini (Reasoning)', value: 'o3-mini' },
    { label: '✍️ Inserir ID Manual da OpenAI', value: 'CUSTOM_INPUT' }
  ],
  deepseek: [
    { label: 'DeepSeek V3 (Chat)', value: 'deepseek-chat' },
    { label: 'DeepSeek R1 (Reasoner)', value: 'deepseek-reasoner' },
    { label: '✍️ Inserir ID Manual da DeepSeek', value: 'CUSTOM_INPUT' }
  ],
  openrouter: [
    { label: 'DeepSeek V3 Chat (:free)', value: 'deepseek/deepseek-chat:free' },
    { label: 'DeepSeek R1 (:free)', value: 'deepseek/deepseek-r1:free' },
    { label: 'Llama 3.3 70B Instruct (:free)', value: 'meta-llama/llama-3.3-70b-instruct:free' },
    { label: 'Auto-Router Gratuito OpenRouter', value: 'openrouter/free' },
    { label: '✍️ Inserir ID Manual do OpenRouter', value: 'CUSTOM_INPUT' }
  ],
  ollama: [
    { label: 'Qwen 2.5 3B (Local VM)', value: 'qwen2.5:3b' },
    { label: 'Llama 3.2 3B (Local VM)', value: 'llama3.2:3b' },
    { label: '✍️ Inserir ID Manual do Ollama', value: 'CUSTOM_INPUT' }
  ]
};

const modelosHomologados = ref<Record<string, Array<{ label: string; value: string }>>>({ ...CATALOGO_BASE });
const sincronizandoGist = ref(false);
const fonteGist = ref('local');
const ultimaSincronizacao = ref<string | null>(null);

const configuracoesCerebro = ref<any>({
  agent_name: 'JARVIS',
  provider: 'groq',
  model: 'openai/gpt-oss-20b',
  api_key: '',
  base_url: ENDPOINTS_PADRAO.groq,
  temperature: 0.2,
  server_base_url: 'http://localhost:3333',
  system_prompt: 'Você é o JARVIS, o Cérebro Central e Agente Líder permanente do sistema.',
  saved_keys: {}
});

const opcaoModeloSelecionado = ref('openai/gpt-oss-20b');
const modeloCustomizado = ref('');

const jarvisWebhookUrl = computed(() => {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://163.176.111.18';
  return `${origin}/api/v1/webhook/ingress`;
});
const jarvisLocalWebhookUrl = 'http://127.0.0.1:3333/api/v1/webhook/ingress';
const jarvisWebhookPayload = JSON.stringify(
  { identityToken: 'Matheus-Admin', sensorData: { source: 'webhook_externo', textPrompt: 'Descreva o comando ou dados recebidos aqui' } },
  null,
  2
);

const provedoresDisponiveis = computed(() => {
  const keys = new Set<string>([
    ...Object.keys(ROTULOS_PROVEDORES),
    ...Object.keys(modelosHomologados.value || {}),
    ...(configuracoesCerebro.value.provider ? [String(configuracoesCerebro.value.provider).toLowerCase()] : [])
  ]);
  return Array.from(keys).map((k) => ({
    value: k,
    label: ROTULOS_PROVEDORES[k] || `${k.toUpperCase()} (Provedor Gist / Custom)`
  }));
});

const rotuloFonteGist = computed(() => {
  if (fonteGist.value === 'github_gist') return 'GitHub Gist (Ao Vivo)';
  if (fonteGist.value === 'github_gist_cache') return 'GitHub Gist (Cache)';
  return 'Catálogo Local Homologado';
});

function modelosDoProvedorAtual(provedor: string) {
  const chave = (provedor || 'groq').toLowerCase();
  const lista = [...(modelosHomologados.value[chave] || CATALOGO_BASE[chave] || [])];
  if (!lista.some((m) => m.value === 'CUSTOM_INPUT')) {
    lista.push({ label: `✍️ Inserir ID Manual (${chave.toUpperCase()})`, value: 'CUSTOM_INPUT' });
  }
  return lista;
}

function sincronizarSelecaoModelo() {
  const lista = modelosDoProvedorAtual(configuracoesCerebro.value.provider);
  const atual = configuracoesCerebro.value.model;
  if (lista.some((m) => m.value === atual && m.value !== 'CUSTOM_INPUT')) {
    opcaoModeloSelecionado.value = atual;
    modeloCustomizado.value = '';
  } else {
    opcaoModeloSelecionado.value = 'CUSTOM_INPUT';
    modeloCustomizado.value = atual || '';
  }
}

function limparMascaraAoFocar() {
  if (configuracoesCerebro.value.api_key && /[•*]/.test(configuracoesCerebro.value.api_key)) {
    configuracoesCerebro.value.api_key = '';
  }
}

function aoMudarProvedorCerebro() {
  const prov = (configuracoesCerebro.value.provider || 'groq').toLowerCase();
  configuracoesCerebro.value.base_url = ENDPOINTS_PADRAO[prov] || configuracoesCerebro.value.base_url || ENDPOINTS_PADRAO.groq;
  configuracoesCerebro.value.api_key = configuracoesCerebro.value.saved_keys?.[prov] || '';
  const primeiro = modelosDoProvedorAtual(prov).find((m) => m.value !== 'CUSTOM_INPUT');
  if (primeiro) {
    configuracoesCerebro.value.model = primeiro.value;
    opcaoModeloSelecionado.value = primeiro.value;
    modeloCustomizado.value = '';
  } else {
    opcaoModeloSelecionado.value = 'CUSTOM_INPUT';
    modeloCustomizado.value = '';
  }
  resultadoTesteIA.value = null;
}

function aoMudarModeloCerebro() {
  if (opcaoModeloSelecionado.value && opcaoModeloSelecionado.value !== 'CUSTOM_INPUT') {
    configuracoesCerebro.value.model = opcaoModeloSelecionado.value;
  } else if (modeloCustomizado.value) {
    configuracoesCerebro.value.model = modeloCustomizado.value.trim();
  }
}

async function copiarTexto(texto: string, chave: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(texto);
    } else {
      const ta = document.createElement('textarea');
      ta.value = texto;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    copiadoChave.value = chave;
    setTimeout(() => { if (copiadoChave.value === chave) copiadoChave.value = ''; }, 2000);
  } catch {
    alert(texto);
  }
}

async function carregarModelosHomologados(forcarAtualizacao = false) {
  sincronizandoGist.value = true;
  try {
    const res = await fetch(`/api/v1/brain-config/models${forcarAtualizacao ? '?refresh=true' : ''}`);
    const data = await res.json();
    const novos = data.models || data.catalog;
    if (novos && typeof novos === 'object') {
      const mesclado: Record<string, Array<{ label: string; value: string }>> = { ...CATALOGO_BASE };
      for (const [k, arr] of Object.entries(novos)) {
        if (Array.isArray(arr) && arr.length > 0) {
          const base = mesclado[k.toLowerCase()] || [];
          const seen = new Set(arr.map((x: any) => x.value));
          mesclado[k.toLowerCase()] = [...(arr as any), ...base.filter((b) => !seen.has(b.value))];
        }
      }
      modelosHomologados.value = mesclado;
      fonteGist.value = data.source || 'github_gist';
      ultimaSincronizacao.value = data.syncedAt || new Date().toISOString();
    }
    if (data.endpoints) Object.assign(ENDPOINTS_PADRAO, data.endpoints);
    sincronizarSelecaoModelo();
  } catch (err) {
    console.warn('Aviso ao sincronizar modelos:', err);
  } finally {
    sincronizandoGist.value = false;
  }
}

async function buscarConfiguracoesCerebro() {
  try {
    const res = await fetch('/api/v1/brain-config');
    const json = await res.json();
    if (json.success && json.data) {
      configuracoesCerebro.value = { ...configuracoesCerebro.value, ...json.data, saved_keys: json.data.saved_keys || {} };
      if (configuracoesCerebro.value.system_prompt) {
        configuracoesCerebro.value.system_prompt = configuracoesCerebro.value.system_prompt.replace(/^"|"$/g, '').replace(/\\"/g, '"');
      }
      sincronizarSelecaoModelo();
    }
  } catch (err) {
    console.error('Erro ao buscar configuração do cérebro:', err);
  }
}

function resolverModeloFinal() {
  return opcaoModeloSelecionado.value === 'CUSTOM_INPUT'
    ? modeloCustomizado.value.trim() || configuracoesCerebro.value.model
    : opcaoModeloSelecionado.value;
}

async function testarConexaoIA() {
  testandoConexao.value = true;
  resultadoTesteIA.value = null;
  try {
    const res = await fetch('/api/v1/brain-config/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: configuracoesCerebro.value.provider || 'groq',
        model: resolverModeloFinal() || 'openai/gpt-oss-20b',
        api_key: configuracoesCerebro.value.api_key || '',
        base_url: configuracoesCerebro.value.base_url || '',
        temperature: Number(configuracoesCerebro.value.temperature ?? 0.2)
      })
    });
    const json = await res.json().catch(() => ({}));
    resultadoTesteIA.value = res.ok && json.success
      ? { success: true, message: '⚡ Conexão com a LLM validada com sucesso!' }
      : { success: false, message: `❌ Erro no teste: ${json.error || 'Falha na resposta da API'}` };
  } catch (err: any) {
    resultadoTesteIA.value = { success: false, message: `❌ Erro de rede: ${err.message}` };
  } finally {
    testandoConexao.value = false;
  }
}

async function salvarConfiguracoesCerebro() {
  salvandoCerebro.value = true;
  resultadoTesteIA.value = null;
  try {
    const res = await fetch('/api/v1/brain-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        agent_name: configuracoesCerebro.value.agent_name || 'JARVIS',
        provider: configuracoesCerebro.value.provider || 'groq',
        model: resolverModeloFinal() || 'openai/gpt-oss-20b',
        api_key: configuracoesCerebro.value.api_key || '',
        base_url: configuracoesCerebro.value.base_url || '',
        server_base_url: configuracoesCerebro.value.server_base_url || 'http://localhost:3333',
        temperature: Number(configuracoesCerebro.value.temperature ?? 0.2),
        system_prompt: (configuracoesCerebro.value.system_prompt || '').replace(/^"|"$/g, '').replace(/\\"/g, '"')
      })
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && (json.success || json.data)) {
      resultadoTesteIA.value = { success: true, message: '💾 Configurações do JARVIS salvas e aplicadas!' };
      await buscarConfiguracoesCerebro();
    } else {
      throw new Error(json.error || `HTTP ${res.status}`);
    }
  } catch (err: any) {
    resultadoTesteIA.value = { success: false, message: `❌ Erro ao salvar: ${err.message}` };
  } finally {
    salvandoCerebro.value = false;
  }
}

function formatarHora(iso: string) {
  try { return new Date(iso).toLocaleTimeString('pt-BR'); } catch { return iso; }
}

onMounted(async () => {
  await carregarModelosHomologados(false);
  await buscarConfiguracoesCerebro();
});
</script>

<style scoped>
.brain-unified-wrapper { display: flex; flex-direction: column; gap: 8px; }
.jarvis-core-strip { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 16px; background: linear-gradient(135deg, rgba(14,116,144,.25), rgba(15,23,42,.96)); border: 1px solid #0284c7; border-radius: 12px; cursor: pointer; }
.jarvis-core-strip:hover, .jarvis-core-strip.open { border-color: #38bdf8; }
.core-left { display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1; }
.core-avatar { width: 38px; height: 38px; border-radius: 10px; background: rgba(234,179,8,.14); border: 1px solid rgba(250,204,21,.45); display: flex; align-items: center; justify-content: center; font-size: 1.25rem; flex-shrink: 0; }
.core-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.core-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.core-title-row h2 { margin: 0; font-size: 1rem; color: #f8fafc; }
.core-pill { font-size: .67rem; font-weight: 700; padding: 2px 7px; border-radius: 999px; }
.core-pill.fixed { background: rgba(250,204,21,.16); color: #fde047; border: 1px solid rgba(250,204,21,.4); }
.core-pill.online { background: rgba(34,197,94,.15); color: #4ade80; border: 1px solid rgba(34,197,94,.35); }
.core-pill.vault { background: rgba(56,189,248,.15); color: #7dd3fc; }
.core-meta-row { display: flex; gap: 10px; flex-wrap: wrap; font-size: .75rem; color: #94a3b8; align-items: center; }
.core-meta-row code { color: #e0f2fe; }
.core-webhook-inline { background: rgba(2,132,199,.16); border: 1px solid rgba(56,189,248,.35); color: #7dd3fc; padding: 2px 7px; border-radius: 6px; font-family: monospace; font-size: .71rem; cursor: pointer; }
.core-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.btn-webhook-sm { background: #0c4a6e; color: #e0f2fe; border: 1px solid #0284c7; padding: 6px 10px; border-radius: 7px; font-size: .74rem; font-weight: 700; cursor: pointer; }
.btn-test-sm { background: rgba(16,185,129,.14); color: #34d399; border: 1px solid rgba(16,185,129,.55); padding: 6px 10px; border-radius: 7px; font-size: .74rem; font-weight: 700; cursor: pointer; }
.btn-toggle-core { background: #0284c7; color: #fff; border: none; padding: 6px 12px; border-radius: 7px; font-size: .74rem; font-weight: 700; cursor: pointer; }
.core-webhook-box { background: #020617; border: 1px solid #0284c7; border-radius: 10px; padding: 10px 12px; margin-bottom: 14px; display: flex; flex-direction: column; gap: 7px; }
.core-webhook-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: .8rem; color: #38bdf8; }
.wh-method-pill { font-size: .68rem; font-family: monospace; color: #7dd3fc; background: rgba(2,132,199,.2); padding: 2px 7px; border-radius: 999px; }
.wh-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.wh-lbl { font-size: .71rem; color: #94a3b8; font-weight: 700; min-width: 56px; }
.wh-input { flex: 1; min-width: 180px; padding: 6px 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #e2e8f0; font-family: monospace; font-size: .74rem; }
.btn-wh-copy { background: #0284c7; color: #fff; border: none; padding: 6px 10px; border-radius: 6px; font-size: .72rem; font-weight: 700; cursor: pointer; white-space: nowrap; }
.brain-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid #1e293b; }
.sync-meta { color: #94a3b8; font-size: .75rem; }
.card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 16px; }
.form-group { margin-bottom: 12px; display: flex; flex-direction: column; gap: 5px; flex: 1; }
.form-row { display: flex; gap: 12px; flex-wrap: wrap; }
.form-group label { font-size: .76rem; color: #cbd5e1; font-weight: 600; }
.input-field { width: 100%; padding: 8px 10px; background: #020617; border: 1px solid #334155; border-radius: 8px; color: #f8fafc; font-size: .82rem; }
.saved-badge { display: inline-block; margin-left: 6px; padding: 2px 6px; border-radius: 4px; font-size: .66rem; background: rgba(34,197,94,.2); color: #4ade80; }
.custom-model-box { background: rgba(56,189,248,.08); border: 1px dashed #38bdf8; border-radius: 8px; padding: 10px; }
.actions-row { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; }
.btn-primary { background: #0284c7; color: #fff; border: none; padding: 8px 16px; border-radius: 8px; cursor: pointer; font-weight: bold; font-size: .82rem; }
.btn-test { background: rgba(16,185,129,.15); color: #34d399; border: 1px solid #10b981; padding: 8px 14px; border-radius: 8px; cursor: pointer; font-weight: bold; font-size: .82rem; }
.btn-secondary-sm { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; padding: 6px 10px; border-radius: 6px; cursor: pointer; font-size: .72rem; font-weight: 600; }
.alert-box { padding: 9px 12px; border-radius: 6px; margin-top: 10px; font-size: .8rem; }
.compact-alert { margin-top: 0; }
.alert-success { background: rgba(34,197,94,.15); color: #4ade80; border: 1px solid #22c55e; }
.alert-error { background: rgba(239,68,68,.15); color: #f87171; border: 1px solid #ef4444; }
@media (max-width: 768px) { .jarvis-core-strip { flex-direction: column; align-items: flex-start; } .core-actions { width: 100%; justify-content: flex-end; } .form-row { flex-direction: column; gap: 0; } }
</style>
