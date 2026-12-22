<template>
  <div class="manual-container">
    <div class="manual-header">
      <div>
        <h2>📘 Manual Completo de Operações — Ecossistema J.A.R.V.I.S.</h2>
        <p class="subtitle">
          Guia interativo com todas as funções do sistema, onde configurar no painel e exemplos reais de uso por voz ou chat.
        </p>
      </div>
      <div class="header-actions">
        <button class="btn-outline" @click="expandirTodos">➕ Expandir Tudo</button>
        <button class="btn-outline" @click="recolherTodos">➖ Recolher Tudo</button>
      </div>
    </div>

    <div class="controls-bar">
      <input
        v-model="busca"
        type="text"
        class="search-input"
        placeholder="🔎 Buscar função, comando, aba ou rota (ex.: Cron, Wait, Sono Cognitivo, Câmera, Notion, B3)..."
      />
      <div class="category-pills">
        <button
          v-for="cat in categorias"
          :key="cat.id"
          :class="['pill', { active: categoriaAtiva === cat.id }]"
          @click="categoriaAtiva = cat.id"
        >
          {{ cat.label }}
        </button>
      </div>
    </div>

    <div class="stats-line">
      Exibindo <strong>{{ modulosFiltrados.length }}</strong> de {{ modulos.length }} módulos operacionais
    </div>

    <div class="accordion-list">
      <div
        v-for="mod in modulosFiltrados"
        :key="mod.id"
        :class="['accordion-card', { open: abertos[mod.id] }]"
      >
        <button class="accordion-trigger" @click="toggleModulo(mod.id)">
          <div class="trigger-left">
            <span class="mod-badge">{{ mod.numero }}</span>
            <div class="trigger-titles">
              <h3>{{ mod.titulo }}</h3>
              <span class="mod-summary">{{ mod.resumo }}</span>
            </div>
          </div>
          <span class="toggle-icon">{{ abertos[mod.id] ? '➖' : '➕' }}</span>
        </button>

        <div v-if="abertos[mod.id]" class="accordion-body">
          <div class="section-block">
            <h4>🎯 O que faz no sistema</h4>
            <p>{{ mod.oQueFaz }}</p>
          </div>

          <div class="section-block">
            <h4>⚙️ Como configurar e aplicar passo a passo</h4>
            <ol class="steps-list">
              <li v-for="(passo, idx) in mod.comoAplicar" :key="idx">{{ passo }}</li>
            </ol>
          </div>

          <div v-if="mod.comandos.length" class="section-block">
            <h4>💬 Exemplos práticos (Voz ou Chat)</h4>
            <ul class="examples-list">
              <li v-for="(cmd, idx) in mod.comandos" :key="idx">
                <code>{{ cmd }}</code>
              </li>
            </ul>
          </div>

          <div class="meta-footer">
            <span><strong>📍 Onde fica:</strong> {{ mod.ondeFica }}</span>
            <span><strong>🧩 Arquivos / Tabelas:</strong> {{ mod.arquivos }}</span>
          </div>
        </div>
      </div>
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
          <a @click.prevent="baixarViaBlob('/download/jarvis.apk')" :href="dlUrl('/download/jarvis.apk')" download class="dl-btn">⬇️ Baixar jarvis.apk</a>
        </div>
        <div class="dl-item">
          <span class="dl-badge">📺 Smart TV (Android / Google TV)</span>
          <strong>JARVIS TV (jarvis-tv.apk)</strong>
          <p>Modo controle remoto (Leanback) sem sobreposição flutuante em filmes.</p>
          <a @click.prevent="baixarViaBlob('/download/jarvis-tv.apk')" :href="dlUrl('/download/jarvis-tv.apk')" download class="dl-btn">⬇️ Baixar jarvis-tv.apk</a>
        </div>
        <div class="dl-item">
          <span class="dl-badge">⌚ Smartwatch (Galaxy Watch / Wear OS)</span>
          <strong>JARVIS Watch (jarvis-watch.apk)</strong>
          <p>Interface circular AMOLED sob demanda para economia máxima de bateria.</p>
          <a @click.prevent="baixarViaBlob('/download/jarvis-watch.apk')" :href="dlUrl('/download/jarvis-watch.apk')" download class="dl-btn">⬇️ Baixar jarvis-watch.apk</a>
        </div>
        <div class="dl-item">
          <span class="dl-badge">💻 PC &amp; Notebook Windows</span>
          <strong>Agente Malha Windows (.bat / .mjs)</strong>
          <p>Controle de abas, pastas, aplicativos, clique e captura de tela via WebSocket.</p>
          <div class="dl-row-btns">
            <a @click.prevent="baixarViaBlob('/download/iniciar-jarvis-pc.bat')" :href="dlUrl('/download/iniciar-jarvis-pc.bat')" download class="dl-btn">⬇️ iniciar-jarvis-pc.bat</a>
            <a @click.prevent="baixarViaBlob('/download/jarvis-pc-agent.mjs')" :href="dlUrl('/download/jarvis-pc-agent.mjs')" download class="dl-btn-sec">📄 .mjs</a>
          </div>
        </div>
      </div>
    </section>

  </div>
