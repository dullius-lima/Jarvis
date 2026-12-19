<template>
  <section class="tab-section conn-compact-page">
    <!-- BARRA DE BUSCA, FILTROS E AÇÕES -->
    <div class="conn-toolbar-card">
      <div class="conn-toolbar-top">
        <div class="conn-title-wrap">
          <h1>🔌 Cofre de Conexões Externas, E-mail, Mensageria &amp; IoT</h1>
          <span class="conn-counter">{{ conexoesFiltradas.length }} de {{ listaConexoes.length }}</span>
        </div>
        <div class="conn-toolbar-actions">
          <div class="view-toggle">
            <button type="button" :class="['view-btn', { active: modoVisualizacao === 'lista' }]" @click="definirModo('lista')">☰ Lista</button>
            <button type="button" :class="['view-btn', { active: modoVisualizacao === 'cards' }]" @click="definirModo('cards')">⊞ Cards</button>
          </div>
          <button type="button" @click="abrirModalNovaConexao" class="btn-primary btn-sm">➕ Nova Conexão Externa</button>
        </div>
      </div>

      <div class="conn-search-row">
        <div class="search-box">
          <span class="search-icon">🔍</span>
          <input v-model="buscaConexao" type="text" class="search-input" placeholder="Buscar por nome, chave, categoria, URL ou descrição..." />
          <button v-if="buscaConexao" type="button" class="clear-search" @click="buscaConexao = ''">✕</button>
        </div>

        <div class="filter-pills">
          <button type="button" :class="['filter-pill', { active: filtroConexao === 'todos' }]" @click="filtroConexao = 'todos'">Todos ({{ contagens.todos }})</button>
          <button type="button" :class="['filter-pill', { active: filtroConexao === 'ativas' }]" @click="filtroConexao = 'ativas'">🟢 Ativas ({{ contagens.ativas }})</button>
          <button v-if="contagens.inativas > 0" type="button" :class="['filter-pill', { active: filtroConexao === 'inativas' }]" @click="filtroConexao = 'inativas'">⏸️ Inativas ({{ contagens.inativas }})</button>
          <button v-if="contagens.mcp > 0" type="button" :class="['filter-pill', { active: filtroConexao === 'mcp' }]" @click="filtroConexao = 'mcp'">🧩 MCP ({{ contagens.mcp }})</button>
          <button v-if="contagens.iot > 0" type="button" :class="['filter-pill', { active: filtroConexao === 'iot' }]" @click="filtroConexao = 'iot'">🏠 IoT &amp; Câmeras ({{ contagens.iot }})</button>
          <button v-if="contagens.apis > 0" type="button" :class="['filter-pill', { active: filtroConexao === 'apis' }]" @click="filtroConexao = 'apis'">🌐 APIs &amp; Mensageria ({{ contagens.apis }})</button>
        </div>
      </div>
    </div>

    <div v-if="conexoesFiltradas.length === 0" class="empty-state">
      Nenhuma conexão encontrada para o filtro atual.
    </div>

    <!-- MODO 1: LISTA COMPACTA (PADRÃO) -->
    <div v-else-if="modoVisualizacao === 'lista'" class="conn-list">
      <div
        v-for="conn in conexoesFiltradas"
        :key="conn.provider_key"
        :class="['conn-row', { inactive: !conn.is_enabled, expanded: expandidaKey === conn.provider_key }]"
      >
        <div class="conn-row-main" @click="toggleExpandir(conn.provider_key)">
          <div class="conn-identity">
            <button
              type="button"
              @click.stop="alternarStatusConexao(conn)"
              :disabled="salvandoKey === conn.provider_key"
              :class="['status-dot-btn', conn.is_enabled ? 'online' : 'offline']"
              :title="conn.is_enabled ? 'Ativa — clique para desativar' : 'Inativa — clique para ativar'"
            ></button>
            <span class="conn-icon">{{ conn.icon || '🔌' }}</span>
            <div class="conn-names">
              <div class="conn-name-line">
                <strong>{{ conn.name }}</strong>
                <span class="cat-badge">{{ conn.category || 'Conector' }}</span>
                <span class="method-badge">{{ (conn.http_method || 'GET').toUpperCase() }}</span>
              </div>
              <div class="conn-sub-line">
                <code class="slug-code">{{ conn.provider_key }}</code>
                <span v-if="conn.endpoint_url" class="url-preview" :title="conn.endpoint_url">🔗 {{ conn.endpoint_url }}</span>
              </div>
            </div>
          </div>

          <div class="conn-actions" @click.stop>
            <button
              type="button"
              @click="alternarStatusConexao(conn)"
              :disabled="salvandoKey === conn.provider_key"
              :class="['btn-status-toggle', conn.is_enabled ? 'on' : 'off']"
            >
              {{ salvandoKey === conn.provider_key ? '⏳' : (conn.is_enabled ? '🟢 Ativo' : '⏸️ Inativo') }}
            </button>
            <button type="button" @click="testarConexaoExistente(conn)" class="btn-xs-test">⚡ Testar</button>
            <button type="button" @click="toggleExpandir(conn.provider_key)" class="btn-xs-secondary">
              {{ expandidaKey === conn.provider_key ? '▲ Fechar' : '✏️ Editar' }}
            </button>
            <button type="button" @click="excluirConexaoDoCofre(conn.provider_key, conn.name)" class="btn-xs-danger" title="Excluir Conexão">🗑️</button>
          </div>
        </div>

        <!-- FEEDBACK VISÍVEL MESMO RECOLHIDO -->
        <div
          v-if="feedbackConexoes[conn.provider_key]"
          :class="['conn-feedback-strip', feedbackConexoes[conn.provider_key].includes('🔴') ? 'err' : 'ok']"
        >
          {{ feedbackConexoes[conn.provider_key] }}
        </div>

        <!-- EDITOR EXPANSÍVEL SOB DEMANDA (100% DOS CAMPOS ORIGINAIS) -->
        <div v-if="expandidaKey === conn.provider_key" class="conn-editor-body">
          <div class="form-group">
            <label class="lbl-blue">Descrição (Quando o Subagente deve usar esta Tool)</label>
            <textarea
              v-model="conn.description"
              rows="2"
              class="input-field"
              placeholder="Descreva exatamente quando e para que o subagente deve acionar esta tool..."
            ></textarea>
          </div>

          <div class="editor-grid">
            <div class="form-group">
              <label>API Key / Token de Acesso</label>
              <div class="secret-wrap">
                <input
                  :type="mostrarChave[conn.provider_key] ? 'text' : 'password'"
                  v-model="conn.api_key"
                  class="input-field"
                  placeholder="Token ou Chave..."
                />
                <button type="button" class="btn-xs-secondary" @click="mostrarChave[conn.provider_key] = !mostrarChave[conn.provider_key]">
                  {{ mostrarChave[conn.provider_key] ? '🙈' : '👁️' }}
                </button>
              </div>
            </div>

            <div class="form-group">
              <label v-pre>Endpoint / URL (Aceita {{BASE_URL}}, {{query}})</label>
              <input type="text" v-model="conn.endpoint_url" class="input-field" placeholder="https://..." />
            </div>

            <div class="form-group method-col">
              <label>Método HTTP</label>
              <select
                :value="(conn.http_method || 'GET').toUpperCase()"
                @change="atualizarMetodoHttpConector(conn, $event)"
                class="input-field mono"
              >
                <option value="GET">GET (Consultar / Listar)</option>
                <option value="POST">POST (Criar / Webhook)</option>
                <option value="PUT">PUT (Atualizar Completo)</option>
                <option value="PATCH">PATCH (Atualizar Parcial)</option>
                <option value="DELETE">DELETE (Remover)</option>
              </select>
            </div>
          </div>

          <div class="editor-footer">
            <button type="button" @click="testarConexaoExistente(conn)" class="btn-test">⚡ Testar Conexão</button>
            <button type="button" @click="salvarConexaoExterna(conn)" :disabled="salvandoKey === conn.provider_key" class="btn-primary">
              {{ salvandoKey === conn.provider_key ? '⏳ Salvando...' : '💾 Salvar Alterações' }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- MODO 2: CARDS COMPACTOS -->
    <div v-else class="conn-cards-grid">
      <div v-for="conn in conexoesFiltradas" :key="conn.provider_key" :class="['conn-card', { inactive: !conn.is_enabled }]">
        <div class="conn-card-head">
          <div style="min-width:0;">
            <span class="cat-badge">{{ conn.category || 'Conector' }}</span>
            <span class="method-badge" style="margin-left:5px;">{{ (conn.http_method || 'GET').toUpperCase() }}</span>
            <h3 :title="conn.name">{{ conn.icon || '🔌' }} {{ conn.name }}</h3>
            <code class="slug-code">{{ conn.provider_key }}</code>
          </div>
          <button
            type="button"
            @click="alternarStatusConexao(conn)"
            :disabled="salvandoKey === conn.provider_key"
            :class="['btn-status-toggle', conn.is_enabled ? 'on' : 'off']"
          >
            {{ conn.is_enabled ? '🟢 Ativo' : '⏸️ Off' }}
          </button>
        </div>

        <p class="card-desc" :title="conn.description">{{ conn.description || 'Sem descrição.' }}</p>
        <div v-if="conn.endpoint_url" class="card-url" :title="conn.endpoint_url">{{ conn.endpoint_url }}</div>

        <div
          v-if="feedbackConexoes[conn.provider_key]"
          :class="['conn-feedback-strip', feedbackConexoes[conn.provider_key].includes('🔴') ? 'err' : 'ok']"
        >
          {{ feedbackConexoes[conn.provider_key] }}
        </div>

        <div class="card-actions">
          <button type="button" @click="testarConexaoExistente(conn)" class="btn-xs-test" style="flex:1;">⚡ Testar</button>
          <button type="button" @click="definirModo('lista'); expandidaKey = conn.provider_key" class="btn-xs-secondary" style="flex:1;">✏️ Editar</button>
          <button type="button" @click="excluirConexaoDoCofre(conn.provider_key, conn.name)" class="btn-xs-danger">🗑️</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';

const listaConexoes = ref<any[]>([]);
const feedbackConexoes = ref<Record<string, string>>({});
const mostrarChave = ref<Record<string, boolean>>({});
const buscaConexao = ref('');
const filtroConexao = ref<'todos' | 'ativas' | 'inativas' | 'mcp' | 'iot' | 'apis'>('todos');
const modoVisualizacao = ref<'lista' | 'cards'>(
  typeof localStorage !== 'undefined' && localStorage.getItem('jarvis_conn_view') === 'cards' ? 'cards' : 'lista'
);
const expandidaKey = ref<string | null>(null);
const salvandoKey = ref('');

function definirModo(modo: 'lista' | 'cards') {
  modoVisualizacao.value = modo;
  try { localStorage.setItem('jarvis_conn_view', modo); } catch {}
}

function toggleExpandir(key: string) {
  expandidaKey.value = expandidaKey.value === key ? null : key;
}

function norm(s: string) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function classificarTipo(c: any): 'mcp' | 'iot' | 'apis' {
  const txt = norm(`${c.category} ${c.name} ${c.provider_key} ${c.endpoint_url}`);
  if (txt.includes('mcp')) return 'mcp';
  if (/(camera|alexa|google|home_assistant|iot|perimetro|sensor|tv_|galaxy|wearos|localizacao|device_geo|dispositivo)/.test(txt)) {
    return 'iot';
  }
  return 'apis';
}

const contagens = computed(() => {
  const all = listaConexoes.value || [];
  const res = { todos: all.length, ativas: 0, inativas: 0, mcp: 0, iot: 0, apis: 0 };
  for (const c of all) {
    if (c.is_enabled) res.ativas++; else res.inativas++;
    res[classificarTipo(c)]++;
  }
  return res;
});

const conexoesFiltradas = computed(() => {
  const q = norm(buscaConexao.value.trim());
  return [...(listaConexoes.value || [])]
    .filter((c) => {
      if (filtroConexao.value === 'ativas' && !c.is_enabled) return false;
      if (filtroConexao.value === 'inativas' && c.is_enabled) return false;
      if (['mcp', 'iot', 'apis'].includes(filtroConexao.value) && classificarTipo(c) !== filtroConexao.value) return false;
      if (!q) return true;
      return norm(`${c.name} ${c.provider_key} ${c.category} ${c.endpoint_url} ${c.description}`).includes(q);
    })
    .sort((a, b) => {
      const aOff = a.is_enabled ? 0 : 1;
      const bOff = b.is_enabled ? 0 : 1;
      return aOff !== bOff ? aOff - bOff : String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR');
    });
});

function abrirModalNovaConexao() {
  const nome = prompt('Nome da nova Conexão Externa (ex: Brapi B3, Home Assistant):');
  if (!nome || !nome.trim()) return;
  const chave = nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const novaConn = {
    provider_key: chave,
    name: nome.trim(),
    category: 'Custom API',
    icon: '🔌',
    description: `Conexão externa ${nome.trim()}`,
    is_enabled: true,
    http_method: 'GET',
    api_key: '',
    endpoint_url: ''
  };
  expandidaKey.value = chave;
  salvarConexaoExterna(novaConn);
}

async function buscarConexoesExternas() {
  try {
    const res = await fetch('/api/v1/connectors');
    const json = await res.json();
    if (json.success && Array.isArray(json.data)) {
      listaConexoes.value = json.data.map((row: any) => {
        const cfg = row.config || {};
        return {
          provider_key: row.provider_key,
          name: row.name,
          category: row.category || 'Custom Tool',
          icon: row.icon || '🔌',
          description: row.description || cfg.description || '',
          is_enabled: Boolean(row.is_enabled),
          http_method: String(row.http_method || cfg.http_method || 'GET').toUpperCase(),
          api_key: row.api_key || cfg.api_key || cfg.auth_token || '',
          endpoint_url: row.endpoint_url || cfg.endpoint_url || '',
          config: cfg
        };
      });
    }
  } catch {}
}

async function alternarStatusConexao(conn: any) {
  if (!conn?.provider_key || salvandoKey.value) return;
  conn.is_enabled = !conn.is_enabled;
  await salvarConexaoExterna(conn, true);
}

async function salvarConexaoExterna(conn: any, isQuickToggle = false) {
  salvandoKey.value = conn.provider_key;
  try {
    const methodHttp = String(conn.http_method || conn.config?.http_method || 'GET').toUpperCase();
    const payload = {
      provider_key: conn.provider_key,
      name: conn.name,
      category: conn.category || 'Connector',
      icon: conn.icon || '🔌',
      description: conn.description || '',
      is_enabled: Boolean(conn.is_enabled),
      http_method: methodHttp,
      config: {
        ...(conn.config && typeof conn.config === 'object' ? conn.config : {}),
        api_key: conn.api_key || '',
        endpoint_url: conn.endpoint_url || '',
        auth_token: conn.api_key || '',
        description: conn.description || '',
        http_method: methodHttp
      }
    };

    let res = await fetch('/api/v1/connectors', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok && res.status === 404) {
      res = await fetch('/api/v1/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    feedbackConexoes.value[conn.provider_key] = isQuickToggle
      ? (conn.is_enabled ? '🟢 Conexão ativada!' : '⏸️ Conexão desativada!')
      : '💾 Conexão salva com sucesso!';
    setTimeout(() => { delete feedbackConexoes.value[conn.provider_key]; }, 3000);

    if (!isQuickToggle) await buscarConexoesExternas();
  } catch (err: any) {
    if (isQuickToggle) conn.is_enabled = !conn.is_enabled;
    feedbackConexoes.value[conn.provider_key] = `🔴 Erro ao salvar: ${err.message}`;
  } finally {
    salvandoKey.value = '';
  }
}

async function testarConexaoExistente(conn: any) {
  feedbackConexoes.value[conn.provider_key] = '⏳ Testando conexão...';
  try {
    const res = await fetch('/api/v1/connectors/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_key: conn.provider_key,
        testQuery: 'PETR4',
        config: {
          endpoint_url: conn.endpoint_url,
          api_key: conn.api_key,
          auth_token: conn.api_key,
          http_method: conn.http_method || 'GET'
        }
      })
    });
    const json = await res.json();
    feedbackConexoes.value[conn.provider_key] = json.success
      ? `🟢 ${json.message || 'Conexão validada!'}`
      : `🔴 ${json.error || 'Falha no teste.'}`;
  } catch (err: any) {
    feedbackConexoes.value[conn.provider_key] = `🔴 Erro: ${err.message}`;
  }
}

