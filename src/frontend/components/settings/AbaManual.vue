<template>
  <section class="tab-section">
    <header class="section-header">
      <div>
        <h1>📘 Manual de Operação &amp; Arquitetura do Ecossistema</h1>
        <p>Guia completo de tudo o que já está ativo no JARVIS &amp; n8n. Clique em qualquer módulo para expandir os detalhes.</p>
      </div>

      <div class="header-actions">
        <button type="button" @click="expandirTodas" class="btn-secondary">➕ Expandir Tudo</button>
        <button type="button" @click="recolherTodas" class="btn-secondary">➖ Recolher Tudo</button>
      </div>
    </header>

    <!-- BARRA DE BUSCA INSTANTÂNEA -->
    <div class="search-bar-wrap">
      <input
        v-model="busca"
        type="text"
        class="search-input"
        placeholder="🔍 Filtrar módulo, recurso ou rota (ex: Cron, Cache, WhatsApp, Fan-Out, Backup, B3)..."
      />
      <button v-if="busca" type="button" @click="busca = ''" class="clear-search-btn">✕ Limpar</button>
    </div>

    <!-- LISTA DE MÓDULOS EXPANSÍVEIS (ACORDEÃO COMPACTO) -->
    <div class="accordion-list">
      <article
        v-for="secao in secoesFiltradas"
        :key="secao.id"
        :class="['accordion-card', { expanded: isAberta(secao.id) }]"
      >
        <button
          type="button"
          class="accordion-header"
          @click="toggleSecao(secao.id)"
          :aria-expanded="isAberta(secao.id)"
        >
          <div class="header-left">
            <span class="sec-icon">{{ secao.icon }}</span>
            <div class="sec-titles">
              <div class="title-row">
                <h3>{{ secao.title }}</h3>
                <span class="status-badge">{{ secao.badge }}</span>
              </div>
              <p class="sec-summary">{{ secao.summary }}</p>
            </div>
          </div>

          <div class="header-right">
            <span class="expand-pill">
              {{ isAberta(secao.id) ? '➖ Recolher' : '➕ Expandir' }}
            </span>
            <span :class="['chevron-icon', { rotated: isAberta(secao.id) }]">▾</span>
          </div>
        </button>

        <div v-if="isAberta(secao.id)" class="accordion-body">
          <div v-for="(bloco, idx) in secao.blocks" :key="idx" class="detail-block">
            <h4>{{ bloco.heading }}</h4>
            <ul>
              <li v-for="(item, i) in bloco.items" :key="i">{{ item }}</li>
            </ul>
            <div v-if="bloco.tip" class="tip-box">
              <strong>💡 Nota Operacional:</strong> {{ bloco.tip }}
            </div>
          </div>
        </div>
      </article>

      <div v-if="secoesFiltradas.length === 0" class="empty-search">
        Nenhum módulo encontrado para "{{ busca }}". Tente outro termo ou limpe o filtro.
      </div>
    
    <section class="dl-manual-card">
      <div class="dl-head">
        <div>
          <h3>📥 Central de Downloads &amp; Instaladores por Dispositivo</h3>
          <p>Hospedados diretamente na sua VM Oracle. Gere o código <code>JRV-XXXX-XXXX</code> na aba <strong>📱 Dispositivos</strong> e vincule cada aparelho:</p>
        </div>
      </div>
      <div class="dl-grid">
        <div class="dl-item">
          <span class="dl-badge">📱 Celular &amp; Tablet Android</span>
          <strong>JARVIS Core (jarvis.apk)</strong>
          <p>Assistente digital, Acessibilidade, Câmera Headless e Globo 3D flutuante.</p>
          <a href="http://163.176.111.18/download/jarvis.apk" download class="dl-btn">⬇️ Baixar jarvis.apk</a>
        </div>
        <div class="dl-item">
          <span class="dl-badge">📺 Smart TV (Android / Google TV)</span>
          <strong>JARVIS TV (jarvis-tv.apk)</strong>
          <p>Modo controle remoto (Leanback) sem sobreposição flutuante em filmes.</p>
          <a href="http://163.176.111.18/download/jarvis-tv.apk" download class="dl-btn">⬇️ Baixar jarvis-tv.apk</a>
        </div>
        <div class="dl-item">
          <span class="dl-badge">⌚ Smartwatch (Galaxy Watch / Wear OS)</span>
          <strong>JARVIS Watch (jarvis-watch.apk)</strong>
          <p>Interface circular AMOLED sob demanda para economia máxima de bateria.</p>
          <a href="http://163.176.111.18/download/jarvis-watch.apk" download class="dl-btn">⬇️ Baixar jarvis-watch.apk</a>
        </div>
        <div class="dl-item">
          <span class="dl-badge">💻 PC &amp; Notebook Windows</span>
          <strong>Agente Malha Windows (.bat / .mjs)</strong>
          <p>Controle de abas, pastas, aplicativos, clique e captura de tela via WebSocket.</p>
          <div class="dl-row-btns">
            <a href="http://163.176.111.18/download/iniciar-jarvis-pc.bat" download class="dl-btn">⬇️ iniciar-jarvis-pc.bat</a>
            <a href="http://163.176.111.18/download/jarvis-pc-agent.mjs" download class="dl-btn-sec">📄 .mjs</a>
          </div>
        </div>
      </div>
    </section>

  </div>
  </section>