</template>

<script setup lang="ts">

async function baixarViaBlob(path: string) {
  const filename = path.split('/').pop() || 'arquivo';
  const showToast = (msg: string, isErr = false) => {
    let el = document.getElementById('jarvis-dl-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'jarvis-dl-toast';
      el.style.cssText = 'position:fixed;bottom:22px;left:50%;transform:translateX(-50%);z-index:99999;padding:11px 16px;border-radius:12px;font-size:13px;font-weight:700;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.65);max-width:90vw;text-align:center;';
      document.body.appendChild(el);
    }
    el.style.background = isErr ? '#dc2626' : '#0284c7';
    el.textContent = msg;
    el.style.display = 'block';
  };
  try {
    showToast(`Baixando ${filename}...`);
    const tok = typeof localStorage !== 'undefined' ? ((localStorage.getItem('jarvis_auth_jwt_token') || localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jarvis_auth_token') || localStorage.getItem('token') || '') || '') : '';
    const url = tok ? `${path}?token=${encodeURIComponent(tok)}&v=${Date.now()}` : `${path}?v=${Date.now()}`;
    const res = await fetch(url, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || ct.includes('application/json')) {
      const txt = await res.text();
      showToast(`${res.status === 401 ? 'Sessão expirada — faça logout e login novamente no painel principal ou use o link com ?token=.' : `Erro ${res.status}:`} ${txt.slice(0, 90)}`, true);
      return;
    }
    const total = Number(res.headers.get('content-length') || 0);
    let blob;
    if (res.body && total > 0) {
      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.length;
          const pct = Math.min(100, Math.round((received / total) * 100));
          showToast(`Baixando ${filename}... ${pct}%`);
        }
      }
      blob = new Blob(chunks, { type: 'application/octet-stream' });
    } else {
      blob = await res.blob();
    }
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    showToast(`✅ ${filename} salvo em Downloads!`);
    setTimeout(() => { const el = document.getElementById('jarvis-dl-toast'); if (el) el.style.display = 'none'; }, 5000);
  } catch (e: any) {
    showToast(`Falha na transferência: ${e?.message || 'erro de rede'}`, true);
  }
}


function dlUrl(path: string) {
  const tok = typeof localStorage !== 'undefined' ? ((localStorage.getItem('jarvis_auth_jwt_token') || localStorage.getItem('jarvis_jwt_token') || localStorage.getItem('jarvis_auth_token') || localStorage.getItem('token') || '') || '') : '';
  return tok ? `${path}?token=${encodeURIComponent(tok)}&v=${Date.now()}` : path;
}

import { ref, computed } from 'vue';

interface ModuloManual {
  id: string;
  numero: string;
  categoria: 'nucleo' | 'proatividade' | 'memoria' | 'voz_devices' | 'casa_seguranca';
  titulo: string;
  resumo: string;
  oQueFaz: string;
  comoAplicar: string[];
  comandos: string[];
  ondeFica: string;
  arquivos: string;
}

const busca = ref('');
const categoriaAtiva = ref<string>('todos');
const abertos = ref<Record<string, boolean>>({});

const categorias = [
  { id: 'todos', label: '🌐 Tudo (15)' },
  { id: 'nucleo', label: '🧠 Núcleo & Agentes' },
  { id: 'proatividade', label: '⏰ Proatividade & Fluxos' },
  { id: 'memoria', label: '🧬 Memória & Grafo' },
  { id: 'voz_devices', label: '🎙️ Voz & Dispositivos' },
  { id: 'casa_seguranca', label: '🏠 Casa, Segurança & VM' }
];

