<template>
  <div style="display:flex;flex-direction:column;gap:14px;margin-top:12px;">
    <!-- CABEÇALHO E EXPORTAÇÃO -->
    <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;border-color:#0284c7;">
      <div>
        <h3 style="margin:0 0 4px 0;color:#38bdf8;">🎓 Dataset de Treinamento IA (SFT / DPO) & Cofre</h3>
        <p style="margin:0;color:#94a3b8;font-size:0.82rem;">
          Acúmulo automático de conversas curadas, correções DPO, arquivo frio e documentos limpos por categoria (dados sensíveis mascarados no export).
        </p>
      </div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
        <label style="display:flex;align-items:center;gap:6px;font-size:0.8rem;color:#cbd5e1;cursor:pointer;">
          <input type="checkbox" v-model="incluirOriginais" />
          Incluir PDFs/DOCX originais
        </label>
        <button @click="carregarDados" class="btn-secondary" :disabled="carregando">
          {{ carregando ? '⏳ Atualizando...' : '🔄 Atualizar' }}
        </button>
        <button @click="exportarDatasetZip" class="btn-primary" :disabled="exportando" style="background:#10b981;color:#022c22;">
          {{ exportando ? '⏳ Gerando ZIP...' : '📦 Exportar Dataset (.zip)' }}
        </button>
        <button @click="sincronizarGoogleDrive" class="btn-primary" :disabled="sincronizandoDrive" style="background:#0284c7;color:#fff;">
          {{ sincronizandoDrive ? '⏳ Enviando p/ Drive...' : '☁️ Enviar p/ Google Drive' }}
        </button>
      </div>
    </div>

    <div v-if="mensagemStatus" style="padding:10px 14px;border-radius:8px;background:#0f172a;border:1px solid #334155;font-size:0.82rem;color:#38bdf8;">
      {{ mensagemStatus }}
    </div>

    <!-- INDICADORES DO DATASET -->
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:10px;">
      <div class="kpi-box">
        <span class="kpi-label">💬 Pares SFT Treináveis</span>
        <strong class="kpi-val" style="color:#38bdf8;">{{ stats.sft_pairs_trainable }}</strong>
        <small class="kpi-sub">de {{ stats.sft_pairs_total }} turnos capturados</small>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">🎯 Pares DPO (Correções)</span>
        <strong class="kpi-val" style="color:#a78bfa;">{{ stats.dpo_pairs_ready }}</strong>
        <small class="kpi-sub">chosen vs. rejected</small>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">🧊 Arquivo Frio (Chat)</span>
        <strong class="kpi-val" style="color:#60a5fa;">{{ stats.chat_archive_messages }}</strong>
        <small class="kpi-sub">mensagens preservadas</small>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">⚖️ Lições de Conduta</span>
        <strong class="kpi-val" style="color:#fbbf24;">{{ stats.conduct_lessons_active }}</strong>
        <small class="kpi-sub">regras ativas p/ alinhamento</small>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">🕸️ Grafo Relacional</span>
        <strong class="kpi-val" style="color:#34d399;">{{ stats.knowledge_graph_nodes }} / {{ stats.knowledge_graph_edges }}</strong>
        <small class="kpi-sub">nós / arestas estruturadas</small>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">📁 Cofre & Blocos RAG</span>
        <strong class="kpi-val" style="color:#f472b6;">{{ stats.vault_files_count }} arq.</strong>
        <small class="kpi-sub">{{ stats.rag_chunks_total }} chunks no PostgreSQL</small>
      </div>
    </div>

    <!-- INDICADOR DO COFRE FÍSICO POR CATEGORIA -->
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        <div>
          <h4 style="margin:0 0 3px 0;color:#e2e8f0;">🗂️ Cofre Físico Organizado (<code>data/knowledge_vault/</code>)</h4>
          <p style="margin:0;color:#94a3b8;font-size:0.78rem;">
            Cada upload no Longo Prazo guarda automaticamente o arquivo original e o <code>.clean.md</code> sem overlap, separados por pasta de categoria.
          </p>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button
            @click="categoriaFiltro = ''"
            :style="estiloChip(categoriaFiltro === '')"
          >
            Todas ({{ arquivosCofre.length }})
          </button>
          <button
            v-for="(qtd, cat) in contagemPorCategoria"
            :key="cat"
            @click="categoriaFiltro = String(cat)"
            :style="estiloChip(categoriaFiltro === String(cat))"
          >
            {{ cat }} ({{ qtd }})
          </button>
        </div>
      </div>

      <div v-if="arquivosFiltrados.length === 0" style="color:#64748b;font-size:0.84rem;padding:10px 0;">
        Nenhum arquivo no cofre ainda. Suba um PDF, DOCX, CSV ou TXT na aba <strong>🏛️ Longo Prazo (RAG Permanente)</strong> para inaugurar o cofre.
      </div>

      <div v-else style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:10px;">
        <div
          v-for="arq in arquivosFiltrados"
          :key="arq.relativePath"
          style="background:#020617;border:1px solid #1e293b;border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:6px;"
        >
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span style="font-size:0.7rem;padding:2px 7px;border-radius:4px;background:rgba(56,189,248,0.15);color:#38bdf8;font-weight:700;">
              {{ arq.category }}
            </span>
            <span
              :style="arq.fileName.endsWith('.clean.md')
                ? 'font-size:0.68rem;padding:2px 6px;border-radius:4px;background:rgba(16,185,129,0.15);color:#34d399;font-weight:700;'
                : 'font-size:0.68rem;padding:2px 6px;border-radius:4px;background:rgba(245,158,11,0.15);color:#fbbf24;font-weight:700;'"
            >
              {{ arq.fileName.endsWith('.clean.md') ? 'TEXTO LIMPO (TREINO)' : 'ORIGINAL' }}
            </span>
          </div>
          <strong style="font-size:0.84rem;color:#f1f5f9;word-break:break-all;">{{ arq.fileName }}</strong>
          <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:#64748b;">
            <span>{{ formatarTamanho(arq.sizeBytes) }}</span>
            <span>{{ formatarData(arq.updatedAt) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';

interface VaultFile {
  category: string;
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  updatedAt: string;
}

const carregando = ref(false);
const exportando = ref(false);
const sincronizandoDrive = ref(false);
const incluirOriginais = ref(false);
const mensagemStatus = ref('');
const categoriaFiltro = ref('');

const stats = ref({
  sft_pairs_total: 0,
  sft_pairs_trainable: 0,
  dpo_pairs_ready: 0,
  chat_archive_messages: 0,
  knowledge_graph_nodes: 0,
  knowledge_graph_edges: 0,
  conduct_lessons_active: 0,
  rag_chunks_total: 0,
  vault_files_count: 0
});

const arquivosCofre = ref<VaultFile[]>([]);

const contagemPorCategoria = computed(() => {
  const map: Record<string, number> = {};
  for (const a of arquivosCofre.value) {
    map[a.category] = (map[a.category] || 0) + 1;
  }
  return map;
});

const arquivosFiltrados = computed(() => {
  if (!categoriaFiltro.value) return arquivosCofre.value;
  return arquivosCofre.value.filter((a) => a.category === categoriaFiltro.value);
});

function estiloChip(ativo: boolean) {
  return ativo
    ? 'background:rgba(56,189,248,0.2);color:#38bdf8;border:1px solid #38bdf8;border-radius:999px;padding:4px 10px;font-size:0.74rem;font-weight:700;cursor:pointer;'
    : 'background:#020617;color:#94a3b8;border:1px solid #334155;border-radius:999px;padding:4px 10px;font-size:0.74rem;cursor:pointer;';
}

function formatarTamanho(bytes: number) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatarData(iso: string) {
  try {
    return new Date(iso).toLocaleString('pt-BR');
  } catch {
    return iso || '-';
  }
}

async function carregarDados() {
  carregando.value = true;
  try {
    const [rStats, rVault] = await Promise.all([
      fetch('/api/v1/memory/training-stats'),
      fetch('/api/v1/docs-ssh/vault/files')
    ]);
    const jStats = await rStats.json();
    const jVault = await rVault.json();
    if (jStats.success && jStats.data) stats.value = { ...stats.value, ...jStats.data };
    if (jVault.success && Array.isArray(jVault.data)) arquivosCofre.value = jVault.data;
  } catch (err: any) {
    mensagemStatus.value = `❌ Falha ao carregar indicadores: ${err?.message || err}`;
  } finally {
    carregando.value = false;
  }
}

async function exportarDatasetZip() {
  exportando.value = true;
  mensagemStatus.value = '⏳ Empacotando JSONL sanitizados (SFT, DPO, Grafo, RAG, Arquivo Frio) e textos limpos do Cofre...';
  try {
    const url = `/api/v1/memory/export-dataset?includeRawFiles=${incluirOriginais.value ? 'true' : 'false'}`;
    const res = await fetch(url);
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${txt.slice(0, 120)}`);
    }
    const blob = await res.blob();
    const cd = res.headers.get('Content-Disposition') || '';
    const matchName = cd.match(/filename="?([^"]+)"?/i);
    const fileName = matchName ? matchName[1] : `jarvis-training-dataset-${new Date().toISOString().slice(0, 10)}.zip`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
    mensagemStatus.value = `✅ Download iniciado: ${fileName} (${formatarTamanho(blob.size)}).`;
  } catch (err: any) {
    mensagemStatus.value = `❌ Erro ao exportar dataset: ${err?.message || err}`;
  } finally {
    exportando.value = false;
  }
}

async function sincronizarGoogleDrive() {
  sincronizandoDrive.value = true;
  mensagemStatus.value = '☁️ Enviando backup criptografado v3 + Dataset (.zip) para JARVIS_Backups/ no Google Drive...';
  try {
    const res = await fetch('/api/v1/memory/sync-drive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeRawFiles: incluirOriginais.value })
    });
    const j = await res.json();
    if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
    const nomes = (j.uploaded || []).map((u: any) => u.fileName).join(' + ');
    mensagemStatus.value = `✅ Sincronizado no Google Drive (JARVIS_Backups/): ${nomes}`;
  } catch (err: any) {
    mensagemStatus.value = `❌ Erro ao enviar ao Drive: ${err?.message || err}`;
  } finally {
    sincronizandoDrive.value = false;
  }
}

onMounted(() => {
  carregarDados();
});
</script>

<style scoped>
.card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 16px; }
.kpi-box { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
.kpi-label { font-size: 0.74rem; color: #94a3b8; font-weight: 600; }
.kpi-val { font-size: 1.35rem; line-height: 1.2; }
.kpi-sub { font-size: 0.7rem; color: #64748b; }
.btn-primary { border: none; padding: 8px 14px; border-radius: 6px; cursor: pointer; font-weight: 700; font-size: 0.8rem; }
.btn-secondary { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; padding: 7px 12px; border-radius: 6px; cursor: pointer; font-size: 0.8rem; }
</style>