async function excluirConexaoDoCofre(chaveProvedor: string, nome?: string) {
  if (!confirm(`Deseja realmente EXCLUIR a conexão "${nome || chaveProvedor}" permanentemente?`)) return;
  try {
    const res = await fetch(`/api/v1/connectors/${encodeURIComponent(chaveProvedor)}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      listaConexoes.value = listaConexoes.value.filter((c) => c.provider_key.toLowerCase() !== chaveProvedor.toLowerCase());
      if (expandidaKey.value === chaveProvedor) expandidaKey.value = null;
    } else {
      alert(`Erro: ${json.error || 'Falha ao excluir conexão'}`);
    }
  } catch (err: any) {
    alert(`Erro de comunicação: ${err.message}`);
  }
}

function atualizarMetodoHttpConector(item: any, ev: Event) {
  if (!item) return;
  const el = ev?.target as HTMLSelectElement | null;
  const method = (el?.value || 'GET').toUpperCase();
  item.http_method = method;
  if (item.config && typeof item.config === 'object') item.config.http_method = method;
}

onMounted(async () => { await buscarConexoesExternas(); });
</script>

<style scoped>
.conn-compact-page { display: flex; flex-direction: column; gap: 12px; max-width: 1480px; margin: 0 auto; }
.conn-toolbar-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.conn-toolbar-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.conn-title-wrap { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.conn-title-wrap h1 { margin: 0; font-size: 1.05rem; }
.conn-counter { font-size: .72rem; color: #94a3b8; background: #020617; border: 1px solid #1e293b; padding: 2px 8px; border-radius: 999px; }
.conn-toolbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.view-toggle { display: inline-flex; background: #020617; border: 1px solid #334155; border-radius: 8px; padding: 2px; }
.view-btn { background: transparent; color: #94a3b8; border: none; padding: 5px 10px; border-radius: 6px; font-size: .74rem; font-weight: 600; cursor: pointer; }
.view-btn.active { background: #1e293b; color: #38bdf8; }
.conn-search-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.search-box { position: relative; flex: 1; min-width: 220px; display: flex; align-items: center; }
.search-icon { position: absolute; left: 10px; font-size: .8rem; pointer-events: none; }
.search-input { width: 100%; padding: 8px 28px 8px 32px; background: #020617; border: 1px solid #334155; border-radius: 8px; color: #f8fafc; font-size: .82rem; }
.clear-search { position: absolute; right: 8px; background: none; border: none; color: #94a3b8; cursor: pointer; }
.filter-pills { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-pill { background: #020617; color: #cbd5e1; border: 1px solid #334155; padding: 5px 10px; border-radius: 999px; font-size: .72rem; font-weight: 600; cursor: pointer; }
.filter-pill.active { background: rgba(56,189,248,.16); border-color: #38bdf8; color: #38bdf8; }
.empty-state { text-align: center; padding: 24px; color: #64748b; background: #0f172a; border: 1px dashed #334155; border-radius: 10px; }
.conn-list { display: flex; flex-direction: column; gap: 6px; }
.conn-row { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; overflow: hidden; }
.conn-row.expanded { border-color: #0284c7; }
.conn-row.inactive { opacity: .62; }
.conn-row-main { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 9px 12px; cursor: pointer; flex-wrap: wrap; }
.conn-identity { display: flex; align-items: center; gap: 9px; min-width: 240px; flex: 1; }
.status-dot-btn { width: 13px; height: 13px; border-radius: 50%; border: 2px solid rgba(255,255,255,.22); padding: 0; cursor: pointer; flex-shrink: 0; }
.status-dot-btn.online { background: #22c55e; box-shadow: 0 0 8px rgba(34,197,94,.75); }
.status-dot-btn.offline { background: #64748b; }
.conn-icon { font-size: 1.15rem; flex-shrink: 0; }
.conn-names { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.conn-name-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: .88rem; color: #f8fafc; }
.conn-sub-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cat-badge { font-size: .64rem; padding: 1px 6px; border-radius: 4px; background: rgba(56,189,248,.14); color: #38bdf8; font-weight: 700; }
.method-badge { font-size: .62rem; padding: 1px 5px; border-radius: 4px; background: #020617; border: 1px solid #334155; color: #cbd5e1; font-family: monospace; font-weight: 700; }
.slug-code { font-size: .7rem; color: #64748b; }
.url-preview { font-size: .7rem; color: #7dd3fc; max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: monospace; }
.conn-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.btn-status-toggle { padding: 5px 9px; border-radius: 999px; font-size: .71rem; font-weight: 700; cursor: pointer; white-space: nowrap; }
.btn-status-toggle.on { background: rgba(34,197,94,.16); color: #4ade80; border: 1px solid rgba(34,197,94,.5); }
.btn-status-toggle.off { background: rgba(245,158,11,.14); color: #fbbf24; border: 1px solid rgba(245,158,11,.45); }
.btn-xs-test { background: rgba(16,185,129,.15); color: #34d399; border: 1px solid rgba(16,185,129,.55); padding: 5px 9px; border-radius: 6px; font-size: .72rem; font-weight: 700; cursor: pointer; }
.btn-xs-secondary { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; padding: 5px 9px; border-radius: 6px; font-size: .72rem; font-weight: 600; cursor: pointer; }
.btn-xs-danger { background: rgba(239,68,68,.12); color: #f87171; border: 1px solid rgba(239,68,68,.45); padding: 5px 8px; border-radius: 6px; font-size: .72rem; cursor: pointer; }
.conn-feedback-strip { padding: 6px 12px; font-size: .75rem; border-top: 1px solid #1e293b; }
.conn-feedback-strip.ok { background: rgba(34,197,94,.12); color: #4ade80; }
.conn-feedback-strip.err { background: rgba(239,68,68,.12); color: #f87171; }
.conn-editor-body { border-top: 1px solid #1e293b; background: rgba(2,6,23,.72); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.editor-grid { display: grid; grid-template-columns: 1fr 1.2fr 210px; gap: 10px; }
.form-group { display: flex; flex-direction: column; gap: 5px; }
.form-group label { font-size: .74rem; color: #cbd5e1; font-weight: 600; }
.lbl-blue { color: #38bdf8 !important; }
.input-field { width: 100%; padding: 8px 10px; background: #020617; border: 1px solid #334155; border-radius: 8px; color: #f8fafc; font-size: .8rem; }
.mono { font-family: monospace; }
.secret-wrap { display: flex; gap: 6px; }
.editor-footer { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.btn-primary { background: #0284c7; color: #fff; border: none; padding: 8px 14px; border-radius: 8px; cursor: pointer; font-weight: 700; font-size: .8rem; }
.btn-sm { padding: 7px 12px; font-size: .76rem; }
.btn-test { background: rgba(16,185,129,.15); color: #34d399; border: 1px solid #10b981; padding: 8px 14px; border-radius: 8px; cursor: pointer; font-weight: 700; font-size: .8rem; }
.conn-cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 10px; }
.conn-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.conn-card.inactive { opacity: .62; }
.conn-card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.conn-card-head h3 { margin: 4px 0 2px; font-size: .88rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-desc { margin: 0; font-size: .75rem; color: #94a3b8; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.1em; }
.card-url { font-size: .69rem; color: #7dd3fc; font-family: monospace; background: #020617; padding: 4px 7px; border-radius: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-actions { display: flex; gap: 6px; margin-top: auto; padding-top: 6px; border-top: 1px solid #1e293b; }
@media (max-width: 860px) { .editor-grid { grid-template-columns: 1fr; } .conn-row-main { flex-direction: column; align-items: flex-start; } .conn-actions { width: 100%; justify-content: flex-end; } }
</style>