const modulos: ModuloManual[] = [
  {
    id: 'nucleo-snc',
    numero: '01',
    categoria: 'nucleo',
    titulo: '🧠 Núcleo Central (JARVIS), Multi-LLM & Catálogo via GitHub Gist',
    resumo: 'Cérebro orquestrador com hierarquia de custo (code → api → mcp → llm) e sincronia automática de modelos.',
    oQueFaz:
      'Coordena todo o ecossistema, decide quando responder sozinho (memória/grafo) ou delegar para especialistas, limpa respostas para TTS natural e atualiza a lista de modelos de IA automaticamente via GitHub Gist sem apagar modelos customizados.',
    comoAplicar: [
      'Abra a aba 🧠 Núcleo Fixo (JARVIS) no menu lateral.',
      'Escolha Provedor e Modelo (Groq llama-3.3-70b-versatile para velocidade ou Gemini 2.5 Flash para contextos extensos) e clique em ⚡ Testar Conexão.',
      'Ajuste o System Prompt e a variável BASE_URL / SERVER_IP e salve direto no PostgreSQL (sem editar código).',
      'Toda alteração gera backup automático em prompt_versions permitindo reverter com 1 clique.'
    ],
    comandos: [
      'Jarvis, a partir de agora responda sempre de forma direta e me chame de Matheus.',
      'Jarvis, qual é o resumo de tudo que temos planejado para esta semana?'
    ],
    ondeFica: 'Settings → 🧠 Núcleo Fixo (JARVIS)',
    arquivos: 'AbaCerebro.vue, orchestratorService.ts, brainConfigController.ts, system_configs'
  },
  {
    id: 'fabrica-agentes',
    numero: '02',
    categoria: 'nucleo',
    titulo: '🤖 Especialistas Dinâmicos (Code / API / MCP / LLM), Playground & Rollback',
    resumo: 'CRUD visual Zero-Code com 4 tipos de nós, pré-teste isolado em Sandbox e histórico de prompts.',
    oQueFaz:
      'Permite criar ou evoluir agentes sem programar na VM. Prioriza nós CODE (0 tokens), API direta, MCP (descoberta automática de schemas) e LLM. Antes de salvar scripts novos, o Arquiteto pré-testa o código em Sandbox isolado (timeout 5s) para impedir agentes quebrados.',
    comoAplicar: [
      'Vá em 🤖 Agentes → + Criar Novo Agente ou clique em Editar em um especialista existente.',
      'Escolha o tipo de nó (code, api, mcp ou llm), marque as Ferramentas Conectadas e escreva claramente o campo "Quando o JARVIS deve acionar este Agente?".',
      'Use o botão 🧪 Playground Isolado dentro do card para testar resposta e latência antes de usar no dia a dia.',
      'Se um prompt novo piorar o resultado, abra o Histórico de Versões (prompt_versions) e clique em ⏪ Rollback.'
    ],
    comandos: [
      'Jarvis, atualize o agente financeiro para sempre incluir a data da cotação nos relatórios.',
      'Jarvis, liste quais especialistas estão ativos no sistema.'
    ],
    ondeFica: 'Settings → 🤖 Especialistas / Agentes',
    arquivos: 'AbaAgentes.vue, fabricaAgentesService.ts, ai_agents, prompt_versions'
  },
  {
    id: 'proatividade-cron',
    numero: '03',
    categoria: 'proatividade',
    titulo: '⏰ Proatividade Real: Schedule Trigger (Cron), Briefings & Vigilante por Delta',
    resumo: 'Agentes que trabalham sozinhos no horário marcado e monitoramento de sites/APIs em 0 tokens.',
    oQueFaz:
      'Avalia expressões Cron de 5 campos a cada minuto (fuso America/Campo_Grande) e dispara especialistas automaticamente (Briefing Matinal, fechamento B3, watchdog de câmeras). Combinado ao Vigilante por Delta (hash SHA-256), só acorda a IA quando houver mudança real nos dados.',
    comoAplicar: [
      'Abra qualquer agente em 🤖 Agentes e role até ⏰ Disparos Automáticos deste Especialista (Cron).',
      'Ative o chaveador, escolha um preset (ex.: Todo dia 07:30 -> "30 7 * * *" ou Dias úteis 18:15 -> "15 18 * * 1-5") e escreva o comando no campo de instrução.',
      'Exemplo de Briefing Matinal (07:30): "Cruze meus compromissos de hoje no Google Calendar, e-mails urgentes no Gmail, tarefas pendentes no Notion e envie um resumo curto no meu WhatsApp."',
      'Clique em ▶ Testar Este para validar na hora e confira o histórico em schedule_execution_logs.'
    ],
    comandos: [
      'Jarvis, dispare agora a rotina de fechamento de mercado.',
      'Jarvis, quais rotinas automáticas estão agendadas para hoje?'
    ],
    ondeFica: 'Settings → 🤖 Agentes → Modal do Agente → Seção Cron',
    arquivos: 'scheduleTriggerService.ts, state_snapshots, schedule_execution_logs'
  },
  {
    id: 'wait-hacker-sandbox',
    numero: '04',
    categoria: 'proatividade',
    titulo: '🛡️ Nó Wait (Aprovação Humana), Agente Hacker & Sandbox (:3334)',
    resumo: 'Execução imediata no rotineiro, pausa segura no crítico e autocorreção testada na segunda janela.',
    oQueFaz:
      'Ações rotineiras executam direto sem perguntas. Operações críticas (SSH, exclusão no banco, alterações de código ou envios ambíguos) pausam no Nó Wait (WAITING_APPROVAL). Quando algo falha, o Error Trigger aciona o Agente Hacker (hacker_sec_agent), que audita logs, testa correções numa cópia isolada na porta :3334 e abre proposta aguardando sua autorização.',
    comoAplicar: [
      'Mantenha a caixa 🕵️ Supervisor de Falhas (Error Trigger) marcada APENAS no agente hacker_sec_agent.',
      'No modal do Agente Hacker, use o Console Operacional para rodar 1-clique: 🔧 Self-Healing Debug, 🛡️ Red Team OWASP, 📡 API Probe ou 🧪 Sandbox Code Test.',
      'Quando o JARVIS avisar que há uma proposta ou ação pausada em WAITING, basta responder "Sim, pode aprovar" no chat/voz — ele cria snapshot e aplica com rollback automático se o /health falhar.'
    ],
    comandos: [
      'Jarvis, pede pro agente hacker verificar a capacidade atual da nossa VM Oracle.',
      'Jarvis, quais propostas do agente hacker estão pendentes?',
      'Sim, pode aprovar a proposta.'
    ],
    ondeFica: 'Settings → 🤖 Agentes → Auditor Hacker (hacker_sec_agent)',
    arquivos: 'waitApprovalService.ts, errorTriggerService.ts, hackerAgent.ts, hackerProposalExecutor.ts, vmTelemetryService.ts'
  },
  {
    id: 'paralelo-filas',
    numero: '05',
    categoria: 'proatividade',
    titulo: '⚡ Motor Paralelo (Fan-Out / Join), Filas com Retry & Proteção Anti-Loop',
    resumo: 'Execução simultânea de múltiplos especialistas e fila persistente no PostgreSQL sem perder ordens.',
    oQueFaz:
      'Permite encadear 1 agente para vários (1:N Fan-Out) rodando em paralelo via Promise.allSettled e convergindo em um agente consolidador (Join). A fila job_queue (FOR UPDATE SKIP LOCKED) garante 3 retentativas com backoff exponencial (2s → 8s → 30s) quando APIs externas oscilam.',
    comoAplicar: [
      'No modal de edição de um agente (🤖 Agentes), localize ⛓️ Encadear Saída para Próximos Agentes (1:N Fan-Out).',
      'Marque os especialistas que devem receber o resultado simultaneamente e, se quiser consolidar tudo em um relatório único, preencha o campo Join Agent.',
      'Em comandos compostos no chat, basta pedir várias tarefas na mesma frase (ex.: agenda + luz + WhatsApp) — o orquestrador dispara cada especialista correspondente automaticamente.'
    ],
    comandos: [
      'Jarvis, apague a luz do fundo, veja minha agenda de amanhã e me diga a cotação da PETR4.',
      'Jarvis, leia meu último e-mail e mande o resumo no WhatsApp para a Estefana.'
    ],
    ondeFica: 'Settings → 🤖 Agentes → Encadeamento Fan-Out / Join',
    arquivos: 'fanOutJoinEngine.ts, esteiraEspecialistas.ts, despachanteFerramentas.ts, job_queue'
  },
  {
    id: 'memoria-4-camadas',
    numero: '06',
    categoria: 'memoria',
    titulo: '🧬 Memória Cognitiva em 4 Camadas, Document Loader & Lições de Conduta',
    resumo: 'Separação inteligente entre Curto Prazo, Médio Prazo (com validade), Longo Prazo (RAG + Contatos) e Conduta.',
    oQueFaz:
      'Curto Prazo guarda a sessão ativa (15 turnos + fio condutor inicial para comandos elípticos). Médio Prazo guarda projetos e lembretes temporários com data de expiração e extração silenciosa pós-conversa. Longo Prazo guarda documentos vetoriais (PDF/CSV/DOCX/TXT) e a agenda de 911 contatos consultada sob demanda. Lições de Conduta registram acertos e correções permanentes.',
    comoAplicar: [
      'Acesse 🗂️ Memória Neural e alterne entre ⚡ Curto Prazo, ⏳ Médio Prazo, 🏛️ Longo Prazo e 👁️ Visão & Rotinas.',
      'Para subir manuais, extratos ou planilhas ao RAG, abra 🏛️ Longo Prazo e use o Document Loader Visual (PDF, CSV, DOCX, TXT).',
      'Fatos repetidos 3+ vezes no Médio Prazo ativam o alerta de Consolidação Autônoma (ou são promovidos de madrugada pelo Sono Cognitivo).',
      'Sempre que corrigir um comportamento do JARVIS, diga "registre essa lição de conduta" para ele gravar em jarvis_conduct_lessons.'
    ],
    comandos: [
      'Jarvis, memorize no médio prazo por 20 dias que preciso trocar o óleo do carro.',
      'Jarvis, salve na agenda definitiva o contato do Carlos no número 67 99999-0000.',
      'Jarvis, agora desligue. (contexto elíptico do turno anterior)'
    ],
    ondeFica: 'Settings → 🗂️ Memória Neural',
    arquivos: 'AbaMemoria.vue, montadorPromptEConexoes.ts, documentLoaderService.ts, jarvis_chat_memory, jarvis_episodic_memory, vector_documents, contatos_agenda, jarvis_conduct_lessons'
  },
  {
    id: 'grafo-cache-sono',
    numero: '07',
    categoria: 'memoria',
    titulo: '🕸️ Grafo Relacional (2 Saltos), Cache Semântico (< 15 ms) & Sono Cognitivo (03h30)',
    resumo: 'Mapa de vínculos indiretos (pessoa → local → endereço), respostas instantâneas e automanutenção noturna.',
    oQueFaz:
      'O Grafo Relacional percorre 2 saltos reais (ex.: Matheus → Santa Casa → endereço) como fonte única de verdade para entidades/locais/dispositivos. O Cache Semântico (FNV-1a 128D) responde consultas repetidas em < 15 ms. O Sono Cognitivo roda todo dia às 03h30 (Campo Grande) limpando sessões velhas, removendo memórias vencidas, promovendo hábitos >= 3x, deduplicando nós do grafo e apagando JPEGs antigos.',
    comoAplicar: [
      'Visualize nós, arestas e acertos de cache diretamente na aba 🗂️ Memória Neural (Painel Grafo & Cache).',
      'O Sono Cognitivo roda sozinho às 03h30 todos os dias — você não precisa fazer nada.',
      'Para disparar a faxina manualmente via Termius a qualquer hora, rode: curl -X POST http://127.0.0.1:3333/api/v1/memory/janitor/run'
    ],
    comandos: [
      'Jarvis, qual o endereço dos hospitais onde eu trabalho?',
      'Jarvis, consulte seu grafo de conhecimento e me diga o que você tem registrado sobre meus imóveis.'
    ],
    ondeFica: 'Settings → 🗂️ Memória Neural → Painel Grafo & Cache',
    arquivos: 'knowledgeGraphService.ts, memoryJanitorService.ts, PainelGrafoECache.vue, knowledge_nodes, knowledge_edges'
  },
  {
    id: 'voz-biometria',
    numero: '08',
    categoria: 'voz_devices',
    titulo: '🎙️ Voz Neural Local (Faster-Whisper + Kokoro-82M), Biometria 256D & Sentinela PC',
    resumo: 'Ouvido e voz residentes em RAM a custo zero, normalização fonética e reconhecimento de quem fala.',
    oQueFaz:
      'Transcreve fala offline com faster-whisper (small int8) corrigindo variações fonéticas ("Jarbas", "Jarves" → "Jarvis") e sintetiza voz neural local com Kokoro-82M ONNX (com fallback Edge-TTS). Identifica locutores da família via vetor vocal 256D e roda no PC via Sentinela em Python (VAD < 1% CPU).',
    comoAplicar: [
      'Abra 🎙️ Vozes & Áudio para escolher timbre, velocidade, testar síntese e ajustar sensibilidade do microfone (50%–250%).',
      'Cadastre e valide amostras de voz dos moradores em family_voice_profiles para ativar respostas personalizadas e proteção contra vozes da TV.',
      'No Windows, execute python scripts/jarvis_sentinel.py para deixar o PC ouvindo em segundo plano com confirmação sonora (chime).'
    ],
    comandos: [
      'Jarvis, que horas são?',
      'Jarvis, obrigado, pode descansar. (encerra janela de conversa contínua)'
    ],
    ondeFica: 'Settings → 🎙️ Vozes & Áudio / Aba Preferências',
    arquivos: 'AbaVozes.vue, tts_worker.py, whisper_transcribe.py, voiceBiometricService.ts, scripts/jarvis_sentinel.py'
  },
  {
    id: 'apps-android-tela',
    numero: '09',
    categoria: 'voz_devices',
    titulo: '📱 App Nativo (Galaxy S25), Tela Live, Escudo Bancos, TV & Watch',
    resumo: 'APK nativo com vigília 24h, compartilhamento de tela estilo Live, câmera sob demanda e Live Server.',
    oQueFaz:
      'O app JARVIS Core (Capacitor) atua como Assistente Digital Padrão no Galaxy S25 com ForegroundService persistente, áudio comprimido AAC-LC (~15 KB), câmera frontal/traseira por voz e leitura/compartilhamento de tela via Acessibilidade — com bloqueio automático (Escudo Bancos) ao abrir apps bancários ou telas de senha. Carrega a UI via Live Server (http://163.176.111.18), atualizando o painel sem reinstalar APK.',
    comoAplicar: [
      'Baixe/atualize o APK em http://163.176.111.18/download/jarvis.apk (também há builds dedicados para TV e Watch).',
      'No Android, habilite Configurações → Acessibilidade → Aplicativos instalados → JARVIS Core e permita execução sem restrição de bateria.',
      'Para atualizar telas novas do painel dentro do app, basta fechar e reabrir o JARVIS Core (o Live Server baixa a nova versão automaticamente).'
    ],
    comandos: [
      'Jarvis, compartilha minha tela e me diz o que está escrito aqui.',
      'Jarvis, encerra o compartilhamento de tela.',
      'Jarvis, ativa a câmera traseira e me diz o que tem na minha frente.'
    ],
    ondeFica: 'Galaxy S25 (JARVIS Core) + Settings → 📱 Dispositivos',
    arquivos: 'AndroidManifest.xml, MainActivity.java, capacitor.config.json, App.vue'
  },
  {
    id: 'casa-cameras-perimetro',
    numero: '10',
    categoria: 'casa_seguranca',
    titulo: '🏠 Casa Inteligente (Home Assistant), Câmeras iCSee & Visão Perimetral (512D)',
    resumo: 'Automação residencial completa, polígonos duplos nas 3 câmeras, triagem 0-token e rotinas aprendidas.',
    oQueFaz:
      'Controla luzes, tomadas, ar-condicionado e Alexas via Home Assistant (Tailscale). As 3 câmeras (Externa/Rua, Portão e Varanda) passam pelo perimeter_guard.py: rostos e placas já cadastrados geram 0 tokens; desconhecidos acionam dossiê visual, retenção de 189 dias e aviso no WhatsApp para você batizar. Possui Modo Madrugada silencioso (22h–07h), Dissuasão com Casa Vazia e Minerador Noturno de Rotinas (03h00).',
    comoAplicar: [
      'Abra 🗂️ Memória Neural → 👁️ Visão & Rotinas (Perfis/Placas) para batizar pessoas/veículos detectados e marcar como ♾️ Permanente (moradores/família) ou ⏳ 189 dias.',
      'Em 🌐 Rede & Nós IP, verifique as câmeras sincronizadas e desenhe/ajuste os polígonos de perímetro.',
      'Novas câmeras adicionadas no Home Assistant são auto-sincronizadas à visão e aos comandos de voz.'
    ],
    comandos: [
      'Jarvis, ligue a luz do fundo.',
      'Jarvis, a Estefana está em casa?',
      'Jarvis, quem passou no portão hoje? / Salvar como Dona Maria, diarista.'
    ],
    ondeFica: 'Settings → 🗂️ Memória Neural (Visão & Rotinas) e 🌐 Rede & Nós IP',
    arquivos: 'perimeter_guard.py, accessTriageService.ts, routineLearnerService.ts, PainelVisaoERotinas.vue, entity_profiles, vehicle_registry, learned_routines'
  },
  {
    id: 'financas-cfo',
    numero: '11',
    categoria: 'nucleo',
    titulo: '📈 Finanças & Mercado (CFO B3 + EUA em 2 Nós: Coletor 0-Token + LLM)',
    resumo: 'Coleta determinística de cotações (B3, EUA e Selic) encadeada ao analista CFO com notícias e Google Docs.',
    oQueFaz:
      'Arquitetura econômica de 2 nós: o Nó 1 (cfo_buy_and_hold_b3_deterministico em modo code, 0 tokens) puxa preços da B3/EUA/Selic em paralelo e envia o fechamento das 18h15 no WhatsApp; o Nó 2 (agente_de_financas em modo llm) gera parecer técnico de CFO, cruza notícias e salva relatórios no Google Drive/Docs ou Notion.',
    comoAplicar: [
      'Para testar o fechamento sem gastar IA, vá em 🤖 Agentes → Disparos Programados → Fechamento de Mercado (B3 + EUA) → ▶ Disparar Agora.',
      'Para análises profundas de carteira longa, mantenha o Agente Financeiro em Gemini 2.5 Flash/Pro (contexto amplo) com a ferramenta google_drive marcada.',
      'Sempre que pedir "salve no Google Docs", ele usa mimeType nativo de documento editável e devolve o link.'
    ],
    comandos: [
      'Jarvis, compare PETR4 e NVDA com as últimas notícias e salve no Google Drive.',
      'Jarvis, faça uma análise da minha carteira da B3 e gere um documento no Google Docs.'
    ],
    ondeFica: 'Settings → 🤖 Agentes (Coletor Quantitativo + Agente Financeiro)',
    arquivos: 'cfo_buy_and_hold_b3_deterministico, agente_de_financas, integrationService.ts'
  },
  {
    id: 'conectores-mcp-webhooks',
    numero: '12',
    categoria: 'proatividade',
    titulo: '🔌 Conectores Universais, MCPs (Notion / PostgreSQL) & Webhooks (Teste/Prod)',
    resumo: 'Integração nativa com Google Workspace, WhatsApp, Notion MCP, SSH e URLs exclusivas por especialista.',
    oQueFaz:
      'Centraliza credenciais de WhatsApp (Evolution API), Gmail, Google Calendar, Google Drive, Home Assistant, Brapi/Finnhub, Telegram, GitHub e servidores MCP (mcp_notion e mcp_postgresql). Cada agente possui URLs dedicadas /api/v1/webhook/test/:slug e /api/v1/webhook/prod/:slug com assinatura HMAC.',
    comoAplicar: [
      'Cadastre ou atualize tokens em 🔌 Conexões (tudo criptografado e usado via cofre no backend).',
      'Para integrar um sistema externo (ex.: n8n, Home Assistant ou script) direto a um especialista, copie a URL de Teste ou Produção dentro do card do agente em 🤖 Agentes.',
      'Para páginas, notas e tarefas no Notion, use o Especialista Notion conectado ao mcp_notion.'
    ],
    comandos: [
      'Jarvis, lista as páginas que você enxerga no meu Notion.',
      'Jarvis, crie um evento no meu Google Calendar amanhã às 15h chamado Revisão.',
      'Jarvis, leia meus últimos 5 e-mails não lidos do Gmail.'
    ],
    ondeFica: 'Settings → 🔌 Conexões & Webhooks',
    arquivos: 'AbaConexoes.vue, executorConectorApi.ts, integrationService.ts, mcpHfService.ts, sshService.ts'
  },
  {
    id: 'seguranca-backups-finops',
    numero: '13',
    categoria: 'casa_seguranca',
    titulo: '🔐 Segurança, Quarentena de Dispositivos, Backups AES-256 & FinOps',
    resumo: 'Autenticação JWT/HMAC, bloqueio de aparelhos desconhecidos, blindagem anti-fallback e snapshots diários.',
    oQueFaz:
      'Protege o ecossistema com validação Zod, Rate Limit (pulso GABA roxo no Cérebro 3D), bloqueio de fallback admin para requisições externas sem token/deviceId e Quarentena de Dispositivos (aparelhos novos ficam ⏳ Pendentes até sua aprovação). Gera backups criptografados AES-256 (.enc) a cada 24h mantendo os últimos 15 snapshots.',
    comoAplicar: [
      'Abra 🛡️ Segurança e 📱 Dispositivos para aprovar ou revogar celulares, TVs, relógios e PCs conectados.',
      'Acompanhe consumo de tokens, latência e falhas na telemetria (/api/v1/observability/finops) e nos logs de auditoria (agent_audit_logs).',
      'Confira os backups criptografados gerados automaticamente em ~/meu-n8n-backend/backups/ ou via GET /api/v1/security/backups.'
    ],
    comandos: [
      'Jarvis, qual o status de segurança e quais dispositivos estão autorizados?',
      'Jarvis, mostre os últimos erros registrados no sistema.'
    ],
    ondeFica: 'Settings → 🛡️ Segurança e 📱 Dispositivos',
    arquivos: 'AbaSeguranca.vue, securityMiddleware.ts, securityGovernanceService.ts, backupService.ts, jarvis_devices'
  },
  {
    id: 'manutencao-deploy-vm',
    numero: '14',
    categoria: 'casa_seguranca',
    titulo: '🛠️ Guia de Manutenção, Deploy na VM Oracle & Recuperação de Desastres',
    resumo: 'Comandos rápidos do Termius, processos PM2 corretos e plano de restauração sem dor de cabeça.',
    oQueFaz:
      'Documenta a operação diária da VM Oracle (2 OCPUs / 12 GB RAM). Processos principais no PM2: jarvis (backend Node :3333), jarvis-frontend (Vite :5173), jarvis-perimeter (visão :8765), jarvis-backend (API Python auxiliar :8000) e servidores MCP. Se o banco for recriado do zero, databaseSetup.ts reconstrói todas as tabelas automaticamente.',
    comoAplicar: [
      'Atualizar código do GitHub e recompilar tudo: cd ~/meu-n8n-backend && git pull origin main && npm run build && npm run build:frontend && pm2 restart jarvis jarvis-frontend --update-env',
      'Ver logs em tempo real do cérebro e rotas: pm2 logs jarvis --lines 40',
      'Ver saúde da API: curl -s http://127.0.0.1:3333/health',
      'Forçar faxina do Sono Cognitivo: curl -s -X POST http://127.0.0.1:3333/api/v1/memory/janitor/run',
      'Restaurar backup: use a chave BACKUP_ENCRYPTION_KEY do .env para descriptografar o .enc mais recente da pasta backups/.'
    ],
    comandos: [
      'pm2 list',
      'pm2 logs jarvis --lines 30 --nostream',
      'pm2 restart jarvis jarvis-frontend --update-env && pm2 save'
    ],
    ondeFica: 'Termius (SSH na VM Oracle ~/meu-n8n-backend)',
    arquivos: 'src/server.ts, src/models/databaseSetup.ts, backups/*.enc, .env'
  },
  {
    id: 'copiloto-rotinas-reunioes',
    numero: '15',
    categoria: 'proatividade',
    titulo: '🎛️ Co-Piloto de Rotina: Rotinas de 1 Frase, Gastos, Modo Direção & Atas de Reunião',
    resumo: 'Briefing 07h30, despesas por voz, rotinas compostas (casa + agenda), Modo Direção e transcrição longa offline.',
    oQueFaz:
      'Reúne o assistente pessoal completo do dia a dia: Briefing Matinal automático (07h30), controle de gastos pessoais em gastos_pessoais com fechamento aos domingos (20h), rotinas de 1 frase em jarvis_routines (Modo Dormir, Estou Saindo, Cheguei, Cinema, Direção) e Secretário de Reuniões/Consultas com transcrição offline longa via faster-whisper (/api/v1/meetings/transcribe).',
    comoAplicar: [
      'Briefing Matinal e Gastos já estão ativos em 🤖 Agentes (Briefing Matinal Executivo às 07h30 e Gestor de Gastos Pessoais aos domingos 20h).',
      'Para criar ou editar uma rotina composta, basta pedir por voz/chat (ex.: "Jarvis, cria a rotina modo foco para apagar a luz e silenciar notificações").',
      'Para transcrever um áudio longo de reunião ou consulta, envie para POST /api/v1/meetings/transcribe ou dite os pontos para o Secretário gerar a ata no Notion e criar os prazos no Calendar.',
      'No carro, diga "Jarvis, ativa o modo direção" para respostas seguras de no máximo 2 frases.'
    ],
    comandos: [
      'Jarvis, gastei 120 reais de combustível no posto.',
      'Jarvis, modo dormir. / Jarvis, estou saindo.',
      'Jarvis, ativa o modo direção.',
      'Jarvis, gere a ata da minha consulta médica de hoje e agende o retorno para dia 20 às 10h.'
    ],
    ondeFica: 'Settings → 🤖 Agentes (Briefing, Gastos, Maestro de Rotinas e Secretário)',
    arquivos: 'meetingTranscriberService.ts, scripts/transcribe_meeting.py, jarvis_routines, gastos_pessoais, reunioes_atas'
  }
];

