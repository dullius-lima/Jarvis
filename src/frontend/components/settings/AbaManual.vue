<template>
  <section class="tab-section">
    <header class="section-header">
      <div>
        <h1>📘 Manual Completo de Operação &amp; Arquitetura do Ecossistema</h1>
        <p>Documentação detalhada de todas as funcionalidades ativas do JARVIS &amp; n8n: Voz em Streaming, Home Assistant, Rede &amp; Nós IP, Visão Computacional, APIs e Memórias.</p>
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
        placeholder="🔍 Buscar no manual (ex: Home Assistant, Câmeras, Rede, Sub-rede, API, Gist, Sensibilidade, APK, Backup)..."
      />
      <button v-if="busca" type="button" @click="busca = ''" class="clear-search-btn">✕ Limpar</button>
    </div>

    <!-- LISTA DE 12 MÓDULOS EXPANSÍVEIS (ACORDEÃO COMPACTO) -->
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
              <li v-for="(item, i) in bloco.items" :key="i" v-html="item"></li>
            </ul>
            <div v-if="bloco.code" class="code-box">
              <pre><code>{{ bloco.code }}</code></pre>
            </div>
            <div v-if="bloco.tip" class="tip-box">
              <strong>💡 Orientação Operacional:</strong> {{ bloco.tip }}
            </div>
          </div>
        </div>
      </article>

      <div v-if="secoesFiltradas.length === 0" class="empty-search">
        Nenhum módulo encontrado para "{{ busca }}". Tente outro termo ou limpe o filtro.
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, reactive, computed } from 'vue';

