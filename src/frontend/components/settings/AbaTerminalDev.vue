<template>
  <div class="studio-shell">
    <!-- CABEÇALHO COMPACTO -->
    <header class="studio-top">
      <div class="title-block">
        <h2>🧑‍💻 Estúdio do Engenheiro</h2>
        <p class="sub">Autoprogramação guiada, Sandbox :3334 e aprovação com 1 toque</p>
      </div>
      <div class="top-pills">
        <span :class="['pill', sseOnline ? 'p-green' : 'p-red']">
          {{ sseOnline ? '● Ao vivo' : '○ Reconectando' }}
        </span>
        <span :class="['pill', isRunning ? 'p-amber pulse' : 'p-idle']">
          {{ isRunning ? `⚙️ ${elapsedLabel}` : '🟢 Pronto' }}
        </span>
        <button v-if="isRunning" @click="abortar" class="btn-stop">⏸️ Parar</button>
      </div>
    </header>

    <!-- 4 SUB-ABAS MOBILE-FIRST -->
    <nav class="subtabs">
      <button @click="subAba = 'criar'" :class="['subtab', { active: subAba === 'criar' }]">
        ✨ Criar &amp; Corrigir
        <span v-if="errosAbertos.length" class="badge-amber">{{ errosAbertos.length }}</span>
      </button>
      <button @click="subAba = 'vivo'" :class="['subtab', { active: subAba === 'vivo' }]">
        📡 Ao Vivo
        <span v-if="isRunning" class="dot-live"></span>
      </button>
      <button @click="subAba = 'aprovar'" :class="['subtab', { active: subAba === 'aprovar' }]">
        🧪 Aprovar
        <span v-if="pendentesCount > 0" class="badge-red">{{ pendentesCount }}</span>
      </button>
      <button @click="subAba = 'sentinela'" :class="['subtab', { active: subAba === 'sentinela' }]">
        🛡️ Sentinela &amp; Git
      </button>
    </nav>

    <!-- ================================================================ -->
    <!-- SUB-ABA 1: CRIAR & CORRIGIR (SEM SABER CÓDIGO)                   -->
    <!-- ================================================================ -->
    <section v-if="subAba === 'criar'" class="tab-stack">
      <!-- Missões de 1 clique -->
      <div class="glass-card">
        <div class="sec-label">⚡ Missões Rápidas (1 toque)</div>
        <div class="missions-grid">
          <button v-for="m in missoesRapidas" :key="m.id" @click="aplicarMissao(m)" :disabled="isRunning || planningBusy" class="mission-btn">
            <span class="m-icon">{{ m.icon }}</span>
            <div>
              <strong>{{ m.title }}</strong>
              <small>{{ m.desc }}</small>
            </div>
          </button>
        </div>
      </div>

      <!-- Prompt guiado + Microfone + Chips de área -->
      <div class="glass-card">
        <div class="prompt-head">
          <span class="sec-label">💬 O que você quer criar, melhorar ou consertar?</span>
          <button
            v-if="suportaVoz"
            @click="alternarMicrofone"
            :class="['btn-mic', { listening: ouvindoVoz }]"
            type="button"
          >
            {{ ouvindoVoz ? '🔴 Ouvindo... (toque p/ parar)' : '🎙️ Ditar por voz' }}
          </button>
        </div>

        <textarea
          v-model="instrucao"
          rows="3"
          class="studio-textarea"
          placeholder="Fale como explicaria para um dev: Ex.: Quero um botão na tela de Memória para exportar tudo em texto, ou corrigir o erro que apareceu no WhatsApp..."
          :disabled="isRunning || planningBusy"
        ></textarea>

        <!-- Chips de Área -->
        <div class="areas-block">
          <span class="mini-label">🎯 Onde mexer (opcional — toque nas áreas):</span>
          <div class="chips-wrap">
            <button
              v-for="area in areasProjeto"
              :key="area.id"
              type="button"
              @click="toggleArea(area.id)"
              :class="['area-chip', { selected: areasSelecionadas.includes(area.id) }]"
              :disabled="isRunning || planningBusy"
            >
              {{ area.label }}
            </button>
          </div>
        </div>

        <!-- Opções avançadas recolhidas por padrão -->
        <details class="adv-details">
          <summary>⚙️ Opções avançadas (arquivo exato / ciclos)</summary>
          <div class="adv-row">
            <input
              v-model="arquivosExtras"
              type="text"
              class="studio-input"
              placeholder="Caminhos específicos (ex: src/routes/triggerRoutes.ts)"
              :disabled="isRunning"
            />
            <select v-model.number="maxCiclos" class="studio-select" :disabled="isRunning">
              <option :value="2">Máx. 2 ciclos</option>
              <option :value="4">Máx. 4 ciclos</option>
            </select>
          </div>
        </details>

        <!-- Toggle Planejar + Botão Principal -->
        <div class="launch-bar">
          <label class="plan-toggle">
            <input type="checkbox" v-model="planejarAntes" :disabled="isRunning || planningBusy" />
            <span>📋 Planejar antes de programar</span>
          </label>
          <button
            @click="dispararFluxo"
            :disabled="isRunning || planningBusy || !instrucao.trim()"
            class="btn-go"
          >
            <template v-if="planningBusy">🧠 Montando plano...</template>
            <template v-else-if="isRunning">⚙️ Trabalhando no :3334...</template>
            <template v-else-if="planejarAntes">📋 Gerar Plano Prévio</template>
            <template v-else>🚀 Programar no Sandbox :3334</template>
          </button>
        </div>

        <!-- Cartão do Plano Prévio (aguardando confirmação para programar) -->
        <div v-if="planoPrevio" class="plan-card">
          <div class="plan-head">
            <strong>📋 {{ planoPrevio.title }}</strong>
            <span :class="['risk-pill', `risk-${String(planoPrevio.risk_level || 'MEDIUM').toLowerCase()}`]">
              {{ riskLabel(planoPrevio.risk_level) }}
            </span>
          </div>
          <p class="plan-summary">{{ planoPrevio.summary_human }}</p>
          <ol class="plan-steps">
            <li v-for="(st, i) in planoPrevio.steps" :key="i">{{ st }}</li>
          </ol>
          <div v-if="planoPrevio.suggested_files?.length" class="plan-files">
            <span v-for="f in planoPrevio.suggested_files" :key="f" class="file-pill">📄 {{ f }}</span>
          </div>
          <div class="plan-actions">
            <button @click="confirmarEProgramarPlano" :disabled="isRunning" class="btn-approve">
              ▶ Pode Programar no :3334
            </button>
            <button @click="planoPrevio = null" class="btn-ghost">✏️ Ajustar Pedido</button>
          </div>
        </div>
      </div>

      <!-- Fila "Consertar em 1 Clique" (erros do Sentinela) -->
      <div class="glass-card">
        <div class="prompt-head">
          <span class="sec-label">🚨 Problemas Detectados no Sistema ({{ errosAbertos.length }})</span>
          <button @click="carregarSentinela" class="btn-mini">🔄 Atualizar</button>
        </div>
        <div v-if="errosAbertos.length === 0" class="empty-ok">
          ✅ Nenhum erro recorrente aberto no cofre agora. Tudo rodando limpo!
        </div>
        <div v-else class="errors-list">
          <div v-for="err in errosAbertos" :key="err.id" class="error-card">
            <div class="err-info">
              <div class="err-top">
                <span class="err-count">{{ err.occurrences }}x</span>
                <strong>{{ err.source_agent || 'core' }}</strong>
                <span class="err-sig">{{ err.error_signature }}</span>
              </div>
              <p>{{ err.summary }}</p>
            </div>
            <button @click="resolverErroAgora(err)" :disabled="isRunning" class="btn-fix">
              🔧 Resolver no :3334
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- ================================================================ -->
    <!-- SUB-ABA 2: AO VIVO (STEPPER + MODO SIMPLES / CONSOLE TÉCNICO)    -->
    <!-- ================================================================ -->
    <section v-if="subAba === 'vivo'" class="tab-stack">
      <!-- Stepper de 5 Etapas -->
      <div class="glass-card stepper-card">
        <div class="stepper">
          <div
            v-for="(step, idx) in etapasVisual"
            :key="step.key"
            :class="['step-item', stepState(idx)]"
          >
            <div class="step-dot">{{ stepState(idx) === 'done' ? '✓' : idx + 1 }}</div>
            <span>{{ step.label }}</span>
          </div>
        </div>
        <div v-if="tarefaAtual" class="current-task-bar">
          🎯 <strong>Tarefa:</strong> {{ tarefaAtual }}
        </div>
      </div>

      <!-- Feed em Modo Simples ou Console Técnico -->
      <div class="glass-card no-pad">
        <div class="bar-head">
          <div class="mode-switch">
            <button @click="modoConsole = 'simples'" :class="['sw-btn', { active: modoConsole === 'simples' }]">
              ✨ Modo Simples
            </button>
            <button @click="modoConsole = 'tecnico'" :class="['sw-btn', { active: modoConsole === 'tecnico' }]">
              💻 Console Técnico
            </button>
          </div>
          <div class="bar-tools">
            <label class="chk-mini"><input type="checkbox" v-model="autoScroll" /> Auto-scroll</label>
            <button @click="limparTerminal" class="btn-mini">🧹 Limpar</button>
          </div>
        </div>

        <!-- MODO SIMPLES: Cards em português claro -->
        <div v-if="modoConsole === 'simples'" ref="feedBodyRef" class="simple-feed">
          <div v-if="logs.length === 0" class="empty-muted">
            Assim que você iniciar uma tarefa em ✨ Criar &amp; Corrigir, cada passo aparece explicado aqui em tempo real.
          </div>
          <div v-for="item in logs" :key="item.id" :class="['simple-card', `sc-${item.level}`]">
            <span class="sc-icon">{{ humanIcon(item) }}</span>
            <div class="sc-body">
              <div class="sc-title">
                <strong>{{ humanTitle(item) }}</strong>
                <span class="sc-time">{{ formatTime(item.ts) }}</span>
              </div>
              <p class="sc-text">{{ item.message }}</p>
            </div>
          </div>
        </div>

        <!-- MODO TÉCNICO: Terminal monoespaçado completo -->
        <div v-else ref="termBodyRef" class="terminal-raw">
          <div v-if="logs.length === 0" class="empty-muted">Console pronto...</div>
          <div v-for="item in logs" :key="item.id" :class="['log-line', `lvl-${item.level}`]">
            <span class="log-ts">{{ formatTime(item.ts) }}</span>
            <span class="log-stage">[{{ item.stage }}]</span>
            <span class="log-msg">{{ item.message }}</span>
            <pre v-if="item.diff" class="diff-pre"><code v-for="(ln, idx) in item.diff.split('\n')" :key="idx" :class="diffLineClass(ln)">{{ ln }}</code></pre>
          </div>
        </div>

        <!-- Atalhos de Diagnóstico Seguro (Zero Termius) -->
        <div class="cli-strip">
          <span class="mini-label">Atalhos rápidos:</span>
          <button v-for="c in quickCommands" :key="c.key" @click="rodarComandoSeguro(c.key)" class="chip-cmd" :disabled="cmdBusy">
            {{ c.label }}
          </button>
        </div>
      </div>
    </section>

    <!-- ================================================================ -->
    <!-- SUB-ABA 3: APROVAR (CARTÃO HUMANO + SEMÁFORO + DIFF SOB DEMANDA) -->
    <!-- ================================================================ -->
    <section v-if="subAba === 'aprovar'" class="tab-stack">
      <div class="glass-card compact-row">
        <span class="sec-label">🧪 Propostas Prontas para Decisão ({{ propostas.length }})</span>
        <div class="bar-tools">
          <select v-model="filtroStatus" @change="carregarPropostas" class="studio-select-sm">
            <option value="WAITING">Pendentes</option>
            <option value="ALL">Histórico Completo</option>
          </select>
          <button @click="carregarPropostas" class="btn-mini">🔄</button>
        </div>
      </div>

      <div v-if="propostas.length === 0" class="glass-card empty-ok">
        ✨ Nenhuma proposta {{ filtroStatus === 'WAITING' ? 'aguardando aprovação' : 'registrada' }}.
      </div>

      <article v-for="prop in propostas" :key="prop.id" class="glass-card prop-card">
        <div class="prop-top">
          <div>
            <div class="prop-badges">
              <span :class="['status-tag', `st-${String(prop.status || '').toLowerCase()}`]">{{ statusHumano(prop.status) }}</span>
              <span :class="['risk-pill', `risk-${calcularRisco(prop).level.toLowerCase()}`]">
                {{ riskLabel(calcularRisco(prop).level) }}
              </span>
              <span v-if="prop.proposed_output?.code_review" class="review-pill">
                🛡️ Review {{ prop.proposed_output.code_review.score }}/10
              </span>
            </div>
            <h3 class="prop-title">#{{ prop.id }} — {{ prop.agent_name }}</h3>
          </div>
        </div>

        <!-- Explicação humana -->
        <div class="human-summary">
          <strong>🎯 O que muda na prática:</strong>
          <p>{{ resumoHumanoProposta(prop) }}</p>
        </div>

        <!-- Selos de validação -->
        <div class="proof-row">
          <span v-if="prop.proposed_output?.sandbox_validation" class="proof-ok">
            ✅ Testado na porta {{ prop.proposed_output.sandbox_validation.sandbox_port || 3334 }} ({{ prop.proposed_output.sandbox_validation.duration_ms }}ms)
          </span>
          <span class="proof-muted">
            {{ calcularRisco(prop).reason }}
          </span>
        </div>

        <!-- Diff sob demanda por arquivo (pílulas clicáveis) -->
        <div v-if="extrairDiffs(prop).length > 0" class="diff-selector">
          <span class="mini-label">📄 Arquivos alterados (toque para inspecionar o código):</span>
          <div class="file-pills-row">
            <button
              v-for="(d, idx) in extrairDiffs(prop)"
              :key="idx"
              type="button"
              @click="toggleDiffArquivo(prop.id, idx)"
              :class="['file-tab', { open: diffAberto[prop.id] === idx }]"
            >
              {{ diffAberto[prop.id] === idx ? '▼' : '▶' }} {{ shortPath(d.path) }}
            </button>
          </div>
          <div v-if="diffAberto[prop.id] !== undefined && extrairDiffs(prop)[diffAberto[prop.id]]" class="diff-viewer">
            <div class="diff-path-full">{{ extrairDiffs(prop)[diffAberto[prop.id]].path }}</div>
            <pre class="diff-pre"><code v-for="(ln, i2) in String(extrairDiffs(prop)[diffAberto[prop.id]].diff || '').split('\n')" :key="i2" :class="diffLineClass(ln)">{{ ln }}</code></pre>
          </div>
        </div>

        <!-- Ações humanas -->
        <div v-if="prop.status === 'WAITING'" class="prop-actions">
          <button @click="decidirProposta(prop.id, 'APPROVED')" :disabled="decidingId === prop.id" class="btn-approve">
            {{ decidingId === prop.id ? '⏳ Aplicando...' : '✅ Aprovar & Deploy' }}
          </button>
          <button @click="abrirAjuste(prop)" class="btn-adjust">💬 Pedir Ajuste</button>
          <button @click="decidirProposta(prop.id, 'REJECTED')" :disabled="decidingId === prop.id" class="btn-reject">
            ❌ Rejeitar
          </button>
        </div>

        <!-- Ajuste guiado por chips -->
        <div v-if="ajusteAbertoId === prop.id" class="adjust-panel">
          <div class="chips-wrap">
            <button v-for="sug in sugestoesAjuste" :key="sug" type="button" @click="textoAjuste = sug" class="sug-chip">
              {{ sug }}
            </button>
          </div>
          <div class="adv-row">
            <input v-model="textoAjuste" type="text" class="studio-input" placeholder="Diga o que quer mudar nesta proposta..." />
            <button @click="enviarAjuste(prop)" class="btn-go-sm" :disabled="!textoAjuste.trim() || isRunning">
              Refazer no :3334
            </button>
          </div>
        </div>
      </article>
    </section>

    <!-- ================================================================ -->
    <!-- SUB-ABA 4: SENTINELA, PLAYBOOK & GIT                             -->
    <!-- ================================================================ -->
    <section v-if="subAba === 'sentinela'" class="tab-stack">
      <!-- Ações Git & Recuperação -->
      <div class="glass-card">
        <div class="sec-label">☁️ Sincronização &amp; Segurança da VM</div>
        <div class="git-actions-row">
          <button @click="gitPushMain" :disabled="pushBusy" class="btn-sky">
            {{ pushBusy ? '⏳ Enviando p/ GitHub...' : '☁️ Git Push (origin/main)' }}
          </button>
          <button @click="rodarComandoSeguro('git status'); subAba = 'vivo'" class="btn-ghost">
            🌿 Ver Git Status
          </button>
          <button @click="rollbackSrc" class="btn-warn">
            ⏪ Rollback src/ (Último Commit)
          </button>
        </div>
      </div>

      <!-- Memória de Engenharia (Playbook) -->
      <div class="glass-card">
        <div class="prompt-head">
          <span class="sec-label">🧠 Playbook Aprendido pelo Engenheiro ({{ playbook.length }})</span>
          <button @click="carregarSentinela" class="btn-mini">🔄</button>
        </div>
        <div v-if="playbook.length === 0" class="empty-muted">
          O Engenheiro aprende automaticamente toda vez que você aprova ou rejeita uma proposta.
        </div>
        <div v-else class="playbook-list">
          <div v-for="item in playbook" :key="item.id" class="play-item">
            <div class="play-text">{{ item.content }}</div>
            <button @click="apagarPlaybook(item.id)" class="btn-del-mini" title="Esquecer esta lição">🗑️</button>
          </div>
        </div>
      </div>

      <!-- Cofre completo do Sentinela -->
      <div class="glass-card">
        <div class="sec-label">🛡️ Histórico do Sentinela Pós-Deploy ({{ ledger.length }})</div>
        <div v-if="ledger.length === 0" class="empty-muted">Nenhum incidente registrado no cofre.</div>
        <div v-else class="errors-list">
          <div v-for="e in ledger" :key="e.id" class="error-card">
            <div class="err-info">
              <div class="err-top">
                <span :class="['status-tag', e.status === 'RESOLVED' ? 'st-approved' : e.status === 'MONITORING' ? 'st-waiting' : 'st-rejected']">
                  {{ e.status }}
                </span>
                <strong>{{ e.source_agent || 'core' }}</strong>
                <span class="err-count">{{ e.occurrences }}x</span>
              </div>
              <p>{{ e.summary }}</p>
            </div>
            <button v-if="e.status === 'OPEN'" @click="resolverErroAgora(e)" :disabled="isRunning" class="btn-fix">
              🔧 Resolver
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue';