const modulosFiltrados = computed(() => {
  const termo = busca.value.trim().toLowerCase();
  return modulos.filter((m) => {
    const matchCat = categoriaAtiva.value === 'todos' || m.categoria === categoriaAtiva.value;
    if (!matchCat) return false;
    if (!termo) return true;
    const blob = [
      m.titulo,
      m.resumo,
      m.oQueFaz,
      m.ondeFica,
      m.arquivos,
      ...m.comoAplicar,
      ...m.comandos
    ]
      .join(' ')
      .toLowerCase();
    return blob.includes(termo);
  });
});

function toggleModulo(id: string) {
  abertos.value[id] = !abertos.value[id];
}

function expandirTodos() {
  for (const m of modulosFiltrados.value) {
    abertos.value[m.id] = true;
  }
}

function recolherTodos() {
  for (const m of modulos) {
    abertos.value[m.id] = false;
  }
}
</script>

<style scoped>
.manual-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: #e2e8f0;
  padding-bottom: 32px;
}

.manual-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  background: rgba(15, 23, 42, 0.75);
  border: 1px solid rgba(56, 189, 248, 0.25);
  border-radius: 14px;
  padding: 18px 20px;
}

.manual-header h2 {
  margin: 0 0 6px 0;
  font-size: 1.3rem;
  color: #38bdf8;
}