</template>

<script setup lang="ts">
import { ref, reactive, computed } from 'vue';

interface ManualBlock {
  heading: string;
  items: string[];
  tip?: string;
}

interface ManualSection {
  id: string;
  icon: string;
  badge: string;
  title: string;
  summary: string;
  blocks: ManualBlock[];
}

const busca = ref('');
const secoesAbertas = reactive<Record<string, boolean>>({});

function toggleSecao(id: string) {
  secoesAbertas[id] = !secoesAbertas[id];
}

function isAberta(id: string): boolean {
  if (busca.value.trim().length > 0) return true;
  return Boolean(secoesAbertas[id]);
}

function expandirTodas() {
  secoesManual.forEach((s) => {
    secoesAbertas[s.id] = true;
  });
}

function recolherTodas() {
  busca.value = '';
  secoesManual.forEach((s) => {
    secoesAbertas[s.id] = false;
  });
}

const secoesManual: ManualSection[] = [
  {
    id: 'arquitetura',
    icon: '🧠',
    badge: 'SNC + SNP ATIVO',
    title: '1. Arquitetura Bioinspirada: Cérebro Central & Especialistas',
    summary: 'Orquestrador modular Node.js/TypeScript com roteamento Multi-LLM e hierarquia de custo zero.',
    blocks: [
      {
        heading: 'Sistema Nervoso Central (SNC — src/services/orchestratorService.ts)',
        items: [
          'Núcleo modular dividido em 4 motores especializados: brainConfigAndUtils.ts (credenciais e variáveis), catalogAndDatabase.ts (catálogo dinâmico), brainMetaTools.ts (auto-criação) e llmAndPipelineRunner.ts (execução cognitiva).',
          'Recebe estímulos de chat, voz, câmera, cron ou webhooks, consulta as camadas de memória e decide via Function/Tool Calling qual especialista ou conector acionar.',
          'Auto-evolução nativa: possui as meta-ferramentas create_or_update_ai_agent e create_or_update_tool_connector para criar ou atualizar especialistas e APIs sob demanda.'
        ]
      },
      {
        heading: 'Sistema Nervoso Periférico (SNP — Os 4 Tipos de Nós)',
        items: [
          '🤖 Cognitivo (llm): Usa raciocínio por IA com System Prompt dedicado, modelo próprio ou herdado e ferramentas vinculadas.',
          '⚡ Determinístico (code): Executa funções em JavaScript/TypeScript puro (cálculos financeiros Bazin, filtros JSON, telemetria) em milissegundos com consumo ZERO de tokens.',
          '🌐 Integração Externa (api): Dispara requisições REST (GET, POST, PUT, DELETE) e GraphQL com substituição automática de variáveis como {{BASE_URL}} e {{symbol}}.',
          '🔌 Servidor MCP (mcp): Conecta servidores Model Context Protocol (JSON-RPC/SSE) com descoberta automática de ferramentas.'
        ],
        tip: 'Priorize sempre nós code e api para tarefas objetivas e reserve nós llm apenas quando houver interpretação semântica.'
      },
      {
        heading: 'Hub Multi-LLM & Sincronização GitHub Gist',
        items: [
          'Suporta Groq, Google Gemini, OpenAI, DeepSeek, OpenRouter e Ollama (100% offline/local), mantendo isolamento estrito das chaves de API por provedor.',
          'Lê automaticamente o catálogo models.json do GitHub Gist e permite troca instantânea de modelo sem reiniciar o servidor.'
        ]
      }
    ]
  },
  {
    id: 'paralelismo',
    icon: '⚡',
    badge: 'FAN-OUT / JOIN',
    title: '2. Motor Paralelo (Fan-Out / Join) & Fila Persistente com Retry',
    summary: 'Execução simultânea de especialistas e fila PostgreSQL tolerante a falhas com Exponential Backoff.',
    blocks: [
      {
        heading: 'Execução Paralela & Barreira de Junção (fanOutJoinEngine.ts)',
        items: [
          'Fan-Out (Ramificação): Um gatilho ou especialista pode disparar vários agentes simultaneamente via Promise.allSettled (até 4 ramos paralelos com timeout individual de 45s).',
          'Nó Join (join_agent_slug): Funciona como barreira de encontro em grafos diamante — aguarda todos os ramos paralelos terminarem, empacota os resultados e entrega o resumo unificado ao especialista final (ex.: B3 + Agenda + Gmail -> Especialista WhatsApp).',
          'Pipeline Sequencial (esteiraEspecialistas.ts): Encadeamento linear via next_agent_slug com repasse acumulado de contexto e trava anti-loop (visitedSlugs).'
        ]
      },
      {
        heading: 'Fila Persistente no PostgreSQL (job_queue + queueRepository.ts)',
        items: [
          'Processamento assíncrono usando FOR UPDATE SKIP LOCKED direto no PostgreSQL (sem consumir RAM adicional com Redis).',
          'Retry com Exponential Backoff: Até 3 tentativas automáticas (max_attempts = 3) com espera progressiva de 15s -> 45s -> 135s quando APIs externas oscilam.',
          'Dead Letter Queue: Tarefas que falham após 3 tentativas ficam registradas com last_error e podem ser reprocessadas via POST /api/v1/queue/jobs/:id/retry.'
        ]
      }
    ]
  },
  {
    id: 'memoria',
    icon: '🧬',
    badge: '4 CAMADAS + GRAFO',
    title: '3. Memória Cognitiva em 4 Camadas & Grafo de Conhecimento',
    summary: 'Curto Prazo, Médio Prazo (Episódica), Longo Prazo (RAG Vetorial) e Grafo Relacional Multi-Salto.',
    blocks: [
      {
        heading: 'As 3 Camadas Temporais (AbaMemoria.vue & memoryConsolidationService.ts)',
        items: [
          '⚡ Camada 1 — Curto Prazo (jarvis_chat_memory): Histórico imediato da sessão atual + memória técnica por especialista (specialist_context_memory).',
          '⏳ Camada 2 — Médio Prazo (jarvis_episodic_memory): Tarefas ativas, listas e lembretes com expiração automática por categoria (contexto_semanal = 21 dias, tarefa_ativa = 45 dias, projeto = 180 dias).',
          '🏛️ Camada 3 — Longo Prazo (vector_documents + contatos_agenda): Base permanente com busca híbrida (pgvector / cosseno), Document Loader visual (PDF, CSV, DOCX, TXT) e agenda sincronizada.',
          'Consolidação Autônoma: Detecta hábitos ou fatos citados 3 ou mais vezes em 14 dias no Médio Prazo e pergunta proativamente se deseja promovê-los ao Longo Prazo.'
        ]
      },
      {
        heading: 'Camada 4 — Grafo de Conhecimento Relacional (knowledge_nodes & knowledge_edges)',
        items: [
          'Mapeia entidades duráveis e seus vínculos (família, médicos, ativos da carteira B3, cômodos e dispositivos da casa) através da meta-tool gerenciar_grafo_conhecimento.',
          'Upsert Inteligente: Verifica se a entidade já existe no PostgreSQL antes de gravar — cria se for nova ou faz merge de atributos JSONB sem apagar dados antigos.',
          'Travessia de 2 Saltos: Injeta automaticamente no prompt do JARVIS o subgrafo relacionado à pergunta para responder consultas indiretas sem alucinação.'
        ]
      }
    ]
  },
  {
    id: 'economia',
    icon: '🚀',
    badge: '< 15 MS / 0 TOKENS',
    title: '4. Aceleração & Economia: Cache Semântico & Vigilante por Delta',
    summary: 'Respostas em menos de 15 ms sem LLM para perguntas repetidas e monitoramento por hash SHA-256.',
    blocks: [
      {
        heading: 'Cache Semântico de Rotas (semanticRouteCacheService.ts)',
        items: [
          'Calcula um vetor léxico FNV-1a normalizado de 128 dimensões em Node.js (0 ms e 0 tokens externos).',
          'Cache Hit (< 15 ms): Perguntas idênticas ou parafraseadas com similaridade >= 0,92 retornam direto do PostgreSQL sem acionar a API de LLM.',
          'Segurança e Frescor: Comandos com efeito colateral (WhatsApp, e-mail, PIX, abrir app, agendar, cotação ao vivo) nunca são cacheados, e qualquer gravação na memória invalida o cache automaticamente.'
        ]
      },
      {
        heading: 'Vigilante Silencioso por Delta / Diff (deltaWatcherService.ts)',
        items: [
          'Monitora páginas web ou endpoints REST calculando hash SHA-256 na tabela state_snapshots (tool vigiar_mudanca_estado).',
          'Enquanto o conteúdo permanecer idêntico, o custo de IA é ZERO; no momento em que houver alteração real, devolve o comparativo Antes vs. Depois.'
        ]
      }
    ]
  },
  {
    id: 'voz',
    icon: '🎙️',
    badge: 'VOZ LOCAL + 256D',
    title: '5. Voz Neural Local, Sentinela Always-On & Biometria Vocal 256D',
    summary: 'Transcrição Whisper em RAM, síntese Kokoro-82M / Edge-TTS e reconhecimento biométrico de locutor.',
    blocks: [
      {
        heading: 'Ouvido e Voz Residentes na VM (whisper_worker.py & tts_worker.py)',
        items: [
          'Transcrição Local: Motor faster-whisper mantido pré-carregado em RAM para resposta rápida, com filtro VAD acústico e correção fonética automática (Jarbas/Jarves -> Jarvis).',
          'Síntese Neural Híbrida: Gera voz natural em português via Kokoro-82M local (sem depender de internet) ou Microsoft Edge-TTS (pt-BR-AntonioNeural) com ajuste de cadência e timbre.',
          'Biometria Vocal 256D (Resemblyzer): Extrai a assinatura matemática de 256 dimensões da voz do locutor para identificar o administrador e filtrar vozes da TV ou de visitas.'
        ]
      },
      {
        heading: 'Sentinela de Segundo Plano no PC (scripts/jarvis_sentinel.py)',
        items: [
          'Escuta contínua em blocos de 250 ms (16 kHz) com consumo inferior a 1% de CPU em repouso.',
          'Suporta ativação direta ("Jarvis, qual a cotação de PETR4?") ou modo vigília de 8 segundos após dizer apenas "Jarvis", anexando frame da webcam (OpenCV) para o Crachá Biométrico.'
        ]
      }
    ]
  },
  {
    id: 'proatividade',
    icon: '⏰',
    badge: 'AUTOMAÇÃO 24/7',
    title: '6. Automação Proativa: Schedule Trigger (Cron), Error Trigger & Watchdog',
    summary: 'Disparos agendados por especialista, autodepuração de falhas e supervisão contínua.',
    blocks: [
      {
        heading: 'Schedule Trigger Dinâmico (scheduleTriggerService.ts)',
        items: [
          'Avaliador nativo de expressões Cron de 5 campos (minuto, hora, dia_do_mes, mes, dia_da_semana) suportando intervalos (1-5, MON-FRI), passos (*/5) e listas.',
          'Permite programar múltiplos horários por especialista direto na aba Especialistas Dinâmicos, gravando cada execução em schedule_execution_logs.'
        ]
      },
      {
        heading: 'Error Trigger & Agent Watchdog',
        items: [
          'Error Trigger (errorTriggerService.ts): Intercepta falhas de APIs, timeouts ou exceções e despacha o diagnóstico com stack trace para fluxos supervisores.',
          'Agent Watchdog (agentWatchdogService.ts): Verifica periodicamente a disponibilidade dos especialistas e conectores cadastrados.'
        ]
      }
    ]
  },
  {
    id: 'dispositivos',
    icon: '🌐',
    badge: 'WS + ANDROID/TV/WATCH',
    title: '7. Malha Multi-Dispositivo (/ws), WebMCP & Apps Nativos',
    summary: 'Barramento WebSocket sináptico em tempo real, controle visual da interface e APKs Capacitor.',
    blocks: [
      {
        heading: 'Barramento Sináptico WebSocket (/ws) & WebMCP',
        items: [
          'Cérebro 3D Vivo (brainSocketService.ts): Transmite pulsos visuais de neurotransmissores em tempo real (Acetilcolina, Dopamina, Serotonina, Adrenalina, Glutamato, GABA e Cortisol) conforme cada etapa executa.',
          'WebMCP Dinâmico (webMcpService.ts): Permite comandar a própria interface web por voz ou chat (navegar entre abas, abrir painéis e acionar controles).'
        ]
      },
      {
        heading: 'Ecossistema Nativo Android (JARVIS Core — Capacitor)',
        items: [
          'Smartphone (jarvis.apk — Galaxy S25): Configurado como Assistente Digital Padrão (ACTION_ASSIST), com Serviço de Acessibilidade (ler tela, clicar e digitar), Câmera Headless e ForegroundService 24/7.',
          'Smart TV (jarvis-tv.apk) & Smartwatch (jarvis-watch.apk): Builds dedicados para Android TV (LEANBACK_LAUNCHER) e Wear OS (build_phone.sh, build_tv.sh, build_watch.sh).',
          'Live Remote WebDir: Os APKs carregam a interface direto da VM Oracle, aplicando melhorias de telas e agentes instantaneamente sem precisar recompilar ou reinstalar o APK.'
        ]
      }
    ]
  },
  {
    id: 'conectores',
    icon: '🔌',
    badge: 'HUB UNIVERSAL',
    title: '8. Conectores Universais, Webhooks, Home Assistant & Workspace',
    summary: 'Despachante agnóstico para casa inteligente, Google Workspace, WhatsApp, B3 e servidores SSH.',
    blocks: [
      {
        heading: 'Despachantes Nativos (executorConectorApi.ts & integrationService.ts)',
        items: [
          '🏠 Home Assistant (executar_servico_home_assistant): Lê /api/states em tempo real e aciona domínios (light, switch, climate, script, scene) por linguagem natural ou rotinas automáticas.',
          '☁️ Google Workspace (executar_chamada_google_workspace): Opera Gmail, Google Calendar (com parser de data BR DD/MM/YYYY e fuso -04:00) e Google Drive com renovação automática OAuth2.',
          '🌍 HTTP Universal (executar_requisicao_http_universal): Conecta Evolution API (WhatsApp), Telegram, Brapi (ações/FIIs B3), Finnhub, Notion, Trello e APIs REST/GraphQL.',
          '🖥️ Nó SSH Remoto (documentSshController.ts): Executa comandos e ingere logs de servidores Linux/OCI direto no RAG.'
        ]
      },
      {
        heading: 'Rotas de Webhook de Entrada',
        items: [
          'POST /api/v1/webhook/ingress: Entrada universal com triagem inteligente pelo Cérebro Central JARVIS.',
          'POST /api/v1/webhook/test/:slug e POST /api/v1/webhook/prod/:slug: Disparo direto em um especialista específico em modo de teste ou produção.'
        ]
      }
    ]
  },
  {
    id: 'seguranca',
    icon: '🛡️',
    badge: 'AES-256 + FINOPS',
    title: '9. Segurança, RBAC, Backups AES-256 & Observabilidade FinOps',
    summary: 'Autenticação JWT/HMAC, backups criptografados automáticos, rollback de prompts e métricas.',
    blocks: [
      {
        heading: 'Governança & Proteção de Dados (securityMiddleware.ts & securityGovernanceService.ts)',
        items: [
          'Blindagem de Acesso: Autenticação JWT (HS256), validação HMAC-SHA256 para webhooks de produção, hash scrypt para senhas e trava RBAC contra comandos destrutivos sem confirmação.',
          'Backups Automáticos AES-256: Gera snapshots criptografados (backups/jarvis-backup-*.enc) na inicialização e a cada 24 horas contendo agentes, configurações, conectores e histórico de prompts.'
        ]
      },
      {
        heading: 'Observabilidade, FinOps & Rollback (/api/v1/observability)',
        items: [
          'GET /api/v1/observability/finops: Consolida execuções, latência média (ms) e taxa de erro por especialista nos últimos 7 dias.',
          'POST /api/v1/observability/prompt-rollback/:id: Restaura com 1 clique qualquer versão anterior salva na tabela prompt_versions.',
          'GET /knowledge-graph e GET /route-cache: Endpoints dedicados para inspecionar ou limpar nós do grafo e entradas do cache semântico.'
        ]
      }
    ]
  },
  {
    id: 'manutencao',
    icon: '🛠️',
    badge: 'GUIA PRÁTICO',
    title: '10. Guia Rápido de Manutenção, Arquivos-Chave & Recuperação',
    summary: 'Operação Zero-Code no painel, mapa de código-fonte e comandos de atualização na VM Oracle.',
    blocks: [
      {
        heading: 'O que Você Faz Sem Tocar em Código (Zero-Code)',
        items: [
          'Criar ou editar especialistas, alterar modelos/chaves de IA, configurar expressões Cron, cadastrar novos conectores HTTP/MCP e gerenciar as 4 camadas de memória diretamente aqui em /settings.html.'
        ]
      },
      {
        heading: 'Mapa dos Arquivos Principais (~/meu-n8n-backend)',
        items: [
          'src/server.ts: Servidor Express, WebSockets e registro de rotas API.',
          'src/services/orchestratorService.ts + src/services/orchestrator/: Núcleo SNC, catálogo e execução de pipelines.',
          'src/models/databaseSetup.ts: Criação e migração automática das tabelas no PostgreSQL.',
          'src/frontend/App.vue e src/frontend/SettingsApp.vue: Interface neural 3D e painel administrativo.'
        ]
      },
      {
        heading: 'Comandos Essenciais na VM Oracle (Termius)',
        items: [
          'Atualizar apenas o painel visual: npm run build:frontend && pm2 restart all --update-env',
          'Atualizar backend e frontend juntos: npm run build && npm run build:frontend && pm2 restart all --update-env',
          'Verificar logs em tempo real: pm2 logs --lines 50'
        ],
        tip: 'Em caso de restauração de emergência, os snapshots criptografados ficam salvos em ~/meu-n8n-backend/backups/ protegidos pela BACKUP_ENCRYPTION_KEY do arquivo .env.'
      }
    ]
  }
];