interface DevLog {
  id: number;
  ts: string;
  level: string;
  stage: string;
  message: string;
  diff?: string;
}

const subAba = ref<'criar' | 'vivo' | 'aprovar' | 'sentinela'>('criar');
const modoConsole = ref<'simples' | 'tecnico'>('simples');
const logs = ref<DevLog[]>([]);
const propostas = ref<any[]>([]);
const ledger = ref<any[]>([]);
const playbook = ref<any[]>([]);
const isRunning = ref(false);
const sseOnline = ref(false);
const autoScroll = ref(true);
const cmdBusy = ref(false);
const pushBusy = ref(false);
const planningBusy = ref(false);
const decidingId = ref<number | null>(null);
const tarefaAtual = ref('');

const instrucao = ref('');
const areasSelecionadas = ref<string[]>([]);
const arquivosExtras = ref('');
const maxCiclos = ref(4);
const planejarAntes = ref(true);
const planoPrevio = ref<any | null>(null);

const filtroStatus = ref('WAITING');
const ajusteAbertoId = ref<number | null>(null);
const textoAjuste = ref('');
const diffAberto = ref<Record<number, number | undefined>>({});

const termBodyRef = ref<HTMLElement | null>(null);
const feedBodyRef = ref<HTMLElement | null>(null);
const elapsedSec = ref(0);
let elapsedTimer: any = null;
let evtSource: EventSource | null = null;