.subtitle {
  margin: 0;
  font-size: 0.9rem;
  color: #94a3b8;
}

.header-actions {
  display: flex;
  gap: 8px;
}

.btn-outline {
  background: rgba(30, 41, 59, 0.9);
  border: 1px solid rgba(56, 189, 248, 0.4);
  color: #e0f2fe;
  padding: 8px 12px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 0.85rem;
  font-weight: 600;
  transition: all 0.2s ease;
}

.btn-outline:hover {
  background: rgba(56, 189, 248, 0.2);
}

.controls-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.search-input {
  width: 100%;
  box-sizing: border-box;
  background: rgba(15, 23, 42, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 10px;
  padding: 11px 14px;
  color: #f8fafc;
  font-size: 0.95rem;
  outline: none;
}

.search-input:focus {
  border-color: #38bdf8;
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.2);
}

.category-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pill {
  background: rgba(30, 41, 59, 0.7);
  border: 1px solid rgba(148, 163, 184, 0.25);
  color: #cbd5e1;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 0.82rem;
  cursor: pointer;
  transition: all 0.15s ease;
}

.pill.active,
.pill:hover {
  background: rgba(56, 189, 248, 0.2);
  border-color: #38bdf8;
  color: #f0f9ff;
}

.stats-line {
  font-size: 0.85rem;
  color: #94a3b8;
}