interface ManualBlock {
  heading: string;
  items: string[];
  code?: string;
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
    summary: 'Orquestrador modular Node.js/TypeScript com roteamento Multi-LLM, cascata econômica e GitHub Gist.',
    blocks: [
      {
        heading: 'Sistema Nervoso Central (SNC — src/services/orchestratorService.ts)',
        items: [
          '<strong>Núcleo Modular:</strong> Dividido em <code>brainConfigAndUtils.ts</code> (credenciais e variáveis), <code>catalogAndDatabase.ts</code> (catálogo dinâmico), <code>brainMetaTools.ts</code> (auto-criação) e <code>llmAndPipelineRunner.ts</code> (raciocínio e pipelines).',
          '<strong>Fluxo de Decisão Seguro:</strong> Carrega primeiro 100% das 4 camadas de memória e dispara as ferramentas/subagentes necessários antes de iniciar qualquer resposta falada, eliminando alucinações ou falsas confirmações.',
          '<strong>Auto-Evolução Nativa:</strong> Possui as meta-ferramentas <code>create_or_update_ai_agent</code> e <code>create_or_update_tool_connector</code> para criar especialistas e APIs sob demanda por comando de voz ou chat.'
        ]
      },
      {
        heading: 'Hub Multi-LLM & Atualização Automática via GitHub Gist',
        items: [
          '<strong>Provedores Homologados:</strong> Groq, Google Gemini, OpenAI, DeepSeek, OpenRouter, Hugging Face e Ollama (100% local offline), com chaves isoladas por provedor no PostgreSQL.',
          '<strong>Catálogo Dinâmico (models.json):</strong> Lê automaticamente o JSON do GitHub Gist (sem hash fixo de revisão e sem cache) sempre que o painel abre ou ao clicar em <strong>🔄 Atualizar Modelos do GitHub Gist</strong>.',
          '<strong>Inserção Manual (CUSTOM_INPUT):</strong> Permite digitar o ID exato de qualquer modelo recém-lançado sem sobrescrever configurações personalizadas já salvas.'
        ],
        tip: 'Mantenha o Cérebro Central em um modelo rápido de Tool Calling (como Llama 3.3 70B ou DeepSeek V3) e delegue tarefas objetivas para nós code e api de custo zero.'
      }
    ]
  },
  {
    id: 'home_assistant',
    icon: '🏠',
    badge: 'AUTOMAÇÃO + AUDITORIA',
    title: '2. Home Assistant: Controle por Voz, Webhooks & Auditoria Anti-Loop',
    summary: 'Descoberta automática de 60+ entidades, despacho universal de serviços, rest_command e nó determinístico.',
    blocks: [
      {
        heading: 'Despachante Universal (executar_servico_home_assistant)',
        items: [
          '<strong>Leitura em Tempo Real (/api/states):</strong> Consulta estados de luzes (<code>light.*</code>), interruptores (<code>switch.*</code>), ares-condicionados (<code>climate.*</code>), sensores (<code>sensor.*</code>, <code>binary_sensor.*</code>), câmeras (<code>camera.*</code>) e cenas (<code>scene.*</code> / <code>script.*</code>).',
          '<strong>Acionamento Agnóstico:</strong> Recebe <code>domain</code>, <code>service</code> e <code>service_data</code> (incluindo múltiplas entidades simultâneas, temperatura alvo, <code>hvac_mode</code>, <code>fan_mode</code> e <code>swing_mode</code>) sem precisar alterar código TypeScript ao parear novos aparelhos.',
          '<strong>Protocolo de Auditoria com Trava Anti-Loop (Máx. 1 Retry):</strong> Após enviar um comando, o sistema consulta o estado real do dispositivo. Se não mudou, repete o comando <strong>no máximo 1 única vez</strong>; se persistir sem alteração, informa claramente ao usuário sem entrar em loop.'
        ]
      },
      {
        heading: 'Modo Determinístico Custo Zero (Nó Code)',
        items: [
          '<strong>Execução em Milissegundos:</strong> O Especialista Residencial pode operar em modo <strong>💻 Nó de Script JavaScript (code)</strong> com mapa de sinônimos (ex.: "quarto do casal", "quarto da neném", "modo economia"), consumindo <strong>0 tokens de IA</strong> e funcionando mesmo se APIs externas estiverem offline.'
        ]
      },
      {
        heading: 'Gatilhos Proativos do Home Assistant para o JARVIS (rest_command)',
        items: [
          'Permite que sensores de presença, portas ou câmeras no Home Assistant disparem alertas ou rotinas no JARVIS via HTTP POST local (<code>http://127.0.0.1:3333</code>).'
        ],
        code: `rest_command:
  jarvis_agente_direto:
    url: "http://127.0.0.1:3333/api/v1/webhook/agents/{{ slug }}"
    method: POST
    headers:
      Content-Type: "application/json"
    payload: '{"evento":"{{ evento }}","entidade":"{{ entidade }}","estado":"{{ estado }}","query":"{{ mensagem }}"}'
  jarvis_cerebro_ingress:
    url: "http://127.0.0.1:3333/api/v1/webhook/ingress"
    method: POST
    headers:
      Content-Type: "application/json"
    payload: '{"identityToken":"Matheus-Admin","sensorData":{"source":"home_assistant_webhook","textPrompt":"{{ prompt }}"}}'`,
        tip: 'Se o Home Assistant rodar em container Docker sem File Editor, adicione o bloco acima no configuration.yaml da pasta montada em /config e reinicie o container (docker restart homeassistant).'
      }
    ]
  },
  {
    id: 'rede_e_nos',
    icon: '🌐',
    badge: 'REDE + CÂMERAS 👁️',
    title: '3. Rede & Nós IP, Migração de Sub-rede & Visão Computacional',
    summary: 'Varredura unificada da rede/Tailscale, conversão em Nó 1-clique, polígonos duplos e auto-sync de câmeras.',
    blocks: [
      {
        heading: 'Auto-Discovery de Dispositivos (Aba 🌐 Rede & Nós IP — /api/v1/network-nodes)',
        items: [
          '<strong>Escaneamento Unificado (🔍 Escanear Rede):</strong> Detecta simultaneamente aparelhos conectados sob o <strong>mesmo IP público</strong> (malha WebSocket <code>/ws</code>), dispositivos na <strong>rede local / túnel Tailscale</strong> (ex.: <code>192.168.3.0/24</code>) e todas as entidades ativas do Home Assistant.',
          '<strong>Conversão em Nó com 1 Toque (🔌 Conectar como Nó):</strong> Registra câmeras, NVRs, roteadores ou servidores na tabela <code>external_connectors</code>, exibindo-os no Grafo 3D e liberando-os como ferramentas para qualquer agente.',
          '<strong>Migração em Lote de Sub-rede:</strong> Ao trocar de roteador (ex.: migrar de <code>192.168.3.x</code> para <code>192.168.31.x</code>), atualiza todos os IPs cadastrados de uma só vez diretamente pelo painel, sem abrir o Termius.'
        ]
      },
      {
        heading: 'Auto-Descoberta de Câmeras & Selo 👁️ Sincronizado à Visão do JARVIS',
        items: [
          '<strong>Sincronização Automática:</strong> Toda nova câmera <code>camera.*</code> adicionada no Home Assistant é detectada dinamicamente via <code>/api/states</code> pelo <code>sensoryRouterService.ts</code> e pelo motor de perímetro (<code>jarvis-perimeter</code> na porta 8765), sem edição manual de código.',
          '<strong>Indicador Visual de Status:</strong> Cada câmera vinculada exibe o selo verde <strong>👁️ Sincronizado à Visão do JARVIS</strong> na aba Rede & Nós IP, confirmando que está ativa tanto para perguntas por voz (ex.: <em>"Jarvis, tem alguém no portão?"</em>) quanto para vigilância contínua.'
        ]
      },
      {
        heading: 'Limites Poligonais Duplos & Filtro Anti-Cachorro',
        items: [
          '<strong>Duas Zonas Independentes (🟦 Limite 1 e 🟪 Limite 2):</strong> Permite desenhar diretamente sobre a foto ao vivo da câmera até duas áreas de detecção independentes com chaves <strong>Ativo / Off</strong> individuais.',
          '<strong>Filtro Anti-Cachorro:</strong> Ignora movimentos de baixa altura/porte dentro do perímetro definido, disparando alertas apenas para pessoas ou veículos relevantes.'
        ],
        tip: 'Sempre que ajustar os vértices do polígono sobre a imagem da câmera, toque em 💾 Salvar Limites no App para sincronizar imediatamente com o serviço jarvis-perimeter (POST /config).'
      }
    ]
  },
  {
    id: 'nos_api_mcp',
    icon: '🔌',
    badge: '4 TIPOS DE NÓS',
    title: '4. Nós API, MCP, Code, LLM & Variáveis Dinâmicas',
    summary: 'Como criar, parametrizar, autenticar e testar qualquer integração externa no padrão n8n.',
    blocks: [
      {
        heading: 'Os 4 Tipos de Nós de Execução (ai_agents)',
        items: [
          '<strong>🤖 Cognitivo (llm):</strong> Agente com raciocínio de IA, System Prompt dedicado, temperatura ajustável e múltiplas ferramentas (checkboxes) vinculadas.',
          '<strong>⚡ Determinístico (code):</strong> Executa código JavaScript/TypeScript isolado no Node.js (<code>AsyncFunction(\'payload\', \'env\', ...)</code>) em milissegundos e com <strong>0 tokens</strong>.',
          '<strong>🌐 Integração Externa (api):</strong> Conector HTTP universal (<code>GET</code>, <code>POST</code>, <code>PUT</code>, <code>DELETE</code>) e GraphQL com injeção automática de Bearer Token / API Key (Header ou Query String) e campo <strong>Instrução de Resposta</strong> para filtrar o JSON retornado.',
          '<strong>🔌 Servidor MCP (mcp):</strong> Conecta servidores <em>Model Context Protocol</em> (JSON-RPC) com botão <strong>⚡ Testar Conexão MCP</strong> para descobrir ferramentas expostas em tempo real.'
        ]
      },
      {
        heading: 'Variáveis Dinâmicas & Encadeamento (Pipeline)',
        items: [
          '<strong>Interpolação Automática:</strong> Use <code>{{BASE_URL}}</code> para apontar automaticamente para o IP e porta ativos do servidor, e <code>{{query}}</code>, <code>{{symbol}}</code> ou <code>{{prompt}}</code> nas URLs e payloads JSON.',
          '<strong>Encadeamento Sequencial (next_agent_slug):</strong> Permite ligar um nó ao próximo (ex.: Nó API B3 ➔ Nó Code Bazin ➔ Especialista WhatsApp) repassando a saída acumulada com trava anti-loop (<code>visitedSlugs</code>).'
        ]
      },
      {
        heading: 'Conectores Nativos Prontos & Webhooks de Entrada',
        items: [
          '<strong>Google Workspace:</strong> Gmail (leitura, envio, lixeira), Google Calendar (parser nativo de datas BR <code>DD/MM/YYYY</code> e fuso <code>-04:00</code>) e Google Drive com renovação OAuth2 automática.',
          '<strong>Mercado Financeiro, Mensageria & SSH:</strong> Brapi (ações/FIIs B3), Finnhub, Evolution API (WhatsApp), Telegram Bot, Broker MQTT e Nó SSH remoto (<code>documentSshController.ts</code>).',
          '<strong>Rotas de Entrada (Webhooks):</strong> <code>POST /api/v1/webhook/ingress</code> (triagem pelo JARVIS), <code>POST /api/v1/webhook/test/:slug</code> e <code>POST /api/v1/webhook/prod/:slug</code> (execução direta no especialista).'
        ],
        tip: 'Antes de salvar uma nova chave de IA ou conector externo, use sempre o botão ⚡ Testar Conexão / Testar Chave para validar a autenticação em tempo real.'
      }
    ]
  },
  {
    id: 'voz_streaming',
    icon: '🎙️',
    badge: 'STREAMING + 256D',
    title: '5. Voz em Streaming Frase a Frase, Biometria 256D & Sensibilidade',
    summary: 'Locução imediata sem esperar o texto inteiro, Whisper em RAM, bloqueio Anti-TV e guia de 50% a 250%.',
    blocks: [
      {
        heading: 'Streaming de Voz Frase a Frase (voiceStreamService.ts)',
        items: [
          '<strong>Trava Anti-Alucinação:</strong> O JARVIS aguarda 100% da leitura da memória e do retorno dos subagentes antes de falar a primeira palavra.',
          '<strong>Corte Imediato por Sentença:</strong> Assim que a resposta final começa a ser formada, um buffer de segurança valida que não é JSON cru e envia cada frase completa (<code>.</code>, <code>!</code>, <code>?</code>) direto ao worker TTS em RAM, tocando a 1ª frase pelo WebSocket <code>/ws</code> enquanto as próximas ainda estão sendo sintetizadas.'
        ]
      },
      {
        heading: 'Ouvido Local em RAM, Sentinela & Biometria Vocal 256D',
        items: [
          '<strong>Transcrição Híbrida:</strong> Groq Whisper Turbo na nuvem com fallback automático para <code>faster-whisper</code> residente em RAM (<code>whisper_worker.py</code>) e correção fonética automática.',
          '<strong>Biometria Vocal (Resemblyzer 256D):</strong> Compara o timbre de voz com os perfis cadastrados da família para autenticar o administrador e ignorar vozes vindas da TV.'
        ]
      },
      {
        heading: 'Guia de Sensibilidade do Microfone (50% a 250% — Aba Modos e Áudio)',
        items: [
          '<strong>🔇 50% a 80% — Anti-Ruído (Recomendado: 70%):</strong> Ideal para sala com TV ligada, música ambiente, ar-condicionado forte ou carro (até 50 cm do aparelho).',
          '<strong>⚖️ 90% a 130% — Equilibrado (Recomendado: 130%):</strong> Uso diário na mesa de trabalho ou escritório (0,5 m a 1,5 m) captando voz natural sem amplificar ruídos leves.',
          '<strong>🎙️ 140% a 180% — Voz Suave (Recomendado: 160%–170%):</strong> Quarto ou ambiente silencioso falando em tom normal ou baixo (1,5 m a 3 m).',
          '<strong>📡 190% a 250% — Máxima (Recomendado: 230%):</strong> Longo alcance no cômodo (3 m a 5 m) ou sussurro à noite. Combine com o <strong>Bloqueio Anti-TV</strong> se houver pessoas falando perto.'
        ]
      }
    ]
  },
  {
    id: 'paralelismo',
    icon: '⚡',
    badge: 'FAN-OUT / JOIN',
    title: '6. Motor Paralelo (Fan-Out / Join) & Fila Persistente com Retry',
    summary: 'Execução simultânea de especialistas e fila PostgreSQL tolerante a falhas com Exponential Backoff.',
    blocks: [
      {
        heading: 'Execução Paralela & Barreira de Junção (fanOutJoinEngine.ts)',
        items: [
          '<strong>Fan-Out (Ramificação):</strong> Dispara até 4 especialistas simultaneamente via <code>Promise.allSettled</code> (com timeout individual de 45s) para consultas independentes.',
          '<strong>Nó Join (join_agent_slug):</strong> Aguarda todos os ramos paralelos terminarem, consolida os resultados e entrega o pacote unificado ao nó final (ex.: B3 + Agenda + Gmail ➔ Resumo no WhatsApp).'
        ]
      },
      {
        heading: 'Fila PostgreSQL (job_queue) & Dead Letter Queue',
        items: [
          '<strong>Sem Consumo Extra de RAM:</strong> Usa <code>FOR UPDATE SKIP LOCKED</code> nativo do PostgreSQL em vez de Redis.',
          '<strong>Retry Automático:</strong> Executa até 3 tentativas com <em>Exponential Backoff</em> (15s ➔ 45s ➔ 135s) e permite reprocessamento manual via <code>POST /api/v1/queue/jobs/:id/retry</code>.'
        ]
      }
    ]
  },
  {
    id: 'memoria',
    icon: '🧬',
    badge: '4 CAMADAS + VISÃO',
    title: '7. Memória Cognitiva em 4 Camadas, Grafo & Memórias Visuais',
    summary: 'Curto Prazo, Médio Prazo (Episódica), Longo Prazo (RAG), Grafo de 2 Saltos e Perfis/Placas.',
    blocks: [
      {
        heading: 'As 4 Camadas Cognitivas (Aba 🗂️ Memória Neural)',
        items: [
          '<strong>⚡ Camada 1 — Curto Prazo (jarvis_chat_memory):</strong> Contexto imediato da sessão atual + memória técnica individual por especialista.',
          '<strong>⏳ Camada 2 — Médio Prazo (jarvis_episodic_memory):</strong> Listas, lembretes e tarefas com expiração automática (<code>contexto_semanal</code>: 21d, <code>tarefa_ativa</code>: 45d, <code>projeto</code>: 180d) e consolidação proativa quando citado &ge; 3 vezes em 14 dias.',
          '<strong>🏛️ Camada 3 — Longo Prazo (vector_documents + Agenda):</strong> Base permanente com busca vetorial (pgvector / cosseno) e upload visual de PDF, CSV, DOCX, JSON e TXT.',
          '<strong>🕸️ Camada 4 — Grafo Relacional (knowledge_nodes & knowledge_edges):</strong> Mapeia família, médicos, ativos da carteira e dispositivos da casa com travessia automática de 2 saltos.'
        ]
      },
      {
        heading: 'Memórias Visuais & Rotinas Aprendidas (👁️ Visão & Rotinas)',
        items: [
          '<strong>Perfis e Placas:</strong> Exibe residentes, familiares, prestadores e veículos identificados pelas câmeras, com fila de desconhecidos para batizar/promover com 1 toque.',
          '<strong>Rotinas e Passagens:</strong> Registra cronologicamente horários habituais de chegada/saída e alterna automaticamente entre vigília 0 tokens e aprendizagem ativa.'
        ]
      }
    ]
  },
  {
    id: 'economia',
    icon: '🚀',
    badge: '< 15 MS / 0 TOKENS',
    title: '8. Aceleração & Economia: Cache Semântico 128D & Vigilante Delta',
    summary: 'Respostas instantâneas sem gastar API para perguntas repetidas e monitoramento por hash SHA-256.',
    blocks: [
      {
        heading: 'Cache Semântico Léxico 128D (semanticRouteCacheService.ts)',
        items: [
          '<strong>Vetor FNV-1a Local:</strong> Calcula similaridade em Node.js sem chamar API de embeddings; perguntas com similaridade &ge; 0,92 retornam em <strong>&lt; 15 ms</strong>.',
          '<strong>Trava de Segurança:</strong> Comandos que executam ações reais (Home Assistant, WhatsApp, e-mail, agenda, cotações ao vivo) nunca são cacheados, e qualquer gravação na memória invalida o cache automaticamente.'
        ]
      },
      {
        heading: 'Vigilante Silencioso por Delta (deltaWatcherService.ts)',
        items: [
          '<strong>Hash SHA-256 (state_snapshots):</strong> Monitora URLs e APIs periodicamente (<code>vigiar_mudanca_estado</code>) com custo zero de IA enquanto nada muda, acionando a LLM apenas quando há alteração real.'
        ]
      }
    ]
  },
  {
    id: 'proatividade',
    icon: '⏰',
    badge: 'CRON + WATCHDOG',
    title: '9. Automação Proativa: Schedule Trigger (Cron), Error & Watchdog',
    summary: 'Agendamentos recorrentes por especialista, supervisão de falhas e monitoramento de saúde 24/7.',
    blocks: [
      {
        heading: 'Agendador Cron Nativo (scheduleTriggerService.ts)',
        items: [
          '<strong>Expressões de 5 Campos:</strong> Suporta <code>minuto hora dia mês dia_semana</code> (incluindo intervalos <code>1-5</code>, <code>MON-FRI</code> e passos <code>*/5</code>) com múltiplos disparos configuráveis por especialista na aba <strong>🤖 Agentes</strong> e botão <strong>▶ Disparar Agora</strong>.'
        ]
      },
      {
        heading: 'Error Trigger & Agent Watchdog',
        items: [
          '<strong>Error Trigger (errorTriggerService.ts):</strong> Captura exceções ou falhas de API e notifica o fluxo supervisor com diagnóstico completo.',
          '<strong>Agent Watchdog (agentWatchdogService.ts):</strong> Monitora continuamente a integridade dos serviços e conectores.'
        ]
      }
    ]
  },
  {
    id: 'dispositivos',
    icon: '📱',
    badge: 'APPS + WEBMCP',
    title: '10. Dispositivos Nativos (Android, TV, Relógio, PC) & Links Diretos',
    summary: 'Instalação e pareamento em todos os aparelhos, Live Server automático e controle visual WebMCP.',
    blocks: [
      {
        heading: 'Links Diretos de Download dos Instaladores (VM Oracle)',
        items: [
          '📱 <strong>Smartphone Android (Galaxy S25 — Assistente Padrão & Acessibilidade):</strong> <a href="http://163.176.111.18/download/jarvis.apk" target="_blank" style="color:#38bdf8;">http://163.176.111.18/download/jarvis.apk</a>',
          '📺 <strong>Smart TV Android / TCL (Leanback + Botão Microfone):</strong> <a href="http://163.176.111.18/download/jarvis-tv.apk" target="_blank" style="color:#38bdf8;">http://163.176.111.18/download/jarvis-tv.apk</a>',
          '⌚ <strong>Smartwatch Wear OS (Galaxy Watch):</strong> <a href="http://163.176.111.18/download/jarvis-watch.apk" target="_blank" style="color:#38bdf8;">http://163.176.111.18/download/jarvis-watch.apk</a>',
          '💻 <strong>Sentinela Windows / PC (Always-On + Visão Webcam):</strong> <a href="http://163.176.111.18/download/jarvis_sentinel.py" target="_blank" style="color:#38bdf8;">http://163.176.111.18/download/jarvis_sentinel.py</a>'
        ]
      },
      {
        heading: 'Atualização Ao Vivo (Live Server) & Controle WebMCP',
        items: [
          '<strong>Sem Reinstalar APK:</strong> Os aplicativos apontam para o servidor ativo da VM (<code>http://163.176.111.18</code>), atualizando telas, prompts e agentes automaticamente ao reabrir o app.',
          '<strong>WebMCP Visual (webMcpService.ts):</strong> Permite comandar a interface por voz (ex.: <em>"Jarvis, abre a aba Rede e Nós IP"</em> ou <em>"volta para o Cérebro 3D"</em>).'
        ]
      }
    ]
  },
  {
    id: 'seguranca',
    icon: '🛡️',
    badge: 'AES-256 + KNOX GUARD',
    title: '11. Segurança, Guard Bancário Android, Backups AES-256 & FinOps',
    summary: 'Proteção contra aplicativos bancários, JWT/HMAC, backups criptografados 24h e rollback de prompts.',
    blocks: [
      {
        heading: 'Blindagem de Acesso & Guard Bancário (SensitiveAppGuard.java)',
        items: [
          '<strong>Proteção Bancária no Celular:</strong> O serviço de acessibilidade e a esfera flutuante pausam automaticamente ao detectar aplicativos de bancos, carteiras digitais ou ambiente seguro Samsung Knox.',
          '<strong>Autenticação e RBAC:</strong> Tokens JWT (HS256), validação HMAC-SHA256 em webhooks e confirmação explícita para ações críticas.'
        ]
      },
      {
        heading: 'Backups AES-256, FinOps & Rollback de Prompts',
        items: [
          '<strong>Snapshots Criptografados:</strong> Gerados na inicialização e a cada 24h em <code>backups/jarvis-backup-*.enc</code> com chave <code>BACKUP_ENCRYPTION_KEY</code>.',
          '<strong>Observabilidade & Rollback:</strong> Consulte métricas em <code>/api/v1/observability/finops</code> e restaure versões anteriores de prompts em 1 clique via <code>/api/v1/observability/prompt-rollback/:id</code>.'
        ]
      }
    ]
  },
  {
    id: 'manutencao',
    icon: '🛠️',
    badge: 'GITHUB + DEPLOY',
    title: '12. Guia Prático de Manutenção, GitHub & Recuperação',
    summary: 'Operação Zero-Code no painel, rotina de sincronização com GitHub e restauração de contingência.',
    blocks: [
      {
        heading: 'O que Fazer Direto pelo Aplicativo (Zero-Code)',
        items: [
          'Criar/editar especialistas, trocar modelos/chaves de IA, configurar Cron, cadastrar nós de rede/IP, desenhar limites de câmeras, batizar perfis visuais e gerenciar as 4 camadas de memória sem abrir o terminal.'
        ]
      },
      {
        heading: 'Sincronização Padrão VM Oracle ⇄ GitHub (dullius-lima/Jarvis)',
        items: [
          'O arquivo <code>.gitignore</code> bloqueia automaticamente <code>.env</code>, <code>models/</code>, <code>whisper-env/</code>, <code>backups/</code> e <code>*.apk</code> para nunca expor senhas nem travar o envio com binários pesados.'
        ],
        code: `# Sincronizar alterações da VM para o GitHub:
cd ~/meu-n8n-backend && git add . && git commit -m "feat(jarvis): atualizacao do sistema" && git push origin main

# Aplicar alterações do GitHub na VM sem perder o .env:
cd ~/meu-n8n-backend && cp .env ~/env_backup_jarvis && git fetch --all && git reset --hard origin/main && cp ~/env_backup_jarvis .env && npm run build && npm run build:frontend && pm2 restart all --update-env && pm2 save`,
        tip: 'Se editar algo pelo VS Code no computador antes de mexer no servidor, rode sempre git pull origin main para manter o histórico alinhado.'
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
        (b.code && b.code.toLowerCase().includes(termo)) ||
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

.detail-block :deep(code) {
  background: #020617;
  color: #38bdf8;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 0.79rem;
}

.code-box {
  margin-top: 10px;
  background: #020617;
  border: 1px solid #1e293b;
  border-radius: 8px;
  padding: 12px;
  overflow-x: auto;
}

.code-box pre {
  margin: 0;
  font-size: 0.78rem;
  color: #a5f3fc;
  line-height: 1.45;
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
</style>