// Voz (Web Speech API)
const suportaVoz = typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
const ouvindoVoz = ref(false);
let recognition: any = null;

const missoesRapidas = [
  {
    id: 'fix_errors',
    icon: '🚨',
    title: 'Caçar & Corrigir Erros',
    desc: 'Lê logs do PM2 e cofre de erros e cria o conserto',
    prompt: 'Inspecione os erros recentes nos logs do PM2 e no cofre de erros (use inspect_system), identifique a causa raiz mais relevante no código real em src/ e proponha uma correção cirúrgica validada na porta 3334.',
    areas: ['orquestrador']
  },
  {
    id: 'polish_ui',
    icon: '🎨',
    title: 'Melhorar Visual',
    desc: 'Deixa uma aba do painel mais limpa no celular',
    prompt: 'Melhore o layout responsivo mobile-first e a clareza visual de uma tela do painel Settings mantendo 100% das funções intactas. [Descreva aqui qual aba deseja melhorar]',
    areas: ['settings']
  },
  {
    id: 'new_feature',
    icon: '⚡',
    title: 'Nova Função / Rota',
    desc: 'Cria recurso novo testado com smoke test',
    prompt: 'Crie uma nova funcionalidade/rota no JARVIS validada com smoke test na porta 3334: [Descreva o que ela deve fazer]',
    areas: ['rotas']
  },
  {
    id: 'finops',
    icon: '💰',
    title: 'Otimizar Custos',
    desc: 'Inspeciona agentes lentos ou repetitivos',
    prompt: 'Use inspect_system para auditar agentes e fluxos que estão consumindo tokens desnecessariamente ou apresentando gargalos e proponha uma otimização determinística segura.',
    areas: ['orquestrador']
  }
];