.accordion-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.accordion-card {
  background: rgba(15, 23, 42, 0.82);
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 12px;
  overflow: hidden;
  transition: border-color 0.2s ease;
}

.accordion-card.open {
  border-color: rgba(56, 189, 248, 0.55);
}

.accordion-trigger {
  width: 100%;
  background: transparent;
  border: none;
  padding: 14px 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  cursor: pointer;
  text-align: left;
  color: inherit;
}

.accordion-trigger:hover {
  background: rgba(30, 41, 59, 0.55);
}

.trigger-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.mod-badge {
  min-width: 32px;
  height: 32px;
  border-radius: 8px;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(56, 189, 248, 0.4);
  color: #38bdf8;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 0.85rem;
}

.trigger-titles h3 {
  margin: 0 0 3px 0;
  font-size: 1rem;
  color: #f8fafc;
}

.mod-summary {
  font-size: 0.84rem;
  color: #94a3b8;
}

.toggle-icon {
  font-size: 1rem;
  flex-shrink: 0;
}

.accordion-body {
  padding: 0 18px 18px 18px;
  border-top: 1px solid rgba(148, 163, 184, 0.15);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.section-block h4 {
  margin: 14px 0 6px 0;
  font-size: 0.9rem;
  color: #38bdf8;
}

.section-block p {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.55;
  color: #cbd5e1;
}

.steps-list,
.examples-list {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.88rem;
  line-height: 1.5;
  color: #e2e8f0;
}

.examples-list {
  list-style: none;
  padding-left: 0;
}

.examples-list code {
  display: block;
  background: rgba(2, 6, 23, 0.75);
  border: 1px solid rgba(56, 189, 248, 0.22);
  border-radius: 8px;
  padding: 7px 10px;
  color: #7dd3fc;
  font-size: 0.84rem;
  white-space: pre-wrap;
  word-break: break-word;
}

.meta-footer {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 10px;
  border-top: 1px dashed rgba(148, 163, 184, 0.22);
  font-size: 0.8rem;
  color: #94a3b8;
}

.dl-manual-card { margin-top: 8px; background: rgba(15, 23, 42, 0.9); border: 1.5px solid rgba(34, 211, 238, 0.4); border-radius: 14px; padding: 16px; color: #f1f5f9; }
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