const secoesFiltradas = computed(() => {
  const termo = busca.value.trim().toLowerCase();
  if (!termo) return secoesManual;
  return secoesManual.filter((sec) => {
    const inHeader =
      sec.title.toLowerCase().includes(termo) ||
      sec.summary.toLowerCase().includes(termo) ||
      sec.badge.toLowerCase().includes(termo);
    if (inHeader) return true;
    return sec.blocks.some(
      (b) =>
        b.heading.toLowerCase().includes(termo) ||
        b.items.some((item) => item.toLowerCase().includes(termo)) ||
        (b.tip && b.tip.toLowerCase().includes(termo))
    );
  });
});
</script>

<style scoped>
* {
  box-sizing: border-box;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 18px;
  border-bottom: 1px solid #1e293b;
  padding-bottom: 16px;
}

.section-header h1 {
  margin: 0 0 6px 0;
  font-size: 1.35rem;
  color: #f8fafc;
}

.section-header p {
  margin: 0;
  color: #94a3b8;
  font-size: 0.88rem;
}

.header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.btn-secondary {
  background: #1e293b;
  color: #e2e8f0;
  border: 1px solid #334155;
  padding: 8px 14px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 0.8rem;
  font-weight: 600;
  transition: all 0.2s;
}

.btn-secondary:hover {
  border-color: #38bdf8;
  color: #38bdf8;
}