const areasProjeto = [
  { id: 'orquestrador', label: '🧠 Orquestrador', files: ['src/services/orchestratorService.ts', 'src/services/orchestrator/despachanteFerramentas.ts'] },
  { id: 'globo', label: '🎨 Globo 3D / Chat', files: ['src/frontend/App.vue'] },
  { id: 'settings', label: '⚙️ Painel Settings', files: ['src/frontend/SettingsApp.vue'] },
  { id: 'rotas', label: '🛣️ Rotas & API', files: ['src/routes/triggerRoutes.ts', 'src/server.ts'] },
  { id: 'voz', label: '🎙️ Voz & Áudio', files: ['scripts/whisper_worker.py', 'scripts/tts_worker.py'] },
  { id: 'cameras', label: '📹 Câmeras / Perímetro', files: ['scripts/perimeter_guard.py'] },
  { id: 'conexoes', label: '🔌 Conexões / Tools', files: ['src/services/integrationService.ts'] }
];

const sugestoesAjuste = [
  'Deixar mais compacto no celular',
  'Simplificar a solução',
  'Não alterar arquivos do núcleo',
  'Adicionar validação de erro extra'
];

const quickCommands = [
  { key: 'pm2 status', label: '⚡ PM2' },
  { key: 'pm2 errors', label: '🚨 Erros PM2' },
  { key: 'pm2 logs', label: '📜 Logs' },
  { key: 'git status', label: '🌿 Git' },
  { key: 'tsc check', label: '🔷 TypeScript' },
  { key: 'vm recursos', label: '🖥️ RAM/Disco' }
];

const etapasVisual = [
  { key: 'read', label: 'Investigando' },
  { key: 'patch', label: 'Escrevendo' },
  { key: 'sandbox', label: 'Testando :3334' },
  { key: 'review', label: 'Revisor Crítico' },
  { key: 'done', label: 'Pronto' }
];

const pendentesCount = computed(() => propostas.value.filter((p) => p.status === 'WAITING').length);
const errosAbertos = computed(() => ledger.value.filter((e) => e.status === 'OPEN'));

const elapsedLabel = computed(() => {
  const m = Math.floor(elapsedSec.value / 60);
  const s = elapsedSec.value % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
});

const etapaAtualIdx = computed(() => {
  const recent = logs.value.slice(-30);
  for (let i = recent.length - 1; i >= 0; i--) {
    const st = String(recent[i].stage || '').toUpperCase();
    const lv = String(recent[i].level || '');
    if (st === 'ENGINEER' && lv === 'success') return 4;
    if (st === 'REVIEWER') return 3;
    if (st.includes('SANDBOX') || st.includes('BUILD') || st.includes('SMOKE') || st.includes('VITE') || st.includes('PY_')) return 2;
    if (st.startsWith('DIFF') || lv === 'patch') return 1;
    if (st.startsWith('IDE_') || st.startsWith('PASSO') || lv === 'read' || lv === 'plan') return 0;
  }
  return isRunning.value ? 0 : -1;
});

function stepState(idx: number) {
  const cur = etapaAtualIdx.value;
  if (cur < 0) return 'idle';
  if (idx < cur || (cur === 4 && idx === 4)) return 'done';
  if (idx === cur) return isRunning.value ? 'active' : 'done';
  return 'idle';
}

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem('jarvis_auth_jwt_token') || localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jarvis_token') || localStorage.getItem('token') || '';
  return token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json' };
}

function formatTime(iso: string) {
  try { return new Date(iso).toLocaleTimeString('pt-BR', { hour12: false }); } catch { return ''; }
}

function shortPath(p: string) {
  const parts = String(p || '').split('/');
  return parts.length > 2 ? `.../${parts.slice(-2).join('/')}` : p;
}

function riskLabel(lvl: string) {
  const u = String(lvl || 'MEDIUM').toUpperCase();
  if (u === 'LOW') return '🟢 Risco Baixo';
  if (u === 'HIGH') return '🔴 Risco Alto';
  return '🟡 Risco Médio';
}

function statusHumano(st: string) {
  const u = String(st || '').toUpperCase();
  if (u === 'WAITING') return '⏳ Aguardando Você';
  if (u === 'APPROVED') return '✅ Aplicada';
  if (u === 'REJECTED') return '❌ Rejeitada';
  return u;
}

function calcularRisco(prop: any): { level: 'LOW' | 'MEDIUM' | 'HIGH'; reason: string } {
  const diffs = extrairDiffs(prop);
  const paths = diffs.map((d) => String(d.path || '').toLowerCase());
  if (paths.some((p) => p.includes('orchestrator') || p.includes('server.ts') || p.includes('database') || p.includes('security'))) {
    return { level: 'HIGH', reason: 'Toca no núcleo do servidor (revisar com atenção)' };
  }
  if (paths.length > 0 && paths.every((p) => p.startsWith('src/frontend/'))) {
    return { level: 'LOW', reason: 'Apenas interface visual (não afeta o backend)' };
  }
  if (paths.length <= 1) {
    return { level: 'LOW', reason: 'Alteração isolada em 1 único arquivo' };
  }
  return { level: 'MEDIUM', reason: `Altera ${paths.length} arquivo(s) de serviço` };
}

function resumoHumanoProposta(prop: any): string {
  const payload = typeof prop.input_payload === 'string' ? JSON.parse(prop.input_payload || '{}') : (prop.input_payload || {});
  if (payload.explanation) return payload.explanation;
  if (prop.proposed_output?.code_review?.summary) return prop.proposed_output.code_review.summary;
  return prop.approval_prompt || 'Melhoria validada automaticamente no Sandbox.';
}

function humanIcon(item: DevLog) {
  const st = String(item.stage || '').toUpperCase();
  if (item.level === 'error') return '❌';
  if (item.level === 'success') return '✅';
  if (item.level === 'warn') return '⚠️';
  if (st.includes('GREP')) return '🔎';
  if (st.includes('READ') || st.includes('INDEX')) return '📖';
  if (st.includes('SQL')) return '🗄️';
  if (st.startsWith('DIFF')) return '✏️';
  if (st.includes('BUILD') || st.includes('VITE') || st.includes('PY_')) return '🔨';
  if (st.includes('SANDBOX') || st.includes('PORT:')) return '🧪';
  if (st.includes('SMOKE')) return '🎯';
  if (st.includes('REVIEWER')) return '🛡️';
  if (st.includes('GIT')) return '☁️';
  if (st.includes('SENTINEL')) return '🛰️';
  if (st.includes('PLAN')) return '🧠';
  return '⚡';
}

function humanTitle(item: DevLog) {
  const st = String(item.stage || '').toUpperCase();
  if (st === 'IDE_INDEX') return 'Mapa do Projeto Carregado';
  if (st === 'IDE_GREP') return 'Busca no Código';
  if (st === 'IDE_READ') return 'Leitura Cirúrgica';
  if (st === 'IDE_SQL') return 'Diagnóstico de Banco & Logs';
  if (st.startsWith('DIFF')) return `Alteração Preparada (${shortPath(st.replace('DIFF ', ''))})`;
  if (st.includes('TSUP_BUILD') || st.includes('TSC')) return 'Compilando Backend';
  if (st.includes('VITE_BUILD')) return 'Compilando Tela Vue';
  if (st.includes('PY_CHECK')) return 'Validando Worker Python';
  if (st === 'SMOKE') return 'Teste Automático na Porta 3334';
  if (st === 'REVIEWER') return 'Parecer do Revisor Crítico';
  if (st === 'PRE_PLAN') return 'Plano Prévio';
  if (st === 'DEPLOY') return 'Aplicação em Produção';
  if (st === 'GIT' || st === 'GIT_PUSH') return 'Controle de Versão (Git)';
  return item.stage;
}

function diffLineClass(line: string) {
  if (line.startsWith('+++') || line.startsWith('---')) return 'diff-hdr';
  if (line.startsWith('+')) return 'diff-add';
  if (line.startsWith('-')) return 'diff-del';
  return 'diff-ctx';
}

function scrollBottom() {
  if (!autoScroll.value) return;
  nextTick(() => {
    if (termBodyRef.value) termBodyRef.value.scrollTop = termBodyRef.value.scrollHeight;
    if (feedBodyRef.value) feedBodyRef.value.scrollTop = feedBodyRef.value.scrollHeight;
  });
}

function toggleArea(id: string) {
  const idx = areasSelecionadas.value.indexOf(id);
  if (idx >= 0) areasSelecionadas.value.splice(idx, 1);
  else areasSelecionadas.value.push(id);
}

function coletarArquivosSelecionados(): string[] {
  const set = new Set<string>();
  for (const id of areasSelecionadas.value) {
    const a = areasProjeto.find((x) => x.id === id);
    if (a) a.files.forEach((f) => set.add(f));
  }
  for (const extra of arquivosExtras.value.split(',').map((s) => s.trim()).filter(Boolean)) {
    set.add(extra);
  }
  if (planoPrevio.value?.suggested_files) {
    for (const sf of planoPrevio.value.suggested_files) set.add(String(sf));
  }
  return Array.from(set);
}

function aplicarMissao(m: any) {
  instrucao.value = m.prompt;
  areasSelecionadas.value = [...(m.areas || [])];
  planoPrevio.value = null;
}

function alternarMicrofone() {
  if (!suportaVoz) return;
  if (ouvindoVoz.value && recognition) {
    recognition.stop();
    ouvindoVoz.value = false;
    return;
  }
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  recognition = new SR();
  recognition.lang = 'pt-BR';
  recognition.interimResults = false;
  recognition.continuous = false;
  ouvindoVoz.value = true;
  recognition.onresult = (ev: any) => {
    const txt = ev?.results?.[0]?.[0]?.transcript || '';
    if (txt) instrucao.value = instrucao.value ? `${instrucao.value.trim()} ${txt}` : txt;
  };
  recognition.onerror = () => { ouvindoVoz.value = false; };
  recognition.onend = () => { ouvindoVoz.value = false; };
  recognition.start();
}

function extrairDiffs(prop: any): Array<{ path: string; action?: string; diff: string }> {
  const payload = typeof prop.input_payload === 'string' ? JSON.parse(prop.input_payload || '{}') : (prop.input_payload || {});
  if (Array.isArray(payload.diff_preview) && payload.diff_preview.length > 0) return payload.diff_preview;
  const patches = payload.exact_change?.file_patches || [];
  return patches.map((p: any) => ({
    path: p.path,
    action: p.action,
    diff: p.action === 'replace'
      ? `- ${String(p.search || '').replace(/\n/g, '\n- ')}\n+ ${String(p.replace || '').replace(/\n/g, '\n+ ')}`
      : `+ ${String(p.content || '').slice(0, 1200).replace(/\n/g, '\n+ ')}`
  }));
}

function toggleDiffArquivo(propId: number, idx: number) {
  diffAberto.value[propId] = diffAberto.value[propId] === idx ? undefined : idx;
}

function startTimer(active: boolean) {
  if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
  if (active) {
    elapsedSec.value = 0;
    elapsedTimer = setInterval(() => { elapsedSec.value++; }, 1000);
  }
}

async function carregarPropostas() {
  try {
    const r = await fetch(`/api/v1/triggers/dev-terminal/proposals?status=${filtroStatus.value}`, { headers: authHeaders() });
    const j = await r.json();
    if (j.success) propostas.value = j.propostas || [];
  } catch {}
}

async function carregarSentinela() {
  try {
    const r = await fetch('/api/v1/triggers/dev-terminal/sentinel', { headers: authHeaders() });
    const j = await r.json();
    if (j.success) {
      ledger.value = j.ledger || [];
      playbook.value = j.playbook || [];
    }
  } catch {}
}

function conectarStream() {
  if (evtSource) evtSource.close();
  const base = (window.location.protocol === 'capacitor:' || window.location.hostname === 'localhost') && !window.location.port
    ? 'http://163.176.111.18'
    : '';
  evtSource = new EventSource(`${base}/api/v1/triggers/dev-terminal/stream`);
  evtSource.onopen = () => { sseOnline.value = true; };
  evtSource.onerror = () => { sseOnline.value = false; };
  evtSource.addEventListener('init', (ev: any) => {
    const data = JSON.parse(ev.data || '{}');
    isRunning.value = !!data.running;
    tarefaAtual.value = data.currentTask || '';
    logs.value = Array.isArray(data.logs) ? data.logs : [];
    startTimer(isRunning.value);
    scrollBottom();
  });
  evtSource.addEventListener('log', (ev: any) => {
    const entry = JSON.parse(ev.data || '{}');
    logs.value.push(entry);
    if (logs.value.length > 350) logs.value.shift();
    if (entry.level === 'success' && entry.stage === 'ENGINEER') {
      carregarPropostas();
      carregarSentinela();
    }
    scrollBottom();
  });
  evtSource.addEventListener('status', (ev: any) => {
    const st = JSON.parse(ev.data || '{}');
    const wasRunning = isRunning.value;
    isRunning.value = !!st.running;
    tarefaAtual.value = st.currentTask || tarefaAtual.value;
    startTimer(isRunning.value);
    if (wasRunning && !isRunning.value) {
      carregarPropostas();
      carregarSentinela();
    }
  });
}