.search-bar-wrap {
  display: flex;
  gap: 10px;
  margin-bottom: 18px;
}

.search-input {
  flex: 1;
  padding: 11px 14px;
  background: #0f172a;
  border: 1px solid #334155;
  border-radius: 10px;
  color: #f8fafc;
  font-size: 0.88rem;
}

.search-input:focus {
  outline: none;
  border-color: #38bdf8;
}

.clear-search-btn {
  background: rgba(239, 68, 68, 0.15);
  color: #f87171;
  border: 1px solid #ef4444;
  border-radius: 10px;
  padding: 0 14px;
  cursor: pointer;
  font-size: 0.8rem;
  font-weight: 600;
}

.accordion-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.accordion-card {
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 12px;
  overflow: hidden;
  transition: border-color 0.2s;
}

.accordion-card:hover,
.accordion-card.expanded {
  border-color: #38bdf8;
}

.accordion-header {
  width: 100%;
  background: transparent;
  border: none;
  padding: 16px 20px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  cursor: pointer;
  text-align: left;
  color: #f8fafc;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.sec-icon {
  font-size: 1.65rem;
  flex-shrink: 0;
}

.sec-titles {
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.title-row h3 {
  margin: 0;
  font-size: 1.02rem;
  color: #38bdf8;
}

.status-badge {
  font-size: 0.68rem;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(34, 197, 94, 0.14);
  color: #4ade80;
  border: 1px solid rgba(34, 197, 94, 0.4);
}

.sec-summary {
  margin: 4px 0 0 0;
  font-size: 0.82rem;
  color: #94a3b8;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.expand-pill {
  font-size: 0.76rem;
  font-weight: 600;
  padding: 5px 10px;
  border-radius: 8px;
  background: #020617;
  border: 1px solid #334155;
  color: #cbd5e1;
}

.accordion-card.expanded .expand-pill {
  border-color: #38bdf8;
  color: #38bdf8;
}

.chevron-icon {
  font-size: 1.1rem;
  color: #38bdf8;
  transition: transform 0.2s ease;
}

.chevron-icon.rotated {
  transform: rotate(180deg);
}

.accordion-body {
  padding: 6px 20px 20px 20px;
  border-top: 1px solid #1e293b;
  background: #090f1d;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.detail-block {
  padding-top: 10px;
}

.detail-block h4 {
  margin: 0 0 8px 0;
  font-size: 0.92rem;
  color: #e2e8f0;
}

.detail-block ul {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  color: #cbd5e1;
  font-size: 0.85rem;
  line-height: 1.55;
}

.tip-box {
  margin-top: 10px;
  padding: 10px 12px;
  background: rgba(2, 132, 199, 0.12);
  border-left: 3px solid #38bdf8;
  border-radius: 6px;
  font-size: 0.82rem;
  color: #bae6fd;
}

.empty-search {
  text-align: center;
  padding: 28px;
  color: #64748b;
  background: #0f172a;
  border: 1px dashed #334155;
  border-radius: 12px;
  font-size: 0.88rem;
}

@media (max-width: 768px) {
  .accordion-header {
    padding: 14px;
    flex-direction: column;
    align-items: flex-start;
  }

  .header-right {
    width: 100%;
    justify-content: flex-end;
  }

  .accordion-body {
    padding: 6px 14px 16px 14px;
  }
}

.dl-manual-card { margin-top: 18px; background: rgba(15, 23, 42, 0.9); border: 1.5px solid rgba(34, 211, 238, 0.4); border-radius: 14px; padding: 16px; color: #f1f5f9; }
.dl-head h3 { margin: 0 0 6px; font-size: 1.02rem; color: #22d3ee; }
.dl-head p { margin: 0 0 12px; font-size: 0.84rem; color: #94a3b8; }
.dl-head code { background: #020617; color: #38bdf8; padding: 2px 6px; border-radius: 4px; }
.dl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.dl-item { background: rgba(30, 41, 59, 0.72); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 6px; }
.dl-badge { align-self: flex-start; background: rgba(16, 185, 129, 0.16); border: 1px solid rgba(52, 211, 153, 0.4); color: #6ee7b7; font-size: 0.72rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
.dl-item strong { font-size: 0.9rem; color: #f8fafc; }
.dl-item p { margin: 0; font-size: 0.78rem; color: #94a3b8; line-height: 1.4; flex: 1; }
.dl-row-btns { display: flex; gap: 6px; }
.dl-btn { display: inline-block; text-align: center; background: linear-gradient(135deg, #0284c7, #2563eb); color: #fff; text-decoration: none; font-size: 0.78rem; font-weight: 700; padding: 8px 10px; border-radius: 8px; margin-top: 4px; }
.dl-btn-sec { display: inline-block; text-align: center; background: #0f172a; color: #38bdf8; border: 1px solid #38bdf8; text-decoration: none; font-size: 0.78rem; font-weight: 700; padding: 8px 10px; border-radius: 8px; margin-top: 4px; }

</style>