async function dispararFluxo() {
  if (!instrucao.value.trim()) return;
  if (planejarAntes.value) {
    planningBusy.value = true;
    planoPrevio.value = null;
    try {
      const r = await fetch('/api/v1/triggers/dev-terminal/plan', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          instruction: instrucao.value.trim(),
          targetFiles: coletarArquivosSelecionados()
        })
      });
      const j = await r.json();
      if (j.success && j.plan) planoPrevio.value = j.plan;
      else alert(j.error || 'Não foi possível gerar o plano.');
    } finally {
      planningBusy.value = false;
    }
  } else {
    await iniciarAutoprogramacao();
  }
}

async function confirmarEProgramarPlano() {
  const plano = planoPrevio.value;
  const passosTxt = plano?.steps?.length ? `\nPlano aprovado pelo operador:\n- ${plano.steps.join('\n- ')}` : '';
  await iniciarAutoprogramacao('', `${instrucao.value.trim()}${passosTxt}`);
  planoPrevio.value = null;
}

async function iniciarAutoprogramacao(feedbackExtra = '', instrucaoOverride = '', ledgerIds: number[] = []) {
  const texto = (instrucaoOverride || instrucao.value).trim();
  if (!texto) return;
  const r = await fetch('/api/v1/triggers/dev-terminal/run', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      instruction: texto,
      targetFiles: coletarArquivosSelecionados(),
      maxIterations: maxCiclos.value,
      feedback: feedbackExtra,
      ledgerErrorIds: ledgerIds
    })
  });
  const j = await r.json();
  if (!j.success) alert(j.error || 'Não foi possível iniciar.');
  else subAba.value = 'vivo';
}

async function resolverErroAgora(err: any) {
  const task = `Corrija definitivamente o erro recorrente (${err.occurrences}x) em "${err.source_agent || 'core'}": [${err.error_signature}] ${err.summary}. Use grep_codebase e read_lines para localizar a causa raiz real em src/ e valide na porta 3334.`;
  instrucao.value = task;
  await iniciarAutoprogramacao('', task, [Number(err.id)]);
}

async function abortar() {
  await fetch('/api/v1/triggers/dev-terminal/abort', { method: 'POST', headers: authHeaders() });
}

async function limparTerminal() {
  await fetch('/api/v1/triggers/dev-terminal/clear', { method: 'POST', headers: authHeaders() });
  logs.value = [];
}

async function rodarComandoSeguro(cmd: string) {
  cmdBusy.value = true;
  try {
    await fetch('/api/v1/triggers/dev-terminal/cmd', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ command: cmd })
    });
  } finally {
    cmdBusy.value = false;
  }
}

async function decidirProposta(id: number, decision: 'APPROVED' | 'REJECTED') {
  if (decision === 'APPROVED' && !confirm(`Aplicar a proposta #${id} em produção (build + reload PM2 com rollback automático)?`)) return;
  decidingId.value = id;
  try {
    const r = await fetch(`/api/v1/triggers/hacker-proposals/${id}/decision`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ decision, notes: 'Decidido via Estúdio V3 JARVIS' })
    });
    const j = await r.json();
    alert(j.summary || j.message || (j.success ? 'Concluído!' : 'Falha na operação.'));
    await Promise.all([carregarPropostas(), carregarSentinela()]);
  } finally {
    decidingId.value = null;
  }
}

function abrirAjuste(prop: any) {
  ajusteAbertoId.value = ajusteAbertoId.value === prop.id ? null : prop.id;
  textoAjuste.value = '';
}

async function enviarAjuste(prop: any) {
  const payload = typeof prop.input_payload === 'string' ? JSON.parse(prop.input_payload || '{}') : (prop.input_payload || {});
  const baseTask = payload.instruction || prop.agent_name;
  const fb = textoAjuste.value.trim();
  ajusteAbertoId.value = null;
  await iniciarAutoprogramacao(fb, baseTask);
}

async function gitPushMain() {
  if (!confirm('Enviar os commits aprovados para origin/main no GitHub?')) return;
  pushBusy.value = true;
  try {
    const r = await fetch('/api/v1/triggers/dev-terminal/git-push', { method: 'POST', headers: authHeaders() });
    const j = await r.json();
    alert(j.message || j.error || 'Push concluído.');
  } finally {
    pushBusy.value = false;
  }
}

async function rollbackSrc() {
  if (!confirm('Restaurar arquivos de src/ para o último commit Git e recarregar o JARVIS?')) return;
  const r = await fetch('/api/v1/triggers/dev-terminal/rollback', { method: 'POST', headers: authHeaders() });
  const j = await r.json();
  alert(j.message || j.error || 'Rollback disparado.');
}

async function apagarPlaybook(id: number) {
  if (!confirm('Remover esta lição do Playbook do Engenheiro?')) return;
  await fetch(`/api/v1/triggers/dev-terminal/playbook/${id}`, { method: 'DELETE', headers: authHeaders() });
  await carregarSentinela();
}

onMounted(() => {
  conectarStream();
  carregarPropostas();
  carregarSentinela();
});

onUnmounted(() => {
  if (evtSource) evtSource.close();
  if (elapsedTimer) clearInterval(elapsedTimer);
  if (recognition) try { recognition.stop(); } catch {}
});
</script>

<style scoped>
.studio-shell { display: flex; flex-direction: column; gap: 14px; color: #e2e8f0; max-width: 1180px; }
.studio-top { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
.title-block h2 { margin: 0; font-size: 1.3rem; color: #38bdf8; }
.sub { margin: 3px 0 0; font-size: 0.82rem; color: #94a3b8; }
.top-pills { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }

.pill { padding: 5px 10px; border-radius: 999px; font-size: 0.72rem; font-weight: 700; }
.p-green { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.45); }
.p-red { background: rgba(239, 68, 68, 0.16); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.45); }
.p-amber { background: rgba(245, 158, 11, 0.18); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.5); }
.p-idle { background: rgba(30, 41, 59, 0.8); color: #94a3b8; border: 1px solid #334155; }
.pulse { animation: pulseAnim 1.4s infinite; }
@keyframes pulseAnim { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
.btn-stop { background: #dc2626; color: #fff; border: none; border-radius: 8px; padding: 5px 11px; font-weight: 700; font-size: 0.76rem; cursor: pointer; }

.subtabs { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 2px; -webkit-overflow-scrolling: touch; }
.subtab { display: inline-flex; align-items: center; gap: 6px; padding: 9px 14px; border-radius: 10px; background: rgba(15, 23, 42, 0.85); color: #94a3b8; border: 1px solid #1e293b; font-weight: 700; font-size: 0.82rem; cursor: pointer; white-space: nowrap; transition: all 0.2s; }
.subtab.active { background: rgba(56, 189, 248, 0.16); color: #38bdf8; border-color: #38bdf8; }
.badge-red { background: #ef4444; color: #fff; font-size: 0.68rem; padding: 1px 6px; border-radius: 999px; }
.badge-amber { background: #f59e0b; color: #020617; font-size: 0.68rem; padding: 1px 6px; border-radius: 999px; }
.dot-live { width: 8px; height: 8px; border-radius: 50%; background: #fbbf24; animation: pulseAnim 1s infinite; }

.tab-stack { display: flex; flex-direction: column; gap: 14px; }
.glass-card { background: rgba(15, 23, 42, 0.82); backdrop-filter: blur(10px); border: 1px solid rgba(51, 65, 85, 0.7); border-radius: 14px; padding: 15px; display: flex; flex-direction: column; gap: 12px; }
.glass-card.no-pad { padding: 0; overflow: hidden; gap: 0; }
.compact-row { flex-direction: row; justify-content: space-between; align-items: center; padding: 11px 15px; }
.sec-label { font-weight: 700; font-size: 0.88rem; color: #e2e8f0; }
.mini-label { font-size: 0.75rem; color: #94a3b8; }

.missions-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 9px; }
.mission-btn { display: flex; align-items: flex-start; gap: 10px; text-align: left; padding: 11px; border-radius: 11px; background: rgba(2, 6, 23, 0.75); border: 1px solid #1e293b; color: #e2e8f0; cursor: pointer; transition: all 0.18s; }
.mission-btn:hover { border-color: #38bdf8; background: rgba(14, 165, 233, 0.1); }
.mission-btn strong { display: block; font-size: 0.84rem; color: #f8fafc; }
.mission-btn small { display: block; font-size: 0.74rem; color: #94a3b8; margin-top: 2px; }
.m-icon { font-size: 1.3rem; line-height: 1; }

.prompt-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.btn-mic { background: rgba(56, 189, 248, 0.14); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.45); border-radius: 999px; padding: 5px 12px; font-size: 0.76rem; font-weight: 700; cursor: pointer; }
.btn-mic.listening { background: rgba(239, 68, 68, 0.22); color: #fca5a5; border-color: #ef4444; animation: pulseAnim 1s infinite; }

.studio-textarea { width: 100%; background: #020617; color: #f8fafc; border: 1px solid #334155; border-radius: 10px; padding: 11px; font-family: inherit; font-size: 0.9rem; resize: vertical; line-height: 1.45; }
.studio-input { flex: 1; min-width: 180px; background: #020617; color: #f8fafc; border: 1px solid #334155; border-radius: 8px; padding: 8px 10px; font-size: 0.82rem; }
.studio-select, .studio-select-sm { background: #020617; color: #e2e8f0; border: 1px solid #334155; border-radius: 8px; padding: 7px 10px; font-size: 0.8rem; }

.areas-block { display: flex; flex-direction: column; gap: 6px; }
.chips-wrap { display: flex; flex-wrap: wrap; gap: 6px; }
.area-chip { background: #020617; color: #cbd5e1; border: 1px solid #334155; border-radius: 999px; padding: 5px 11px; font-size: 0.76rem; font-weight: 600; cursor: pointer; }
.area-chip.selected { background: rgba(56, 189, 248, 0.2); border-color: #38bdf8; color: #7dd3fc; }

.adv-details summary { cursor: pointer; font-size: 0.76rem; color: #94a3b8; }
.adv-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }

.launch-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; padding-top: 4px; }
.plan-toggle { display: flex; align-items: center; gap: 7px; font-size: 0.82rem; color: #cbd5e1; cursor: pointer; }
.btn-go { background: linear-gradient(135deg, #0284c7, #2563eb); color: #fff; border: none; border-radius: 10px; padding: 10px 18px; font-weight: 700; font-size: 0.86rem; cursor: pointer; }
.btn-go:disabled { opacity: 0.5; cursor: not-allowed; }
.btn-go-sm { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 8px 13px; font-weight: 700; font-size: 0.78rem; cursor: pointer; }

.plan-card { background: rgba(2, 6, 23, 0.85); border: 1px solid #38bdf8; border-radius: 12px; padding: 13px; display: flex; flex-direction: column; gap: 9px; }
.plan-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.plan-summary { margin: 0; font-size: 0.84rem; color: #cbd5e1; }
.plan-steps { margin: 0; padding-left: 18px; font-size: 0.82rem; color: #e2e8f0; display: flex; flex-direction: column; gap: 4px; }
.plan-files { display: flex; flex-wrap: wrap; gap: 6px; }
.file-pill { background: #1e293b; color: #7dd3fc; font-size: 0.72rem; padding: 3px 8px; border-radius: 6px; font-family: ui-monospace, monospace; }
.plan-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }

.errors-list { display: flex; flex-direction: column; gap: 8px; }
.error-card { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; background: rgba(2, 6, 23, 0.75); border: 1px solid #1e293b; border-radius: 10px; padding: 10px 12px; }
.err-info { flex: 1; min-width: 200px; }
.err-top { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 0.8rem; }
.err-count { background: rgba(239, 68, 68, 0.22); color: #fca5a5; padding: 1px 6px; border-radius: 6px; font-weight: 700; font-size: 0.72rem; }
.err-sig { color: #64748b; font-family: ui-monospace, monospace; font-size: 0.72rem; }
.err-info p { margin: 4px 0 0; font-size: 0.78rem; color: #cbd5e1; }
.btn-fix { background: linear-gradient(135deg, #d97706, #ea580c); color: #fff; border: none; border-radius: 8px; padding: 7px 12px; font-weight: 700; font-size: 0.78rem; cursor: pointer; }
.empty-ok { color: #34d399; font-size: 0.84rem; text-align: center; padding: 14px 8px; }
.empty-muted { color: #64748b; font-size: 0.83rem; text-align: center; padding: 24px 12px; }

/* Stepper */
.stepper { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
.step-item { display: flex; flex-direction: column; align-items: center; gap: 5px; text-align: center; font-size: 0.72rem; color: #64748b; }
.step-dot { width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.76rem; background: #1e293b; border: 1px solid #334155; }
.step-item.active { color: #fbbf24; }
.step-item.active .step-dot { background: rgba(245, 158, 11, 0.22); border-color: #fbbf24; color: #fbbf24; animation: pulseAnim 1.2s infinite; }
.step-item.done { color: #34d399; }
.step-item.done .step-dot { background: rgba(16, 185, 129, 0.22); border-color: #10b981; color: #34d399; }
.current-task-bar { font-size: 0.8rem; color: #cbd5e1; background: rgba(2, 6, 23, 0.65); padding: 8px 10px; border-radius: 8px; border: 1px solid #1e293b; }

/* Feed Simples & Console Técnico */
.bar-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 12px; background: #0b1120; border-bottom: 1px solid #1e293b; }
.mode-switch { display: inline-flex; background: #020617; border: 1px solid #1e293b; border-radius: 8px; padding: 2px; }
.sw-btn { background: transparent; color: #94a3b8; border: none; padding: 5px 10px; border-radius: 6px; font-size: 0.76rem; font-weight: 700; cursor: pointer; }
.sw-btn.active { background: #1e293b; color: #38bdf8; }
.bar-tools { display: flex; align-items: center; gap: 8px; }
.chk-mini { font-size: 0.74rem; color: #94a3b8; display: flex; align-items: center; gap: 4px; }
.btn-mini { background: #1e293b; color: #cbd5e1; border: 1px solid #334155; border-radius: 6px; padding: 4px 8px; font-size: 0.74rem; cursor: pointer; }

.simple-feed { height: 420px; overflow-y: auto; padding: 12px; background: #020617; display: flex; flex-direction: column; gap: 8px; }
.simple-card { display: flex; gap: 10px; padding: 9px 11px; border-radius: 10px; background: rgba(15, 23, 42, 0.85); border-left: 3px solid #38bdf8; }
.sc-success { border-left-color: #10b981; }
.sc-error { border-left-color: #ef4444; background: rgba(127, 29, 29, 0.18); }
.sc-warn { border-left-color: #f59e0b; }
.sc-plan { border-left-color: #a855f7; }
.sc-icon { font-size: 1.05rem; line-height: 1.2; }
.sc-body { flex: 1; min-width: 0; }
.sc-title { display: flex; justify-content: space-between; gap: 8px; font-size: 0.8rem; color: #f8fafc; }
.sc-time { font-size: 0.7rem; color: #64748b; font-family: ui-monospace, monospace; }
.sc-text { margin: 3px 0 0; font-size: 0.78rem; color: #cbd5e1; white-space: pre-wrap; word-break: break-word; }

.terminal-raw { height: 420px; overflow-y: auto; padding: 12px; background: #020617; font-family: 'Fira Code', ui-monospace, monospace; font-size: 0.76rem; line-height: 1.45; }
.log-line { margin-bottom: 6px; white-space: pre-wrap; word-break: break-word; }
.log-ts { color: #475569; margin-right: 6px; }
.log-stage { font-weight: 700; margin-right: 6px; color: #38bdf8; }
.lvl-error .log-stage, .lvl-error .log-msg { color: #f87171; }
.lvl-success .log-stage, .lvl-success .log-msg { color: #34d399; }
.lvl-warn .log-stage, .lvl-warn .log-msg { color: #fbbf24; }

.cli-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 9px 12px; background: #0b1120; border-top: 1px solid #1e293b; }
.chip-cmd { background: #1e293b; color: #7dd3fc; border: 1px solid #334155; border-radius: 6px; padding: 4px 8px; font-size: 0.74rem; cursor: pointer; }

/* Propostas & Semáforo */
.prop-badges { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.prop-title { margin: 0; font-size: 1rem; color: #f8fafc; }
.status-tag { font-size: 0.7rem; padding: 2px 8px; border-radius: 999px; font-weight: 700; }
.st-waiting { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
.st-approved { background: rgba(16, 185, 129, 0.2); color: #34d399; }
.st-rejected { background: rgba(239, 68, 68, 0.2); color: #f87171; }
.risk-pill { font-size: 0.7rem; padding: 2px 8px; border-radius: 999px; font-weight: 700; }
.risk-low { background: rgba(16, 185, 129, 0.16); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.4); }
.risk-medium { background: rgba(245, 158, 11, 0.16); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.4); }
.risk-high { background: rgba(239, 68, 68, 0.18); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.45); }
.review-pill { font-size: 0.7rem; padding: 2px 8px; border-radius: 999px; font-weight: 700; background: rgba(139, 92, 246, 0.2); color: #c4b5fd; }

.human-summary { background: rgba(2, 6, 23, 0.65); border: 1px solid #1e293b; border-radius: 10px; padding: 10px 12px; font-size: 0.83rem; }
.human-summary p { margin: 4px 0 0; color: #cbd5e1; line-height: 1.45; }
.proof-row { display: flex; flex-wrap: wrap; gap: 10px; font-size: 0.76rem; }
.proof-ok { color: #34d399; font-weight: 600; }
.proof-muted { color: #94a3b8; }

.diff-selector { display: flex; flex-direction: column; gap: 7px; }
.file-pills-row { display: flex; flex-wrap: wrap; gap: 6px; }
.file-tab { background: #020617; color: #7dd3fc; border: 1px solid #334155; border-radius: 7px; padding: 5px 9px; font-size: 0.74rem; font-family: ui-monospace, monospace; cursor: pointer; }
.file-tab.open { background: rgba(56, 189, 248, 0.18); border-color: #38bdf8; }
.diff-viewer { border: 1px solid #1e293b; border-radius: 8px; overflow: hidden; }
.diff-path-full { background: #1e293b; color: #cbd5e1; padding: 4px 8px; font-size: 0.72rem; font-family: ui-monospace, monospace; }
.diff-pre { margin: 0; padding: 8px; background: #030712; overflow-x: auto; font-family: ui-monospace, monospace; font-size: 0.72rem; max-height: 240px; }
.diff-pre code { display: block; }
.diff-add { background: rgba(16, 185, 129, 0.16); color: #6ee7b7; }
.diff-del { background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
.diff-hdr { color: #38bdf8; font-weight: 700; }
.diff-ctx { color: #94a3b8; }

.prop-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.btn-approve { background: #059669; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-weight: 700; font-size: 0.82rem; cursor: pointer; }
.btn-adjust { background: #1e293b; color: #38bdf8; border: 1px solid #38bdf8; border-radius: 8px; padding: 8px 12px; font-weight: 600; font-size: 0.82rem; cursor: pointer; }
.btn-reject { background: #7f1d1d; color: #fecaca; border: none; border-radius: 8px; padding: 8px 12px; font-weight: 600; font-size: 0.82rem; cursor: pointer; }
.btn-ghost { background: #1e293b; color: #cbd5e1; border: 1px solid #334155; border-radius: 8px; padding: 8px 12px; font-weight: 600; font-size: 0.8rem; cursor: pointer; }
.btn-sky { background: linear-gradient(135deg, #0284c7, #0ea5e9); color: #fff; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 700; font-size: 0.82rem; cursor: pointer; }
.btn-warn { background: transparent; color: #fbbf24; border: 1px solid #d97706; border-radius: 8px; padding: 8px 12px; font-weight: 600; font-size: 0.8rem; cursor: pointer; }

.adjust-panel { display: flex; flex-direction: column; gap: 8px; padding-top: 6px; border-top: 1px solid #1e293b; }
.sug-chip { background: #020617; color: #7dd3fc; border: 1px solid #334155; border-radius: 999px; padding: 4px 10px; font-size: 0.74rem; cursor: pointer; }
.git-actions-row { display: flex; flex-wrap: wrap; gap: 8px; }

.playbook-list { display: flex; flex-direction: column; gap: 8px; }
.play-item { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; background: rgba(2, 6, 23, 0.72); border: 1px solid #1e293b; border-radius: 9px; padding: 9px 11px; }
.play-text { font-size: 0.78rem; color: #cbd5e1; white-space: pre-wrap; }
.btn-del-mini { background: transparent; border: none; cursor: pointer; font-size: 0.9rem; opacity: 0.75; }
.btn-del-mini:hover { opacity: 1; }

@media (max-width: 680px) {
  .stepper { gap: 4px; }
  .step-item span { font-size: 0.65rem; }
  .simple-feed, .terminal-raw { height: 330px; }
  .launch-bar { flex-direction: column; align-items: stretch; }
  .btn-go { width: 100%; }
}
</style>
