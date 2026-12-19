<template>
  <section class="tab-section unified-snp">
    <!-- PAINEL RECOLHÍVEL DE DISPAROS AUTOMÁTICOS (CRON) -->
    <div class="cron-accordion">
      <button type="button" class="cron-accordion-trigger" @click="mostrarDisparosCron = !mostrarDisparosCron">
        <div class="cron-trigger-left">
          <span class="cron-title">⏰ Disparos Automáticos Programados</span>
          <span class="cron-count-badge">{{ todosDisparosAtivos.length }}</span>
          <span class="cron-tz">America/Campo_Grande (UTC-4)</span>
        </div>
        <span class="cron-chevron">{{ mostrarDisparosCron ? '▲ Ocultar' : '▼ Ver agendamentos' }}</span>
      </button>

      <div v-if="mostrarDisparosCron" class="cron-accordion-body">
        <div v-if="todosDisparosAtivos.length === 0" class="cron-empty">Nenhum disparo automático ativo.</div>
        <div v-else class="cron-compact-list">
          <div v-for="item in todosDisparosAtivos" :key="item.uid" class="cron-row">
            <div class="cron-row-info">
              <strong>{{ item.agent.icon || '🤖' }} {{ item.agent.name }}</strong>
              <span class="cron-time-pill">{{ descreverCronAmigavel(item.sched.cron_expression) }}</span>
              <span class="cron-label">{{ item.sched.label || 'Rotina' }}</span>
              <span class="cron-prompt-preview" :title="item.sched.schedule_prompt">{{ item.sched.schedule_prompt || 'Rotina padrão' }}</span>
            </div>
            <div class="cron-row-actions">
              <button type="button" @click="dispararCronAgora(item.agent.slug, item.sched.schedule_prompt, item.sched.id)" class="btn-xs-primary">▶ Disparar</button>
              <button type="button" @click="abrirModalEditarAgente(item.agent)" class="btn-xs-secondary">✏️ Configurar</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- BARRA DE BUSCA, FILTROS E VISUALIZAÇÃO -->
    <div class="agents-toolbar-card">
      <div class="agents-toolbar-top">
        <div class="agents-title-wrap">
          <h1>🤖 Subagentes Especialistas (SNP)</h1>
          <span class="agents-counter">{{ agentesFiltrados.length }} de {{ (listaAgentes || []).length }}</span>
        </div>
        <div class="agents-toolbar-actions">
          <div class="view-toggle">
            <button type="button" :class="['view-btn', { active: modoVisualizacao === 'lista' }]" @click="definirModoVisualizacao('lista')">☰ Lista</button>
            <button type="button" :class="['view-btn', { active: modoVisualizacao === 'cards' }]" @click="definirModoVisualizacao('cards')">⊞ Cards</button>
          </div>
          <button @click="abrirModalNovoAgente" class="btn-primary btn-new-agent">+ Novo Especialista</button>
        </div>
      </div>

      <div class="agents-search-row">
        <div class="search-box">
          <span class="search-icon">🔍</span>
          <input v-model="buscaAgente" type="text" class="search-input" placeholder="Buscar por nome, slug, descrição, modelo ou tool..." />
          <button v-if="buscaAgente" type="button" class="clear-search" @click="buscaAgente = ''">✕</button>
        </div>
        <div class="filter-pills">
          <button type="button" :class="['filter-pill', { active: filtroTipoAgente === 'todos' }]" @click="filtroTipoAgente = 'todos'">Todos ({{ contagemTiposAgentes.todos }})</button>
          <button type="button" :class="['filter-pill', { active: filtroTipoAgente === 'llm' }]" @click="filtroTipoAgente = 'llm'">🧠 LLM ({{ contagemTiposAgentes.llm }})</button>
          <button v-if="contagemTiposAgentes.code > 0" type="button" :class="['filter-pill', { active: filtroTipoAgente === 'code' }]" @click="filtroTipoAgente = 'code'">💻 Code ({{ contagemTiposAgentes.code }})</button>
          <button v-if="contagemTiposAgentes.api > 0" type="button" :class="['filter-pill', { active: filtroTipoAgente === 'api' }]" @click="filtroTipoAgente = 'api'">🌐 API ({{ contagemTiposAgentes.api }})</button>
          <button v-if="contagemTiposAgentes.mcp > 0" type="button" :class="['filter-pill', { active: filtroTipoAgente === 'mcp' }]" @click="filtroTipoAgente = 'mcp'">🔌 MCP ({{ contagemTiposAgentes.mcp }})</button>
          <button v-if="contagemTiposAgentes.cron > 0" type="button" :class="['filter-pill', { active: filtroTipoAgente === 'cron' }]" @click="filtroTipoAgente = 'cron'">⏰ Cron ({{ contagemTiposAgentes.cron }})</button>
          <button v-if="contagemTiposAgentes.inativos > 0" type="button" :class="['filter-pill', { active: filtroTipoAgente === 'inativos' }]" @click="filtroTipoAgente = 'inativos'">⏸️ Inativos ({{ contagemTiposAgentes.inativos }})</button>
        </div>
      </div>
    </div>

    <div v-if="agentesFiltrados.length === 0" class="empty-agents-state">Nenhum subagente encontrado para o filtro atual.</div>

    <!-- MODO 1: LISTA COMPACTA (COM WEBHOOK VISÍVEL NA LINHA) -->
    <div v-else-if="modoVisualizacao === 'lista'" class="agents-compact-list">
      <div
        v-for="ag in agentesFiltrados"
        :key="ag.id || ag.slug"
        :class="['agent-row-item', { inactive: ag.is_active === false, expanded: agenteExpandidoSlug === ag.slug }]"
      >
        <div class="agent-row-main" @click="toggleExpandirAgente(ag.slug)">
          <div class="row-identity">
            <button type="button" @click.stop="alternarStatusAgente(ag)" :disabled="alternandoStatusSlug === (ag.slug || String(ag.id))" :class="['status-dot-btn', ag.is_active !== false ? 'online' : 'offline']" :title="ag.is_active !== false ? 'Ativo - clique para desativar' : 'Inativo - clique para ativar'"></button>
            <span class="row-icon">{{ ag.icon || '🤖' }}</span>
            <div class="row-names">
              <div class="row-name-line">
                <strong>{{ ag.name }}</strong>
                <span class="mini-type-tag">{{ (ag.agent_type || 'llm').toUpperCase() }}</span>
                <span v-if="contarCronsAgente(ag) > 0" class="mini-cron-tag">⏰ {{ contarCronsAgente(ag) }}</span>
              </div>
              <div class="row-sub-line">
                <code class="row-slug">{{ ag.slug }}</code>
                <button
                  v-if="ag.slug"
                  type="button"
                  class="row-webhook-pill"
                  :class="{ copied: copiedWebhookSlug === ag.slug }"
                  @click.stop="copyAgentWebhook(ag.slug)"
                  :title="'Clique para copiar: ' + getAgentWebhookUrl(ag.slug)"
                >
                  🪝 /api/v1/webhook/agents/{{ ag.slug }} {{ copiedWebhookSlug === ag.slug ? '✅' : '📋' }}
                </button>
              </div>
            </div>
          </div>

          <div class="row-summary">
            <span v-if="ag.provider && ag.agent_type !== 'code'" class="summary-chip model-chip">{{ String(ag.provider).toUpperCase() }} • {{ ag.model }}</span>
            <span v-if="Array.isArray(ag.tools) && ag.tools.length" class="summary-chip tools-count">🛠️ {{ ag.tools.length }} tool{{ ag.tools.length > 1 ? 's' : '' }}</span>
            <span v-if="ag.api_key && ag.agent_type !== 'code'" class="summary-chip key-own">🔑 Própria</span>
          </div>

          <div class="row-actions" @click.stop>
            <!-- TOGGLE_STATUS_LISTA -->
            <button type="button" @click.stop="alternarStatusAgente(ag)" :disabled="alternandoStatusSlug === (ag.slug || String(ag.id))" :class="['btn-status-toggle', ag.is_active !== false ? 'on' : 'off']">
              {{ alternandoStatusSlug === (ag.slug || String(ag.id)) ? '⏳' : (ag.is_active !== false ? '🟢 Ativo' : '⏸️ Inativo') }}
            </button>
<!-- /TOGGLE_STATUS_LISTA -->
            <button type="button" @click="abrirModalEditarAgente(ag)" class="btn-xs-secondary">✏️ Editar</button>
            <button type="button" @click="excluirAgenteEspecialista(ag)" class="btn-xs-danger" title="Excluir">🗑️</button>
            <button type="button" @click="toggleExpandirAgente(ag.slug)" class="btn-icon-expand">{{ agenteExpandidoSlug === ag.slug ? '▲' : '▼' }}</button>
          </div>
        </div>

        <div v-if="agenteExpandidoSlug === ag.slug" class="agent-row-details">
          <p class="detail-desc">{{ ag.description || ag.system_prompt || 'Sem descrição configurada.' }}</p>
          <div v-if="ag.slug" class="detail-webhook-grid">
            <div class="detail-webhook">
              <span class="wh-tag">🪝 Externo (POST/GET)</span>
              <code>{{ getAgentWebhookUrl(ag.slug) }}</code>
              <button type="button" @click="copyAgentWebhook(ag.slug)" class="btn-xs-primary">
                {{ copiedWebhookSlug === ag.slug ? '✅ Copiado' : '📋 Copiar' }}
              </button>
            </div>
            <div class="detail-webhook">
              <span class="wh-tag">🏠 Local VM</span>
              <code>{{ getAgentLocalWebhookUrl(ag.slug) }}</code>
              <button type="button" @click="copiarUrlLocalAgente(ag.slug)" class="btn-xs-secondary">
                {{ copiedLocalSlug === ag.slug ? '✅ Copiado' : '📋 Copiar' }}
              </button>
            </div>
          </div>
          <div v-if="ag.endpoint_url" class="detail-meta-line">🌐 Endpoint: <code>{{ ag.endpoint_url }}</code></div>
          <div v-if="Array.isArray(ag.next_agent_slugs) && ag.next_agent_slugs.length" class="detail-meta-line">🔗 Próximos Nós: {{ ag.next_agent_slugs.join(', ') }}</div>
          <div v-else-if="ag.next_agent_slug" class="detail-meta-line">🔗 Próximo Nó: {{ ag.next_agent_slug }}</div>
          <div v-if="Array.isArray(ag.tools) && ag.tools.length" class="tools-chips compact-tools">
            <span v-for="t in ag.tools" :key="t" class="tool-chip">🛠️ {{ t }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- MODO 2: CARDS COMPACTOS (COM WEBHOOK VISÍVEL) -->
    <div v-else class="agents-compact-grid">
      <div v-for="ag in agentesFiltrados" :key="ag.id || ag.slug" :class="['agent-compact-card', { inactive: ag.is_active === false }]">
        <div class="compact-card-head">
          <div class="compact-card-title">
            <span class="row-icon">{{ ag.icon || '🤖' }}</span>
            <div style="min-width: 0;">
              <h3 :title="ag.name">{{ ag.name }}</h3>
              <code class="row-slug">{{ ag.slug }}</code>
            </div>
          </div>
          <div class="compact-head-right">
            <span class="mini-type-tag">{{ (ag.agent_type || 'llm').toUpperCase() }}</span>
            <button type="button" @click.stop="alternarStatusAgente(ag)" :disabled="alternandoStatusSlug === (ag.slug || String(ag.id))" :class="['status-dot-btn', ag.is_active !== false ? 'online' : 'offline']" :title="ag.is_active !== false ? 'Ativo - clique para desativar' : 'Inativo - clique para ativar'"></button>
          </div>
        </div>

        <p class="compact-card-desc" :title="ag.description || ag.system_prompt">{{ ag.description || ag.system_prompt || 'Sem descrição.' }}</p>

        <div v-if="ag.slug" class="card-webhook-bar">
          <input type="text" readonly :value="getAgentWebhookUrl(ag.slug)" @click.stop="($event.target as HTMLInputElement)?.select()" class="card-webhook-input" />
          <button type="button" @click.stop="copyAgentWebhook(ag.slug)" class="btn-xs-primary">
            {{ copiedWebhookSlug === ag.slug ? '✅' : '🪝' }}
          </button>
        </div>

        <div class="compact-card-meta">
          <span v-if="ag.provider && ag.agent_type !== 'code'" class="summary-chip model-chip">🧠 {{ String(ag.provider).toUpperCase() }} ({{ ag.model }})</span>
          <span v-if="contarCronsAgente(ag) > 0" class="mini-cron-tag">⏰ {{ contarCronsAgente(ag) }}</span>
        </div>

        <div v-if="Array.isArray(ag.tools) && ag.tools.length" class="tools-chips compact-tools">
          <span v-for="t in ag.tools.slice(0, 3)" :key="t" class="tool-chip">🛠️ {{ t }}</span>
          <span v-if="ag.tools.length > 3" class="tool-chip more-tools">+{{ ag.tools.length - 3 }}</span>
        </div>

        <div class="compact-card-footer">
          <!-- TOGGLE_STATUS_LISTA -->
            <button type="button" @click.stop="alternarStatusAgente(ag)" :disabled="alternandoStatusSlug === (ag.slug || String(ag.id))" :class="['btn-status-toggle', ag.is_active !== false ? 'on' : 'off']">
              {{ alternandoStatusSlug === (ag.slug || String(ag.id)) ? '⏳' : (ag.is_active !== false ? '🟢 Ativo' : '⏸️ Inativo') }}
            </button>
<!-- /TOGGLE_STATUS_LISTA -->
            <button type="button" @click="abrirModalEditarAgente(ag)" class="btn-xs-primary" style="flex:1;">✏️ Editar</button>
          <button type="button" @click="excluirAgenteEspecialista(ag)" class="btn-xs-danger">🗑️</button>
        </div>
      </div>
    </div>

<!-- MODAL DE CRIAR / EDITAR AGENTE -->
    <div v-if="exibirModalAgente" class="modal-backdrop" @click.self="exibirModalAgente = false">
      <div class="modal-card">
        <div class="modal-header">
          <h2>
            {{ agenteEmEdicao.id ? `✏️ Editar Agente: ${agenteEmEdicao.name}` : '➕ Criar Novo Agente Especialista' }}
          </h2>
          <button @click="exibirModalAgente = false" class="close-modal-btn">✕</button>
        </div>

        <div class="modal-body">
          <!-- ETAPA 1: IDENTIDADE -->
          <div class="step-section">
            <div class="step-badge">1. Identidade &amp; Papel no Ecossistema</div>
<!-- TOGGLE_STATUS_MODAL -->
          <div class="modal-status-row">
            <div><strong>Status do Subagente</strong><div style="font-size:0.72rem;color:#94a3b8;">Pausado: oculto do JARVIS, webhooks e cron.</div></div>
            <button type="button" @click="agenteEmEdicao.id ? alternarStatusAgente(agenteEmEdicao) : (agenteEmEdicao.is_active = agenteEmEdicao.is_active === false)" :class="['btn-status-toggle lg', agenteEmEdicao.is_active !== false ? 'on' : 'off']">
              {{ agenteEmEdicao.is_active !== false ? '🟢 Ativo (Pausar)' : '⏸️ Inativo (Ativar)' }}
            </button>
          </div>
<!-- /TOGGLE_STATUS_MODAL -->

            <div class="form-row">
              <div class="form-group icon-group">
                <label>Ícone</label>
                <input type="text" v-model="agenteEmEdicao.icon" class="input-field icon-input" placeholder="🤖" />
              </div>

              <div class="form-group" style="flex: 2;">
                <label>Nome do Agente Especialista</label>
                <input type="text" v-model="agenteEmEdicao.name" class="input-field" placeholder="Ex: Analista B3, Automação Casa..." />
              </div>

              <div class="form-group" style="flex: 2;">
                <label>Modo de Operação</label>
                <select v-model="agenteEmEdicao.agent_type" class="input-field">
                  <option value="llm">🧠 Agente de IA Cognitivo (LLM + Tools)</option>
                  <option value="code">💻 Nó de Script JavaScript (0 Tokens)</option>
                  <option value="api">🌐 Nó Direto REST API / Webhook</option>
                  <option value="mcp">🔌 Cliente Direto MCP</option>
                </select>
              </div>
            </div>

            <div class="form-group">
              <label style="color: #38bdf8; font-weight: 700;">
                🎯 Quando o JARVIS deve acionar este Agente? (Descrição para Tool Calling)
              </label>
              <input
                type="text"
                v-model="agenteEmEdicao.description"
                class="input-field"
                placeholder="Ex: Acione quando o usuário pedir cotações da B3, valuation ou análise de ativos."
              />
            </div>
          </div>

          <!-- ETAPA 2A: AGENTE COGNITIVO (LLM COM CHAVE INDIVIDUAL E TESTADOR) -->
          <div v-if="agenteEmEdicao.agent_type === 'llm'" class="step-section">
            <div class="step-badge">2. Cérebro do Agente (LLM, Chave Individual &amp; Prompt)</div>

            <div class="form-row">
              <div class="form-group">
                <label>Provedor de IA do Agente</label>
                <select v-model="agenteEmEdicao.provider" @change="aoMudarProvedorDoAgente" class="input-field">
                  <option value="groq">Groq (LPU Ultra-Rápido)</option>
                  <option value="gemini">Google Gemini (AI Studio)</option>
                  <option value="openai">OpenAI (GPT-4o / o3-mini)</option>
                  <option value="deepseek">DeepSeek (V3 / R1)</option>
                  <option value="openrouter">OpenRouter (Modelos Gratuitos :free)</option>
                  <option value="ollama">Ollama (Local Offline na VM)</option>
                </select>
              </div>

              <div class="form-group">
                <label>Modelo da IA</label>
                <select v-model="agenteEmEdicao.model" class="input-field">
                  <option
                    v-for="mod in modelosDoProvedor(agenteEmEdicao.provider)"
                    :key="mod.value"
                    :value="mod.value"
                  >
                    {{ mod.label }}
                  </option>
                </select>
              </div>

              <div class="form-group" style="max-width: 130px;">
                <label>Temperatura</label>
                <input type="number" step="0.1" min="0" max="1.5" v-model.number="agenteEmEdicao.temperature" class="input-field" />
              </div>
            </div>

            <div v-if="agenteEmEdicao.model === 'CUSTOM_INPUT'" class="form-group">
              <label>✍️ Digite o ID exato do Modelo</label>
              <input type="text" v-model="agenteEmEdicao.custom_model_id" class="input-field" placeholder="Ex: openai/gpt-oss-120b, openai/gpt-oss-20b..." />
            </div>

            <div class="form-group">
              <label>
                Chave de API Individual deste Agente
                <small style="color: #94a3b8; font-weight: normal;">(Preencha para separar o consumo de tokens deste especialista no console do provedor)</small>
              </label>
              <div class="key-input-container">
                <input
                  type="password"
                  v-model="agenteEmEdicao.api_key"
                  class="input-field"
                  placeholder="gsk_..., AIza..., sk-... (Deixe vazio para herdar a chave do JARVIS)"
                  style="flex: 1;"
                />
                <button
                  type="button"
                  @click="testarIaDoAgente"
                  :disabled="isTestingAgentLlm"
                  class="btn-test"
                  style="padding: 9px 18px; white-space: nowrap;"
                >
                  {{ isTestingAgentLlm ? '⏳ Testando...' : '⚡ Testar IA' }}
                </button>
              </div>
            </div>

            <!-- Feedback Visual do Teste de Conexão da IA -->
            <div
              v-if="agentLlmTestFeedback"
              :class="['llm-test-feedback', agentLlmTestSuccess ? 'success' : 'error']"
            >
              {{ agentLlmTestFeedback }}
            </div>

            <div class="form-group" style="margin-top: 12px;">
              <label>Base URL Customizada (Opcional)</label>
              <input
                type="text"
                v-model="agenteEmEdicao.base_url"
                class="input-field"
                placeholder="Ex: https://api.groq.com/openai/v1 ou http://localhost:11434/v1"
              />
            </div>

            <div class="form-group">
              <label>System Prompt (Regras e Instruções do Especialista)</label>
              <textarea
                v-model="agenteEmEdicao.system_prompt"
                rows="4"
                class="input-field"
                placeholder="Ex: Você é um analista financeiro sênior especialista na B3. Responda em português direto e analítico..."
              ></textarea>
            </div>
          </div>

          <!-- ETAPA 2B: API DIRETA / MCP (COM BOTÃO DE CONVERSÃO GLOBAL) -->
          <div v-else-if="agenteEmEdicao.agent_type === 'api' || agenteEmEdicao.agent_type === 'mcp'" class="step-section">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
              <div class="step-badge" style="margin-bottom: 0;">
                2. Configuração da Requisição Direta ({{ agenteEmEdicao.agent_type.toUpperCase() }})
              </div>

              <button 
                type="button"
                @click="converterRequisicaoEmConexaoGlobal"
                title="Transforma esta URL e Payload em um nó permanente na tabela external_connectors"
                class="btn-convert-global"
              >
                🌐 Converter em Conexão Global
              </button>
            </div>

            <div class="form-row">
              <div v-if="agenteEmEdicao.agent_type === 'api'" class="form-group" style="max-width: 130px;">
                <label>Método HTTP</label>
                <select v-model="agenteEmEdicao.http_method" class="input-field">
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="DELETE">DELETE</option>
                </select>
              </div>

              <div class="form-group" style="flex: 1;">
                <label v-pre>Endpoint URL (Aceita {{query}}, {{symbol}}, {{BASE_URL}})</label>
                <input
                  type="text"
                  v-model="agenteEmEdicao.endpoint_url"
                  class="input-field"
                  placeholder="Ex: https://brapi.dev/api/quote/{{symbol}}"
                />
              </div>

              <div class="form-group" style="max-width: 220px;">
                <label>Token Bearer / API Key</label>
                <input type="password" v-model="agenteEmEdicao.auth_token" class="input-field" placeholder="Token opcional..." />
              </div>
            </div>

            <div v-if="agenteEmEdicao.agent_type === 'api' && agenteEmEdicao.http_method !== 'GET'" class="form-group">
              <label v-pre>📦 Parâmetros JSON (Use {{query}} ou {{prompt}})</label>
              <textarea
                v-model="agenteEmEdicao.payload_template"
                rows="2"
                class="input-field"
                placeholder='Ex: {"ticker": "{{symbol}}", "pergunta": "{{query}}"}'
              ></textarea>
            </div>

            <div class="form-group">
              <label style="color: #10b981; font-weight: 700;">
                💬 Instrução de Resposta (Como extrair e apresentar os dados do JSON)
              </label>
              <textarea
                v-model="agenteEmEdicao.system_prompt"
                rows="3"
                class="input-field"
                placeholder="Ex: Extraia o preço atual e dividend yield e apresente de forma direta..."
              ></textarea>
            </div>
          </div>

          <!-- ETAPA 2C: SCRIPT JAVASCRIPT -->
          <div v-else-if="agenteEmEdicao.agent_type === 'code'" class="step-section">
            <div class="step-badge">2. Script JavaScript Determinístico (ZERO TOKENS)</div>
            <div class="form-group">
              <label>Código de Execução (Recebe `payload` e `env`)</label>
              <textarea
                v-model="agenteEmEdicao.code_snippet"
                rows="5"
                class="input-field"
                style="font-family: monospace;"
                placeholder="return { status: 'ok', recebido: payload };"
              ></textarea>
            </div>
          </div>

          <!-- ETAPA 3: FERRAMENTAS CONECTADAS -->
          <div class="step-section">
            <div class="tools-header-row">
              <div>
                <span class="step-badge" style="margin-bottom: 2px;">3. 🛠️ Ferramentas Conectadas</span>
                <p style="font-size: 12px; color: #94a3b8; margin: 4px 0 0 0;">
                  Selecione as tools que este agente tem autorização para disparar.
                </p>
              </div>
              <button
                type="button"
                @click="exibirCriadorDeFerramenta = !exibirCriadorDeFerramenta"
                class="btn-secondary"
              >
                {{ exibirCriadorDeFerramenta ? '✕ Fechar Criador' : '➕ Criar Nova Tool' }}
              </button>
            </div>

            <!-- CRIADOR INLINE DE TOOL -->
            <div v-if="exibirCriadorDeFerramenta" class="inline-tool-creator-box">
              <div class="form-row">
                <div class="form-group icon-group">
                  <label>Ícone</label>
                  <input type="text" v-model="rascunhoNovaFerramenta.icon" class="input-field icon-input" placeholder="🛠️" />
                </div>

                <div class="form-group" style="flex: 2;">
                  <label>Nome da Tool</label>
                  <input
                    type="text"
                    v-model="rascunhoNovaFerramenta.label"
                    class="input-field"
                    placeholder="Ex: Consultar Cotação / Webhook n8n"
                  />
                </div>

                <div class="form-group" style="flex: 1;">
                  <label>Tipo de Arquitetura</label>
                  <select v-model="rascunhoNovaFerramenta.tool_type" class="input-field">
                    <option value="http">🌐 HTTP / REST API</option>
                    <option value="mcp">🔌 Servidor MCP</option>
                    <option value="code">💻 Script JavaScript</option>
                    <option value="ssh">🖥️ Comando SSH</option>
                  </select>
                </div>
              </div>

              <div class="form-group">
                <label>Quando a IA deve usar esta Tool? (Descrição para Tool Calling)</label>
                <input
                  type="text"
                  v-model="rascunhoNovaFerramenta.description"
                  class="input-field"
                  placeholder="Ex: Use para buscar o preço de ativos na B3..."
                />
              </div>

              <div v-if="rascunhoNovaFerramenta.tool_type === 'http'" class="form-row">
                <div class="form-group" style="max-width: 115px;">
                  <label>Método</label>
                  <select v-model="rascunhoNovaFerramenta.http_method" class="input-field" style="color: #10b981; font-weight: 700;">
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                    <option value="DELETE">DELETE</option>
                  </select>
                </div>

                <div class="form-group" style="flex: 2;">
                  <label v-pre>Endpoint URL (Aceita {{query}}, {{symbol}}, {{BASE_URL}})</label>
                  <input
                    type="text"
                    v-model="rascunhoNovaFerramenta.endpoint_url"
                    class="input-field"
                    placeholder="https://..."
                  />
                </div>

                <div class="form-group" style="flex: 1;">
                  <label>Token Bearer / Key</label>
                  <input type="password" v-model="rascunhoNovaFerramenta.auth_token" class="input-field" placeholder="Token..." />
                </div>
              </div>

              <div v-if="feedbackCriadorFerramenta" style="font-size: 12px; color: #38bdf8; margin-bottom: 8px;">
                {{ feedbackCriadorFerramenta }}
              </div>

              <div class="actions-row" style="justify-content: flex-end;">
                <button type="button" @click="testarRascunhoDeFerramenta" class="btn-test">
                  ⚡ Testar Tool
                </button>
                <button type="button" @click="salvarFerramentaEVincularAoAgente" class="btn-primary">
                  💾 Salvar no Catálogo &amp; Vincular
                </button>
              </div>
            </div>

            <!-- CHECKBOXES DAS TOOLS -->
            <div class="tools-checkbox-grid">
              <div
                v-for="tool in catalogoFerramentasDisponiveis"
                :key="tool.id"
                class="tool-checkbox-card"
                :class="{ selected: Array.isArray(agenteEmEdicao.tools) && agenteEmEdicao.tools.includes(tool.id) }"
              >
                <label class="tool-label-click">
                  <input
                    type="checkbox"
                    :value="tool.id"
                    v-model="agenteEmEdicao.tools"
                  />
                  <span>{{ tool.icon || '🔌' }}</span>
                  <span class="tool-name-text">{{ tool.label }}</span>
                </label>

                <div class="tool-actions-box">
                  <span class="tool-badge-mini">{{ (tool.http_method || tool.tool_type || 'NÓ').toUpperCase() }}</span>
                  <button
                    type="button"
                    title="Excluir Conexão Permanentemente"
                    @click.stop.prevent="excluirConexaoDoCofre(tool.id, tool.label)"
                    class="btn-trash-inline"
                  >
                    🗑️
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- ETAPA 4: ENCADEAMENTO (PIPELINE 1:N) & CRON -->
          <div class="step-section">
            <div class="step-badge">4. Encadeamento Pipeline (Node-to-Node 1:N) &amp; Agendamento</div>
            
            <div class="form-group">
              <label style="color: #38bdf8; font-weight: 700;">
                🔗 Encadear Saída para Próximos Agentes (1:N Fan-Out - Marque quantos quiser)
              </label>
              <p style="font-size: 11px; color: #94a3b8; margin: -2px 0 8px 0;">
                A resposta deste especialista será despachada simultaneamente para todos os agentes selecionados.
              </p>

              <div class="agents-next-checkbox-grid">
                <label
                  v-for="other in listaAgentes.filter((a) => a.slug !== agenteEmEdicao.slug)"
                  :key="other.slug"
                  class="next-agent-checkbox-card"
                  :class="{ selected: Array.isArray(agenteEmEdicao.next_agent_slugs) && agenteEmEdicao.next_agent_slugs.includes(other.slug) }"
                >
                  <input
                    type="checkbox"
                    :value="other.slug"
                    v-model="agenteEmEdicao.next_agent_slugs"
                  />
                  <span>{{ other.icon || '🤖' }}</span>
                  <span class="agent-next-name">{{ other.name }} ({{ other.slug }})</span>
                </label>
                <div v-if="listaAgentes.filter((a) => a.slug !== agenteEmEdicao.slug).length === 0" style="padding: 10px; font-size: 12px; color: #64748b;">
                  Nenhum outro agente cadastrado para encadeamento.
                </div>
              </div>
            </div>

            <div class="form-row" style="margin-top: 10px;">
              
        <!-- CONSTRUTOR VISUAL DE AGENDAMENTO AUTOMÁTICO (DATA, HORÁRIO E FREQUÊNCIA) -->
        <div style="background: #020617; border: 1px solid #0284c7; border-radius: 10px; padding: 14px; margin-top: 12px;">
        <div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px;">
            <strong style="color: #38bdf8; font-size: 13px;">⏰ Disparos Automáticos deste Especialista ({{ getListaDisparosModal().length }})</strong>
            <button type="button" @click="adicionarDisparoNoAgente" style="background: #0284c7; color: #fff; border: none; padding: 9px 14px; border-radius: 7px; font-size: 13px; font-weight: 700; cursor: pointer; width: 100%;">
              ➕ Adicionar Novo Disparo
            </button>
          </div>
          <div v-if="getListaDisparosModal().length === 0" style="background: #0f172a; border: 1px dashed #334155; padding: 10px; border-radius: 8px; font-size: 12px; color: #94a3b8; text-align: center;">
            Nenhum disparo programado. Clique em <strong>➕ Adicionar Novo Disparo</strong> acima.
          </div>
          <div v-for="(sched, idx) in getListaDisparosModal()" :key="sched.id || idx" style="background: #0f172a; border: 1px solid #1e3a5f; border-radius: 8px; padding: 12px; margin-top: 10px; display: flex; flex-direction: column; gap: 8px;">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
              <div style="display: flex; align-items: center; gap: 6px; flex: 1; min-width: 160px;">
                <input type="checkbox" v-model="sched.enabled" @change="sincronizarCamposLegadosAgendamento" />
                <input v-model="sched.label" placeholder="Nome do disparo" style="flex: 1; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 5px 8px; border-radius: 5px; font-size: 12px; font-weight: 600;" />
              </div>
              <div style="display: flex; gap: 6px;">
                <button v-if="agenteEmEdicao.slug" type="button" :disabled="executandoCronManual" @click="dispararCronAgora(agenteEmEdicao.slug, sched.schedule_prompt, sched.id)" style="background: #059669; color: #fff; border: none; padding: 5px 10px; border-radius: 5px; font-size: 11px; font-weight: 600; cursor: pointer;">{{ executandoCronManual ? '⏳...' : '▶ Testar Este' }}</button>
                <button type="button" @click="removerDisparoDoAgente(idx)" style="background: #7f1d1d; color: #fecaca; border: none; padding: 5px 9px; border-radius: 5px; font-size: 11px; cursor: pointer;">🗑️</button>
              </div>
            </div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px;">
              <div>
                <label style="display: block; font-size: 11px; color: #94a3b8; margin-bottom: 3px;">Frequência</label>
                <select v-model="sched.modo" @change="recalcularItemCron(sched)" style="width: 100%; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 6px; border-radius: 6px; font-size: 12px;">
                  <option value="diario">📅 Todos os dias</option>
                  <option value="dias_uteis">💼 Segunda a Sexta</option>
                  <option value="data_unica">🗓️ Data específica</option>
                  <option value="semanal">📆 Dia da semana</option>
                  <option value="intervalo">🔁 A cada X min/h</option>
                  <option value="custom">⚙️ Cron manual</option>
                </select>
              </div>
              <div v-if="sched.modo === 'intervalo'">
                <label style="display: block; font-size: 11px; color: #94a3b8; margin-bottom: 3px;">Intervalo</label>
                <select v-model="sched.intervalo" @change="recalcularItemCron(sched)" style="width: 100%; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 6px; border-radius: 6px; font-size: 12px;">
                  <option value="*/5 * * * *">A cada 5 min</option>
                  <option value="*/15 * * * *">A cada 15 min</option>
                  <option value="*/30 * * * *">A cada 30 min</option>
                  <option value="0 * * * *">A cada 1 hora</option>
                  <option value="0 */6 * * *">A cada 6 horas</option>
                </select>
              </div>
              <div v-if="sched.modo === 'data_unica'">
                <label style="display: block; font-size: 11px; color: #94a3b8; margin-bottom: 3px;">Data</label>
                <input type="date" v-model="sched.data" @change="recalcularItemCron(sched)" style="width: 100%; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 5px; border-radius: 6px; font-size: 12px;" />
              </div>
              <div v-if="sched.modo === 'semanal'">
                <label style="display: block; font-size: 11px; color: #94a3b8; margin-bottom: 3px;">Dia</label>
                <select v-model="sched.diaSemana" @change="recalcularItemCron(sched)" style="width: 100%; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 6px; border-radius: 6px; font-size: 12px;">
                  <option value="1">Segunda</option><option value="2">Terça</option><option value="3">Quarta</option><option value="4">Quinta</option><option value="5">Sexta</option><option value="6">Sábado</option><option value="0">Domingo</option>
                </select>
              </div>
              <div v-if="['diario', 'dias_uteis', 'data_unica', 'semanal'].includes(sched.modo || 'diario')">
                <label style="display: block; font-size: 11px; color: #94a3b8; margin-bottom: 3px;">Horário</label>
                <input type="time" v-model="sched.hora" @change="recalcularItemCron(sched)" style="width: 100%; background: #020617; color: #38bdf8; border: 1px solid #334155; padding: 5px; border-radius: 6px; font-size: 12px; font-weight: 700;" />
              </div>
              <div v-if="sched.modo === 'custom'">
                <label style="display: block; font-size: 11px; color: #94a3b8; margin-bottom: 3px;">Cron</label>
                <input v-model="sched.cron_expression" @input="sincronizarCamposLegadosAgendamento" style="width: 100%; background: #020617; color: #38bdf8; border: 1px solid #334155; padding: 5px; border-radius: 6px; font-family: monospace; font-size: 12px;" />
              </div>
            </div>
            <div style="font-size: 11px; color: #7dd3fc; display: flex; justify-content: space-between;">
              <span>📌 {{ descreverCronAmigavel(sched.cron_expression) }}</span>
              <code style="color: #64748b;">{{ sched.cron_expression }}</code>
            </div>
            <textarea v-model="sched.schedule_prompt" @input="sincronizarCamposLegadosAgendamento" rows="2" placeholder="Ordem que será executada neste horário..." style="width: 100%; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 7px; border-radius: 6px; font-size: 12px;"></textarea>
          </div>
          <pre v-if="saidaCronManual" style="margin-top: 8px; background: #0f172a; color: #38bdf8; padding: 8px; border-radius: 6px; font-size: 11px; max-height: 120px; overflow: auto; white-space: pre-wrap;">{{ saidaCronManual }}</pre>
        </div>

        <!-- CONSOLE OPERACIONAL DO AGENTE HACKER & ERROR TRIGGER -->
        <div style="background: #020617; border: 1px solid #10b981; border-radius: 10px; padding: 12px; margin-top: 10px;">
          <label style="display: flex; align-items: center; gap: 8px; color: #10b981; font-weight: 700; font-size: 12px; cursor: pointer; margin-bottom: 8px;">
            <input type="checkbox" v-model="agenteEmEdicao.is_error_trigger" />
            🕵️‍♂️ Supervisor de Falhas (Error Trigger / Self-Healing Automático)
          </label>
          <div style="display: flex; flex-wrap: wrap; gap: 6px;">
            <button type="button" :disabled="rodandoHacker" @click="executarOperacaoHacker('self_healing_debug', agenteEmEdicao.slug)" style="background: #059669; color: #fff; border: none; padding: 5px 10px; border-radius: 5px; font-size: 11px; font-weight: 600; cursor: pointer;">🔧 Self-Healing (Logs)</button>
            <button type="button" :disabled="rodandoHacker" @click="executarOperacaoHacker('red_team_audit', agenteEmEdicao.slug)" style="background: #e11d48; color: #fff; border: none; padding: 5px 10px; border-radius: 5px; font-size: 11px; font-weight: 600; cursor: pointer;">🛡️ Red Team OWASP</button>
            <button type="button" :disabled="rodandoHacker" @click="executarOperacaoHacker('api_probe', agenteEmEdicao.slug)" style="background: #0284c7; color: #fff; border: none; padding: 5px 10px; border-radius: 5px; font-size: 11px; font-weight: 600; cursor: pointer;">🌐 API Probe</button>
            <button type="button" :disabled="rodandoHacker" @click="executarOperacaoHacker('sandbox_code_test', agenteEmEdicao.slug)" style="background: #7c3aed; color: #fff; border: none; padding: 5px 10px; border-radius: 5px; font-size: 11px; font-weight: 600; cursor: pointer;">🧪 Sandbox</button>
          </div>
          <pre v-if="relatorioHacker" style="margin-top: 6px; background: #0f172a; color: #a7f3d0; padding: 8px; border-radius: 6px; font-size: 11px; max-height: 140px; overflow: auto; white-space: pre-wrap;">{{ relatorioHacker }}</pre>
        </div>

            </div>
          </div>
        </div>

        <div class="modal-footer">
          <button @click="exibirModalAgente = false" class="btn-secondary">Cancelar</button>
          <button @click="salvarAgenteEspecialista" class="btn-primary">💾 Salvar Especialista</button>
        </div>
      </div>
    </div>
  
    <!-- PLAYGROUND ISOLADO, ROLLBACK DE PROMPTS E WEBHOOKS HMAC (TESTE / PROD) -->
    <div v-if="agenteEmEdicao?.slug" style="margin-top:14px;border-top:1px solid #1e293b;padding-top:12px;">
      <div style="background:#020617;border:1px solid #1e293b;border-radius:8px;padding:10px;margin-bottom:10px;font-size:11px;font-family:monospace;">
        <div style="color:#38bdf8;font-weight:700;margin-bottom:4px;">🔐 Webhooks Blindados (Header: x-hmac-signature)</div>
        <div style="color:#fbbf24;">🧪 TESTE: {{ originBaseUrl }}/api/v1/webhook/test/{{ agenteEmEdicao.slug }}</div>
        <div style="color:#34d399;">🚀 PROD: {{ originBaseUrl }}/api/v1/webhook/prod/{{ agenteEmEdicao.slug }}</div>
      </div>

      <div style="background:#020617;border:1px solid #1e293b;border-radius:8px;padding:10px;margin-bottom:10px;">
        <div style="font-size:12px;font-weight:700;color:#a78bfa;margin-bottom:6px;">🧪 Playground de Teste Isolado</div>
        <div style="display:flex;gap:6px;">
          <input v-model="sandboxPrompt" placeholder="Entrada de teste para este especialista..." style="flex:1;background:#0f172a;color:#fff;border:1px solid #334155;padding:6px 8px;border-radius:6px;font-size:12px;" />
          <button type="button" :disabled="rodandoSandbox" @click="executarPlaygroundAgente" style="background:#7c3aed;color:#fff;border:none;padding:6px 12px;border-radius:6px;font-size:12px;cursor:pointer;">{{ rodandoSandbox ? '⏳...' : '▶ Testar' }}</button>
        </div>
        <pre v-if="sandboxSaida" style="margin-top:6px;background:#0f172a;color:#22c55e;padding:8px;border-radius:6px;font-size:11px;max-height:110px;overflow:auto;white-space:pre-wrap;">{{ sandboxSaida }}</pre>
      </div>

      <div style="background:#020617;border:1px solid #1e293b;border-radius:8px;padding:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span style="font-size:12px;font-weight:700;color:#f59e0b;">⏪ Rollback de Prompts (prompt_versions)</span>
          <button type="button" @click="carregarHistoricoPrompts(agenteEmEdicao.slug)" style="background:#1e293b;color:#cbd5e1;border:none;padding:3px 8px;border-radius:4px;font-size:11px;cursor:pointer;">🔄 Listar Versões</button>
        </div>
        <div v-for="v in versoesPrompt" :key="v.id" style="display:flex;justify-content:space-between;align-items:center;gap:8px;background:#0f172a;padding:5px 8px;border-radius:5px;margin-top:4px;font-size:11px;">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#cbd5e1;">#{{ v.id }}: {{ v.system_prompt }}</span>
          <button type="button" @click="restaurarPromptVersao(v.id)" style="background:#d97706;color:#fff;border:none;padding:3px 8px;border-radius:4px;cursor:pointer;">⏪ Restaurar</button>
        </div>
      </div>
    </div>

</section>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted, computed, watch } from 'vue';

const ENDPOINTS_PADRAO: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1'
};

const modelosPadrao: Record<string, Array<{ label: string; value: string }>> = {
  groq: [
    { label: '✍️ Inserir ID Manual da Groq', value: 'CUSTOM_INPUT' },
    { label: 'GPT-OSS 120B (Reasoning)', value: 'openai/gpt-oss-120b' },
    { label: 'Llama 3.3 70B Versatile', value: 'openai/gpt-oss-20b' },
    { label: 'Llama 3.1 8B Instant', value: 'llama-3.1-8b-instant' }
  ],
  gemini: [
    { label: '✍️ Inserir ID Manual do Gemini', value: 'CUSTOM_INPUT' },
    { label: 'Gemini 2.5 Flash (Recomendado)', value: 'gemini-3.8-flash' },
    { label: 'Gemini 2.0 Flash', value: 'gemini-2.0-flash' },
    { label: 'Gemini 1.5 Flash', value: 'gemini-1.5-flash' },
    { label: 'Gemini 2.5 Pro', value: 'gemini-2.5-pro' }
  ],
  openai: [
    { label: '✍️ Inserir ID Manual da OpenAI', value: 'CUSTOM_INPUT' },
    { label: 'GPT-4o Mini', value: 'gpt-4o-mini' },
    { label: 'GPT-4o', value: 'gpt-4o' },
    { label: 'o3-mini (Reasoning)', value: 'o3-mini' }
  ],
  deepseek: [
    { label: '✍️ Inserir ID Manual da DeepSeek', value: 'CUSTOM_INPUT' },
    { label: 'DeepSeek V3 (Chat)', value: 'deepseek-chat' },
    { label: 'DeepSeek R1 (Reasoner)', value: 'deepseek-reasoner' }
  ],
  openrouter: [
    { label: '✍️ Inserir ID Manual do OpenRouter', value: 'CUSTOM_INPUT' },
    { label: 'Llama 3.3 70B Instruct (:free)', value: 'meta-llama/llama-3.3-70b-instruct:free' },
    { label: 'DeepSeek R1 (:free)', value: 'deepseek/deepseek-r1:free' },
    { label: 'DeepSeek V3 (:free)', value: 'deepseek/deepseek-chat:free' },
    { label: 'Gemini 2.0 Flash (:free)', value: 'google/gemini-2.0-flash-exp:free' },
    { label: 'Qwen 2.5 72B Instruct (:free)', value: 'qwen/qwen-2.5-72b-instruct:free' }
  ],
  ollama: [
    { label: '✍️ Inserir ID Manual do Ollama', value: 'CUSTOM_INPUT' },
    { label: 'Qwen 2.5 3B (Local VM)', value: 'qwen2.5:3b' },
    { label: 'Qwen 2.5 3B (Conversacional)', value: 'qwen2.5:3b' },
    { label: 'Mistral 7B (Local)', value: 'mistral' }
  ]
};

const listaAgentes = ref<any[]>([]);
const exibirModalAgente = ref(false);
const editandoAgenteAtivo = ref(false);
const catalogoFerramentasDisponiveis = ref<any[]>([]);
const exibirCriadorDeFerramenta = ref(false);
const feedbackCriadorFerramenta = ref('');

// Estado reativo do testador de conexão da IA do Agente
const isTestingAgentLlm = ref(false);
const agentLlmTestFeedback = ref('');
const agentLlmTestSuccess = ref(false);

const rascunhoNovaFerramenta = reactive({
  icon: '🛠️',
  label: '',
  description: '',
  tool_type: 'http',
  http_method: 'GET',
  endpoint_url: '',
  auth_token: '',
  payload_template: '',
  code_snippet: ''
});

const agenteEmEdicao = ref<any>({
  id: null,
  name: '',
  slug: '',
  icon: '🤖',
  description: '',
  agent_type: 'llm',
  provider: 'groq',
  model: 'openai/gpt-oss-20b',
  custom_model_id: '',
  temperature: 0.2,
  api_key: '',
  base_url: ENDPOINTS_PADRAO.groq,
  system_prompt: '',
  endpoint_url: '',
  http_method: 'POST',
  auth_token: '',
  payload_template: '',
  code_snippet: 'return { status: "ok", resultado: payload };',
  tools: [] as string[],
  next_agent_slug: null,
  next_agent_slugs: [] as string[],
  cron_expression: '*/5 * * * *',
  is_active: true
});

function modelosDoProvedor(prov: string) {
  const chave = (prov || 'groq').toLowerCase();
  return modelosPadrao[chave] || [{ label: `✍️ Inserir ID Manual (${chave.toUpperCase()})`, value: 'CUSTOM_INPUT' }];
}

async function testarIaDoAgente() {
  if (!agenteEmEdicao.value) return;
  isTestingAgentLlm.value = true;
  agentLlmTestFeedback.value = '';
  agentLlmTestSuccess.value = false;

  const prov = (agenteEmEdicao.value.provider || 'groq').toLowerCase();
  const modelToTest =
    agenteEmEdicao.value.model === 'CUSTOM_INPUT' && agenteEmEdicao.value.custom_model_id?.trim()
      ? agenteEmEdicao.value.custom_model_id.trim()
      : agenteEmEdicao.value.model;

  try {
    const res = await fetch('/api/v1/brain-config/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: prov,
        model: modelToTest,
        api_key: agenteEmEdicao.value.api_key?.trim() || undefined,
        base_url: agenteEmEdicao.value.base_url?.trim() || undefined
      })
    });
    const json = await res.json();
    if (json.success) {
      agentLlmTestSuccess.value = true;
      agentLlmTestFeedback.value = `🟢 Conexão validada com sucesso! Provedor: ${json.provider?.toUpperCase()} | Modelo: ${json.usedModel || modelToTest}`;
    } else {
      agentLlmTestSuccess.value = false;
      agentLlmTestFeedback.value = `🔴 Erro: ${json.error || 'Credenciais recusadas pelo provedor.'}`;
    }
  } catch (err: any) {
    agentLlmTestSuccess.value = false;
    agentLlmTestFeedback.value = `🔴 Falha de rede: ${err.message}`;
  } finally {
    isTestingAgentLlm.value = false;
  }
}

async function carregarCatalogoDeFerramentas() {
  try {
    const res = await fetch('/api/v1/connectors');
    const json = await res.json();
    if (json.success && Array.isArray(json.data)) {
      catalogoFerramentasDisponiveis.value = json.data.map((item: any) => {
        const id = item.provider_key;
        const cfg = item.config || {};
        return {
          id,
          icon: item.icon || '🔌',
          label: item.name || id,
          description: item.description || cfg.description || '',
          http_method: cfg.http_method || item.http_method || 'GET',
          tool_type: cfg.tool_type || 'http',
          endpoint_url: cfg.endpoint_url || item.endpoint_url || ''
        };
      });
    }
  } catch (err) {
    console.warn('Falha ao carregar catálogo de ferramentas:', err);
  }
}

async function converterRequisicaoEmConexaoGlobal() {
  if (!agenteEmEdicao.value) return;

  const endpoint = (agenteEmEdicao.value.endpoint_url || '').trim();
  if (!endpoint) {
    alert('Preencha a Endpoint URL da requisição antes de converter.');
    return;
  }

  // 1. Sugestão de nome amigável
  const nomeSugerido = agenteEmEdicao.value.name ? `${agenteEmEdicao.value.name} (API)` : 'Nova Conexão Webhook';
  const nomeConexao = prompt('Nome desta Conexão Global (aparecerá nos checkboxes de todos os agentes):', nomeSugerido);
  if (!nomeConexao || !nomeConexao.trim()) return;

  // 2. Chave padronizada (provider_key)
  const chaveProvedor = 'conn_' + nomeConexao
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');

  const httpMethod = (agenteEmEdicao.value.http_method || 'POST').toUpperCase();
  const token = (agenteEmEdicao.value.auth_token || '').trim();
  const payloadJson = agenteEmEdicao.value.payload_template || '';

  const payloadConexao = {
    provider_key: chaveProvedor,
    name: nomeConexao.trim(),
    category: 'Webhooks & APIs',
    icon: '🪝',
    description: `Conexão global originada do agente "${agenteEmEdicao.value.name}".`,
    is_enabled: true,
    endpoint_url: endpoint,
    http_method: httpMethod,
    api_key: token,
    auth_token: token,
    payload_template: payloadJson,
    config: {
      endpoint_url: endpoint,
      http_method: httpMethod,
      api_key: token,
      auth_token: token,
      payload_template: payloadJson
    }
  };

  try {
    let res = await fetch('/api/v1/connectors', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadConexao)
    });

    if (!res.ok && res.status === 404) {
      res = await fetch('/api/v1/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadConexao)
      });
    }

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Falha ao salvar conexão.');
    }

    // 3. Atualiza o catálogo de ferramentas deste componente
    await carregarCatalogoDeFerramentas();

    // 4. Marca o checkbox na hora no agente em edição
    if (!Array.isArray(agenteEmEdicao.value.tools)) {
      agenteEmEdicao.value.tools = [];
    }
    if (!agenteEmEdicao.value.tools.includes(chaveProvedor)) {
      agenteEmEdicao.value.tools.push(chaveProvedor);
    }

    alert(`✅ Conexão "${nomeConexao}" registrada no banco com sucesso!\n\nEla já está disponível no catálogo de checkboxes para todos os agentes.`);
  } catch (err: any) {
    alert(`❌ Erro ao converter conexão: ${err.message}`);
  }
}

async function excluirConexaoDoCofre(chaveProvedor: string, nome?: string) {
  if (!confirm(`Deseja realmente EXCLUIR a conexão "${nome || chaveProvedor}" permanentemente?`)) return;

  try {
    const res = await fetch(`/api/v1/connectors/${encodeURIComponent(chaveProvedor)}`, {
      method: 'DELETE'
    });
    const json = await res.json();

    if (json.success) {
      catalogoFerramentasDisponiveis.value = catalogoFerramentasDisponiveis.value.filter(
        (t) => t.id.toLowerCase() !== chaveProvedor.toLowerCase()
      );
      if (Array.isArray(agenteEmEdicao.value.tools)) {
        agenteEmEdicao.value.tools = agenteEmEdicao.value.tools.filter(
          (k: string) => k.toLowerCase() !== chaveProvedor.toLowerCase()
        );
      }
      alert(`🗑️ Conexão "${nome || chaveProvedor}" removida com sucesso!`);
      await buscarAgentesEspecialistas();
    } else {
      alert(`Erro: ${json.error || 'Falha ao excluir conexão'}`);
    }
  } catch (err: any) {
    alert(`Erro de comunicação: ${err.message}`);
  }
}

async function testarRascunhoDeFerramenta() {
  if (rascunhoNovaFerramenta.tool_type !== 'code' && !rascunhoNovaFerramenta.endpoint_url.trim()) {
    feedbackCriadorFerramenta.value = '⚠️ Informe a Endpoint URL ou comando para testar.';
    return;
  }
  feedbackCriadorFerramenta.value = '⏳ Testando requisição da Tool...';
  try {
    const res = await fetch('/api/v1/connectors/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testQuery: 'PETR4',
        config: {
          tool_type: rascunhoNovaFerramenta.tool_type,
          http_method: rascunhoNovaFerramenta.http_method,
          endpoint_url: rascunhoNovaFerramenta.endpoint_url.trim(),
          auth_token: rascunhoNovaFerramenta.auth_token.trim(),
          payload_template: rascunhoNovaFerramenta.payload_template.trim(),
          code_snippet: rascunhoNovaFerramenta.code_snippet
        }
      })
    });
    const json = await res.json();
    if (json.success) {
      feedbackCriadorFerramenta.value = `🟢 ${json.message || `Tool respondeu HTTP ${json.status || 200} em ${json.latencyMs || 0}ms!`}`;
    } else {
      feedbackCriadorFerramenta.value = `🔴 Erro: ${json.error || 'Status ' + (json.status || 500)}`;
    }
  } catch (err: any) {
    feedbackCriadorFerramenta.value = `🔴 Falha: ${err.message}`;
  }
}

async function salvarFerramentaEVincularAoAgente() {
  if (!rascunhoNovaFerramenta.label.trim()) {
    feedbackCriadorFerramenta.value = '⚠️ Digite um nome para a Ferramenta.';
    return;
  }

  const id = rascunhoNovaFerramenta.label
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  const payload = {
    provider_key: id,
    name: rascunhoNovaFerramenta.label.trim(),
    category: rascunhoNovaFerramenta.tool_type === 'mcp' ? 'MCP Tool' : 'Custom API Tool',
    icon: rascunhoNovaFerramenta.icon || '🛠️',
    description:
      rascunhoNovaFerramenta.description.trim() ||
      `Executa a ferramenta ${rascunhoNovaFerramenta.label.trim()}`,
    is_enabled: true,
    config: {
      tool_type: rascunhoNovaFerramenta.tool_type,
      http_method: rascunhoNovaFerramenta.http_method,
      endpoint_url: rascunhoNovaFerramenta.endpoint_url.trim(),
      auth_token: rascunhoNovaFerramenta.auth_token.trim(),
      payload_template: rascunhoNovaFerramenta.payload_template.trim(),
      code_snippet: rascunhoNovaFerramenta.code_snippet,
      description: rascunhoNovaFerramenta.description.trim()
    }
  };

  try {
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

    await carregarCatalogoDeFerramentas();

    if (agenteEmEdicao.value) {
      if (!Array.isArray(agenteEmEdicao.value.tools)) agenteEmEdicao.value.tools = [];
      if (!agenteEmEdicao.value.tools.includes(id)) {
        agenteEmEdicao.value.tools.push(id);
      }
    }

    rascunhoNovaFerramenta.label = '';
    rascunhoNovaFerramenta.description = '';
    rascunhoNovaFerramenta.endpoint_url = '';
    rascunhoNovaFerramenta.auth_token = '';
    rascunhoNovaFerramenta.payload_template = '';
    rascunhoNovaFerramenta.code_snippet = '';
    feedbackCriadorFerramenta.value = '';
    exibirCriadorDeFerramenta.value = false;
  } catch (err: any) {
    feedbackCriadorFerramenta.value = `🔴 Erro ao salvar: ${err.message}`;
  }
}

async function buscarAgentesEspecialistas() {
  try {
    const res = await fetch('/api/v1/agents');
    const json = await res.json();
    if (json.success && Array.isArray(json.data)) {
      listaAgentes.value = json.data.map((ag: any) => ({
        ...ag,
        tools: Array.isArray(ag.tools)
          ? ag.tools
          : typeof ag.tools === 'string'
          ? (() => {
              try {
                return JSON.parse(ag.tools);
              } catch {
                return [];
              }
            })()
          : [],
        next_agent_slugs: Array.isArray(ag.next_agent_slugs)
          ? ag.next_agent_slugs
          : typeof ag.next_agent_slugs === 'string'
          ? (() => {
              try {
                return JSON.parse(ag.next_agent_slugs);
              } catch {
                return ag.next_agent_slug ? [ag.next_agent_slug] : [];
              }
            })()
          : ag.next_agent_slug ? [ag.next_agent_slug] : []
      }));
    }
  } catch (err) {
    console.error('Erro ao carregar especialistas:', err);
  }
}

function abrirModalNovoAgente() {
  editandoAgenteAtivo.value = false;
  agentLlmTestFeedback.value = '';
  agentLlmTestSuccess.value = false;
  isTestingAgentLlm.value = false;

  agenteEmEdicao.value = {
    id: null,
    name: '',
    slug: '',
    icon: '🤖',
    description: '',
    agent_type: 'llm',
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    custom_model_id: '',
    temperature: 0.2,
    api_key: '',
    base_url: ENDPOINTS_PADRAO.groq,
    system_prompt: '',
    endpoint_url: '',
    http_method: 'POST',
    auth_token: '',
    payload_template: '',
    code_snippet: 'return { status: "ok", resultado: payload };',
    tools: [] as string[],
    next_agent_slug: null,
    next_agent_slugs: [] as string[],
    cron_expression: '*/5 * * * *',
    is_active: true
  };
  exibirModalAgente.value = true;
}

function abrirModalEditarAgente(ag: any) {
  editandoAgenteAtivo.value = true;
  agentLlmTestFeedback.value = '';
  agentLlmTestSuccess.value = false;
  isTestingAgentLlm.value = false;

  const prov = ag.provider || 'groq';
  const lista = modelosDoProvedor(prov);
  const existe = lista.some((m) => m.value === ag.model && m.value !== 'CUSTOM_INPUT');

  let slugsIniciais: string[] = [];
  if (Array.isArray(ag.next_agent_slugs)) {
    slugsIniciais = [...ag.next_agent_slugs];
  } else if (typeof ag.next_agent_slugs === 'string') {
    try {
      slugsIniciais = JSON.parse(ag.next_agent_slugs);
    } catch {
      slugsIniciais = [];
    }
  }
  if (slugsIniciais.length === 0 && ag.next_agent_slug) {
    slugsIniciais = [ag.next_agent_slug];
  }

  agenteEmEdicao.value = {
    ...ag,
    icon: ag.icon || '🤖',
    agent_type: ag.agent_type || 'llm',
    provider: prov,
    model: existe ? ag.model : 'CUSTOM_INPUT',
    custom_model_id: existe ? '' : ag.model || '',
    temperature: Number(ag.temperature ?? 0.2),
    api_key: ag.api_key || '',
    base_url: ag.base_url || ENDPOINTS_PADRAO[prov] || '',
    tools: Array.isArray(ag.tools) ? [...ag.tools] : [],
    next_agent_slug: ag.next_agent_slug || null,
    next_agent_slugs: slugsIniciais,
    cron_expression: ag.cron_expression || '*/5 * * * *'
  };
  exibirModalAgente.value = true;
}

function aoMudarProvedorDoAgente() {
  const prov = (agenteEmEdicao.value.provider || 'groq').toLowerCase();
  agenteEmEdicao.value.base_url = ENDPOINTS_PADRAO[prov] || ENDPOINTS_PADRAO.groq;
  const lista = modelosDoProvedor(prov);
  const primeiroValido = lista.find((m) => m.value !== 'CUSTOM_INPUT');
  if (primeiroValido) {
    agenteEmEdicao.value.model = primeiroValido.value;
  } else {
    agenteEmEdicao.value.model = 'CUSTOM_INPUT';
  }
  agentLlmTestFeedback.value = '';
}

async function salvarAgenteEspecialista() {
  try {
    if (!agenteEmEdicao.value.name?.trim()) {
      alert('Informe o nome do especialista.');
      return;
    }
    if (!agenteEmEdicao.value.slug?.trim()) {
      agenteEmEdicao.value.slug = agenteEmEdicao.value.name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');
    }

    const modeloFinal =
      agenteEmEdicao.value.model === 'CUSTOM_INPUT' && agenteEmEdicao.value.custom_model_id?.trim()
        ? agenteEmEdicao.value.custom_model_id.trim()
        : agenteEmEdicao.value.model;

    const nextSlugs = Array.isArray(agenteEmEdicao.value.next_agent_slugs)
      ? agenteEmEdicao.value.next_agent_slugs
      : [];
    const primaryNextSlug = nextSlugs.length > 0 ? nextSlugs[0] : (agenteEmEdicao.value.next_agent_slug || null);

    const payload = {
      ...agenteEmEdicao.value,
      model: modeloFinal,
      api_key: agenteEmEdicao.value.api_key?.trim() || null,
      base_url: agenteEmEdicao.value.base_url?.trim() || null,
      next_agent_slug: primaryNextSlug,
      next_agent_slugs: nextSlugs,
      response_instruction: agenteEmEdicao.value.system_prompt
    };

    const isEdit = editandoAgenteAtivo.value && agenteEmEdicao.value.id;
    const url = isEdit ? `/api/v1/agents/${agenteEmEdicao.value.id}` : '/api/v1/agents';
    const method = isEdit ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (json.success) {
      exibirModalAgente.value = false;
      await buscarAgentesEspecialistas();
    } else {
      alert(`Erro ao salvar especialista: ${json.error}`);
    }
  } catch (err: any) {
    alert(`Falha ao salvar especialista: ${err.message}`);
  }
}

async function excluirAgenteEspecialista(ag: any) {
  if (!confirm(`Deseja realmente excluir o especialista "${ag.name}"?`)) return;
  try {
    await fetch(`/api/v1/agents/${ag.id || ag.slug}`, { method: 'DELETE' });
    await buscarAgentesEspecialistas();
  } catch (err) {
    console.error('Erro ao excluir agente:', err);
  }
}

onMounted(async () => {
  await buscarAgentesEspecialistas();
  await carregarCatalogoDeFerramentas();
});

const originBaseUrl = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3333';
const sandboxPrompt = ref(''); const sandboxSaida = ref(''); const rodandoSandbox = ref(false);
const versoesPrompt = ref<any[]>([]);

async function executarPlaygroundAgente() {
  if (!agenteEmEdicao.value) return; rodandoSandbox.value = true; sandboxSaida.value = 'Testando...';
  try {
    const r = await fetch('/api/v1/agents/sandbox', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: agenteEmEdicao.value, testInput: sandboxPrompt.value || 'Teste isolado.' }) });
    const j = await r.json();
    sandboxSaida.value = j.success ? `[${j.latencyMs}ms] ${typeof j.output === 'string' ? j.output : JSON.stringify(j.output)}` : `❌ ${j.error}`;
  } catch (e: any) { sandboxSaida.value = `❌ ${e.message}`; } finally { rodandoSandbox.value = false; }
}
async function carregarHistoricoPrompts(slug: string) {
  try { const r = await fetch(`/api/v1/prompts/versions/${encodeURIComponent(slug)}`); const j = await r.json(); versoesPrompt.value = j.data || []; } catch {}
}
async function restaurarPromptVersao(id: number) {
  const r = await fetch(`/api/v1/prompts/rollback/${id}`, { method: 'POST' }); const j = await r.json();
  if (j.success && j.data?.system_prompt && agenteEmEdicao.value) { agenteEmEdicao.value.system_prompt = j.data.system_prompt; }
}


const todosDisparosAtivos = computed(() => {
  const saida: any[] = [];
  for (const ag of (listaAgentes.value || [])) {
    const lista = Array.isArray(ag.schedules) && ag.schedules.length > 0
      ? ag.schedules
      : (ag.schedule_enabled && ag.cron_expression ? [{ id: 'legacy', label: 'Disparo Principal', enabled: true, cron_expression: ag.cron_expression, schedule_prompt: ag.schedule_prompt, last_run: ag.last_scheduled_run }] : []);
    lista.forEach((s: any, i: number) => {
      if (s && s.enabled !== false && s.cron_expression) saida.push({ uid: `${ag.slug}_${s.id || i}`, agent: ag, sched: s });
    });
  }
  return saida;
});

function descreverCronAmigavel(cron?: string): string {
  if (!cron) return 'Sem horário';
  const p = cron.trim().split(/\s+/);
  if (p.length !== 5) return cron;
  const [m, h, dom, mon, dow] = p;
  if (m.startsWith('*/') && h === '*') return `A cada ${m.slice(2)} min`;
  if (m === '0' && h === '*') return 'A cada 1 hora';
  if (m === '0' && h.startsWith('*/')) return `A cada ${h.slice(2)} horas`;
  const hh = h.padStart(2, '0'), mm = m.padStart(2, '0');
  const dMap: Record<string, string> = { '0': 'Domingo', '1': 'Segunda', '2': 'Terça', '3': 'Quarta', '4': 'Quinta', '5': 'Sexta', '6': 'Sábado' };
  if (dom !== '*' && mon !== '*') return `Dia ${dom.padStart(2, '0')}/${mon.padStart(2, '0')} às ${hh}:${mm}`;
  if (dow === '1-5') return `Seg a Sex às ${hh}:${mm}`;
  if (dow !== '*' && dMap[dow]) return `Toda ${dMap[dow]} às ${hh}:${mm}`;
  if (dom === '*' && mon === '*' && dow === '*') return `Todo dia às ${hh}:${mm}`;
  return cron;
}

function extrairHoraDeCron(cron?: string): string {
  const p = (cron || '').trim().split(/\s+/);
  return (p.length === 5 && /^\d+$/.test(p[0]) && /^\d+$/.test(p[1])) ? `${p[1].padStart(2, '0')}:${p[0].padStart(2, '0')}` : '08:00';
}

function getListaDisparosModal(): any[] {
  const ag = agenteEmEdicao.value;
  if (!ag) return [];
  if (!Array.isArray(ag.schedules)) {
    ag.schedules = (ag.schedule_enabled && (ag.cron_expression || ag.schedule_prompt))
      ? [{ id: 'sched_1', label: 'Disparo Principal', enabled: true, modo: 'diario', hora: extrairHoraDeCron(ag.cron_expression), data: new Date().toISOString().slice(0, 10), diaSemana: '1', intervalo: '*/30 * * * *', cron_expression: ag.cron_expression || '0 8 * * *', schedule_prompt: ag.schedule_prompt || '' }]
      : [];
  }
  return ag.schedules;
}

function sincronizarCamposLegadosAgendamento() {
  const ag = agenteEmEdicao.value;
  if (!ag) return;
  const ativos = getListaDisparosModal().filter((s: any) => s.enabled !== false);
  ag.schedule_enabled = ativos.length > 0;
  ag.cron_expression = ativos[0]?.cron_expression || null;
  ag.schedule_prompt = ativos[0]?.schedule_prompt || '';
}

function recalcularItemCron(sched: any) {
  const [hhStr, mmStr] = (sched.hora || '08:00').split(':');
  const hh = Number(hhStr || 8), mm = Number(mmStr || 0);
  if (sched.modo === 'intervalo') sched.cron_expression = sched.intervalo || '*/30 * * * *';
  else if (sched.modo === 'diario') sched.cron_expression = `${mm} ${hh} * * *`;
  else if (sched.modo === 'dias_uteis') sched.cron_expression = `${mm} ${hh} * * 1-5`;
  else if (sched.modo === 'semanal') sched.cron_expression = `${mm} ${hh} * * ${sched.diaSemana || '1'}`;
  else if (sched.modo === 'data_unica') {
    const [, mes, dia] = (sched.data || new Date().toISOString().slice(0, 10)).split('-');
    sched.cron_expression = `${mm} ${hh} ${Number(dia)} ${Number(mes)} *`;
  }
  sincronizarCamposLegadosAgendamento();
}

function adicionarDisparoNoAgente() {
  const lista = getListaDisparosModal();
  lista.push({ id: `sched_${Date.now()}`, label: `Disparo #${lista.length + 1}`, enabled: true, modo: 'diario', hora: '08:00', data: new Date().toISOString().slice(0, 10), diaSemana: '1', intervalo: '*/30 * * * *', cron_expression: '0 8 * * *', schedule_prompt: '' });
  sincronizarCamposLegadosAgendamento();
}

function removerDisparoDoAgente(idx: number) {
  getListaDisparosModal().splice(idx, 1);
  sincronizarCamposLegadosAgendamento();
}

const executandoCronManual = ref(false);
const saidaCronManual = ref('');
const rodandoHacker = ref(false);
const relatorioHacker = ref('');

async function dispararCronAgora(slug: string, customPrompt?: string, scheduleId?: string) {
  if (!slug) return;
  executandoCronManual.value = true;
  saidaCronManual.value = '⏳ Executando rotina e ferramentas encadeadas...';
  const promptEnviar = customPrompt ?? (agenteEmEdicao.value?.slug === slug ? agenteEmEdicao.value?.schedule_prompt : undefined);
  try {
    const r = await fetch(`/api/v1/triggers/schedule/run-now/${encodeURIComponent(slug)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule_prompt: promptEnviar, schedule_id: scheduleId })
    });
    const j = await r.json();
    saidaCronManual.value = j.success ? `✅ Concluído (${j.data?.executionTimeMs || 0}ms) | Rota: ${j.data?.rota || slug}\n${typeof j.data?.output === 'string' ? j.data.output : JSON.stringify(j.data?.output, null, 2)}` : `❌ ${j.error}`;
  } catch (e: any) { saidaCronManual.value = `❌ ${e.message}`; } finally { executandoCronManual.value = false; }
}

async function executarOperacaoHacker(mode: string, slug?: string) {
  rodandoHacker.value = true;
  relatorioHacker.value = `🕵️‍♂️ Executando Agente Hacker [${mode}]...`;
  try {
    const payload: any = { mode, target_slug: slug };
    if (mode === 'api_probe') payload.target_url = agenteEmEdicao.value?.endpoint_url || 'https://economia.awesomeapi.com.br/last/USD-BRL';
    if (mode === 'sandbox_code_test') payload.code_to_test = agenteEmEdicao.value?.code_snippet || 'return { status: "ok" };';
    const r = await fetch('/api/v1/agents/hacker/audit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const j = await r.json();
    relatorioHacker.value = j.success ? JSON.stringify(j.data, null, 2) : `❌ ${j.error}`;
  } catch (e: any) { relatorioHacker.value = `❌ ${e.message}`; } finally { rodandoHacker.value = false; }
}

// WEBHOOK_SCRIPT_START
const copiedWebhookSlug = ref('');

function selecionarInputWebhook(ev: Event) {
  const el = ev?.target as HTMLInputElement | null;
  if (el && typeof el.select === 'function') el.select();
}

function getAgentWebhookUrl(slug?: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const clean = (slug || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean ? `${origin}/api/v1/webhook/agents/${clean}` : `${origin}/api/v1/webhook/agents/[preencha-o-slug]`;
}

async function copyAgentWebhook(slug?: string) {
  if (!slug) return;
  const url = getAgentWebhookUrl(slug);
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    copiedWebhookSlug.value = slug;
    setTimeout(() => { if (copiedWebhookSlug.value === slug) copiedWebhookSlug.value = ''; }, 2200);
  } catch {
    alert(url);
  }
}
// WEBHOOK_SCRIPT_END


watch(() => agenteEmEdicao.value?.id || agenteEmEdicao.value?.slug, () => {
  if (typeof saidaCronManual !== 'undefined') saidaCronManual.value = '';
  if (typeof relatorioHacker !== 'undefined') relatorioHacker.value = '';
  if (typeof sandboxResult !== 'undefined') sandboxResult.value = '';
  if (typeof scheduleTestResult !== 'undefined') scheduleTestResult.value = '';
  if (typeof testOutput !== 'undefined') testOutput.value = '';
});


const modelosOllamaDinamicos = ref<Array<{ label: string; value: string }>>([
  { label: '✍️ Inserir ID Manual do Ollama', value: 'CUSTOM_INPUT' },
  { label: '🦙 qwen2.5:3b (Instalado na VM)', value: 'qwen2.5:3b' }
]);

async function sincronizarModelosOllamaSubagente() {
  try {
    const r = await fetch('/api/v1/brain-config/models');
    const j = await r.json();
    const lista = j?.data?.catalog?.ollama || j?.catalog?.ollama || j?.data?.models?.ollama || j?.models?.ollama;
    if (Array.isArray(lista) && lista.length > 0) {
      modelosOllamaDinamicos.value = lista;
    }
  } catch {}
}
sincronizarModelosOllamaSubagente();



// === UI_COMPACTA_AGENTES_START ===
const buscaAgente = ref('');
const filtroTipoAgente = ref<'todos' | 'llm' | 'code' | 'api' | 'mcp' | 'cron' | 'inativos'>('todos');
const modoVisualizacao = ref<'lista' | 'cards'>(
  typeof localStorage !== 'undefined' && localStorage.getItem('jarvis_agents_view') === 'cards' ? 'cards' : 'lista'
);
const mostrarDisparosCron = ref(false);
const agenteExpandidoSlug = ref<string | null>(null);
const copiedLocalSlug = ref('');

function definirModoVisualizacao(modo: 'lista' | 'cards') {
  modoVisualizacao.value = modo;
  try { localStorage.setItem('jarvis_agents_view', modo); } catch {}
}
function toggleExpandirAgente(slug: string) {
  agenteExpandidoSlug.value = agenteExpandidoSlug.value === slug ? null : slug;
}
function getAgentLocalWebhookUrl(slug: string) {
  return `http://127.0.0.1:3333/api/v1/webhook/agents/${slug}`;
}
async function copiarUrlLocalAgente(slug: string) {
  const url = getAgentLocalWebhookUrl(slug);
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(url);
    else {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    copiedLocalSlug.value = slug;
    setTimeout(() => { if (copiedLocalSlug.value === slug) copiedLocalSlug.value = ''; }, 2000);
  } catch { alert(url); }
}
function normalizarBusca(txt: string) {
  return String(txt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function contarCronsAgente(ag: any): number {
  if (!ag?.slug) return 0;
  return (todosDisparosAtivos.value || []).filter((it: any) => it?.agent?.slug === ag.slug).length;
}
const contagemTiposAgentes = computed(() => {
  const all = listaAgentes.value || [];
  const c = { todos: all.length, llm: 0, code: 0, api: 0, mcp: 0, cron: 0, inativos: 0 };
  for (const ag of all) {
    const t = String(ag.agent_type || 'llm').toLowerCase();
    if (t === 'llm') c.llm++;
    else if (t === 'code') c.code++;
    else if (t === 'api') c.api++;
    else if (t === 'mcp') c.mcp++;
    if (contarCronsAgente(ag) > 0) c.cron++;
    if (ag.is_active === false) c.inativos++;
  }
  return c;
});
const agentesFiltrados = computed(() => {
  const q = normalizarBusca(buscaAgente.value.trim());
  return [...(listaAgentes.value || [])]
    .filter((ag: any) => {
      const t = String(ag.agent_type || 'llm').toLowerCase();
      if (filtroTipoAgente.value === 'inativos' && ag.is_active !== false) return false;
      if (filtroTipoAgente.value === 'cron' && contarCronsAgente(ag) === 0) return false;
      if (['llm', 'code', 'api', 'mcp'].includes(filtroTipoAgente.value) && t !== filtroTipoAgente.value) return false;
      if (!q) return true;
      return normalizarBusca([ag.name, ag.slug, ag.description, ag.provider, ag.model, Array.isArray(ag.tools) ? ag.tools.join(' ') : ''].join(' ')).includes(q);
    })
    .sort((a: any, b: any) => {
      const aOff = a.is_active === false ? 1 : 0;
      const bOff = b.is_active === false ? 1 : 0;
      return aOff !== bOff ? aOff - bOff : String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR');
    });
});
// === UI_COMPACTA_AGENTES_END ===


// === TOGGLE_STATUS_JS ===
const alternandoStatusSlug = ref('');
async function alternarStatusAgente(ag: any) {
  const idOuSlug = ag?.id || ag?.slug;
  if (!idOuSlug || alternandoStatusSlug.value) return;
  const novoStatus = ag.is_active === false;
  alternandoStatusSlug.value = String(ag.slug || idOuSlug);
  try {
    const tok = typeof localStorage !== 'undefined' ? (localStorage.getItem('jarvis_auth_jwt_token') || '') : '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    const res = await fetch('/api/v1/agents/' + encodeURIComponent(String(idOuSlug)), {
      method: 'PUT',
      headers,
      body: JSON.stringify({ is_active: novoStatus })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.error || ('HTTP ' + res.status));
    ag.is_active = novoStatus;
    const item = (listaAgentes.value || []).find((x: any) => (ag.id && x.id === ag.id) || (ag.slug && x.slug === ag.slug));
    if (item) item.is_active = novoStatus;
  } catch (err: any) {
    alert('Erro ao alterar status: ' + (err?.message || err));
  } finally {
    alternandoStatusSlug.value = '';
  }
}
// === /TOGGLE_STATUS_JS ===
</script>

<style scoped>
.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 24px;
  border-bottom: 1px solid #1e293b;
  padding-bottom: 16px;
}

.section-header h1 {
  margin: 0 0 6px 0;
  font-size: 1.35rem;
}

.section-header p {
  margin: 0;
  color: #94a3b8;
  font-size: 0.88rem;
}

.agents-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr));
  gap: 18px;
}

.agent-card {
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 12px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.agent-card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

.agent-type-tag {
  font-size: 0.68rem;
  padding: 2px 7px;
  border-radius: 4px;
  background: rgba(56, 189, 248, 0.15);
  color: #38bdf8;
  font-weight: 700;
}

.slug-code {
  font-size: 0.72rem;
  color: #64748b;
}

.status-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.status-dot.online {
  background: #22c55e;
  box-shadow: 0 0 8px #22c55e;
}

.status-dot.offline {
  background: #64748b;
}

.agent-desc {
  font-size: 0.82rem;
  color: #94a3b8;
  margin: 0;
}

.agent-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.76rem;
  background: #020617;
  padding: 8px 10px;
  border-radius: 6px;
  color: #cbd5e1;
  word-break: break-all;
}

.meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.key-badge {
  font-size: 0.68rem;
  padding: 2px 7px;
  border-radius: 4px;
  font-weight: 600;
}

.key-badge.dedicated {
  background: rgba(34, 197, 94, 0.18);
  color: #4ade80;
  border: 1px solid rgba(34, 197, 94, 0.4);
}

.key-badge.inherited {
  background: rgba(148, 163, 184, 0.15);
  color: #94a3b8;
  border: 1px solid rgba(148, 163, 184, 0.25);
}

.chain-badge {
  font-size: 0.72rem;
  color: #f59e0b;
  font-weight: 600;
}

.tools-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tool-chip {
  font-size: 0.7rem;
  background: #1e293b;
  color: #38bdf8;
  padding: 3px 8px;
  border-radius: 6px;
}

.agent-card-actions {
  display: flex;
  gap: 8px;
  margin-top: auto;
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.78);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 12px;
  z-index: 100;
}

.modal-card {
  background: #0f172a;
  border: 1px solid #334155;
  border-radius: 12px;
  width: 100%;
  max-width: 760px;
  max-height: 92dvh;
  display: flex;
  flex-direction: column;
}

.modal-header, .modal-footer {
  padding: 14px 18px;
  border-bottom: 1px solid #1e293b;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.modal-footer {
  border-top: 1px solid #1e293b;
  border-bottom: none;
  justify-content: flex-end;
  gap: 10px;
}

.modal-body {
  padding: 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.step-section {
  background: #020617;
  border: 1px solid #1e293b;
  border-radius: 10px;
  padding: 14px;
}

.step-badge {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 700;
  color: #38bdf8;
  background: rgba(56, 189, 248, 0.12);
  padding: 4px 10px;
  border-radius: 6px;
  margin-bottom: 12px;
}

.btn-convert-global {
  background: rgba(14, 165, 233, 0.15);
  border: 1px solid #0ea5e9;
  color: #38bdf8;
  padding: 5px 12px;
  border-radius: 6px;
  font-size: 0.72rem;
  font-weight: 700;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  transition: all 0.2s;
}

.btn-convert-global:hover {
  background: rgba(14, 165, 233, 0.28);
}

.key-input-container {
  display: flex;
  gap: 8px;
  align-items: center;
}

.llm-test-feedback {
  margin-top: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 0.82rem;
  font-weight: 500;
}

.llm-test-feedback.success {
  background: rgba(34, 197, 94, 0.15);
  border: 1px solid rgba(34, 197, 94, 0.4);
  color: #4ade80;
}

.llm-test-feedback.error {
  background: rgba(239, 68, 68, 0.15);
  border: 1px solid rgba(239, 68, 68, 0.4);
  color: #f87171;
}

.tools-header-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.inline-tool-creator-box {
  background: #0f172a;
  border: 1px dashed #38bdf8;
  border-radius: 8px;
  padding: 12px;
  margin-bottom: 12px;
}

.tools-checkbox-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
}

.tool-checkbox-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 8px;
}

.tool-checkbox-card.selected {
  border-color: #38bdf8;
  background: rgba(56, 189, 248, 0.1);
}

.tool-label-click {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 0.8rem;
  overflow: hidden;
}

.tool-actions-box {
  display: flex;
  align-items: center;
  gap: 6px;
}

.tool-badge-mini {
  font-size: 0.65rem;
  color: #94a3b8;
}

.btn-trash-inline {
  background: transparent;
  border: none;
  cursor: pointer;
  font-size: 0.85rem;
}

/* Pipeline 1:N Checkboxes */
.agents-next-checkbox-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
  max-height: 160px;
  overflow-y: auto;
  padding: 6px;
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 8px;
}

.next-agent-checkbox-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: #020617;
  border: 1px solid #334155;
  border-radius: 6px;
  cursor: pointer;
  font-size: 0.8rem;
  color: #e2e8f0;
  transition: all 0.2s;
}

.next-agent-checkbox-card.selected {
  border-color: #38bdf8;
  background: rgba(56, 189, 248, 0.12);
}

.agent-next-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.form-group {
  margin-bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}

.form-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.form-group label {
  font-size: 0.78rem;
  color: #cbd5e1;
  font-weight: 600;
}

.input-field {
  width: 100%;
  padding: 10px 12px;
  background: #020617;
  border: 1px solid #334155;
  border-radius: 8px;
  color: #f8fafc;
  font-size: 0.85rem;
}

.icon-input {
  text-align: center;
  font-size: 18px;
}

.actions-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 12px;
}

.btn-primary {
  background: #0284c7;
  color: white;
  border: none;
  padding: 9px 16px;
  border-radius: 8px;
  cursor: pointer;
  font-weight: bold;
}

.btn-test {
  background: rgba(16, 185, 129, 0.15);
  color: #34d399;
  border: 1px solid #10b981;
  padding: 9px 14px;
  border-radius: 8px;
  cursor: pointer;
  font-weight: bold;
}

.btn-secondary {
  background: #1e293b;
  color: #e2e8f0;
  border: 1px solid #334155;
  padding: 8px 14px;
  border-radius: 8px;
  cursor: pointer;
}

.btn-danger {
  background: rgba(239, 68, 68, 0.15);
  color: #f87171;
  border: 1px solid #ef4444;
  padding: 8px 14px;
  border-radius: 8px;
  cursor: pointer;
}

.close-modal-btn {
  background: none;
  border: none;
  color: #94a3b8;
  font-size: 1.2rem;
  cursor: pointer;
}


/* === UI_COMPACTA_AGENTES_CSS_START === */
.unified-snp { display: flex; flex-direction: column; gap: 12px; }
.cron-accordion { background: #0b1324; border: 1px solid #1e3a5f; border-radius: 10px; overflow: hidden; }
.cron-accordion-trigger { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 14px; background: transparent; border: none; color: #e2e8f0; cursor: pointer; text-align: left; }
.cron-trigger-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cron-title { color: #38bdf8; font-size: .84rem; font-weight: 700; }
.cron-count-badge { background: #0369a1; color: #e0f2fe; font-size: .7rem; font-weight: 700; padding: 1px 7px; border-radius: 999px; }
.cron-tz, .cron-chevron { font-size: .72rem; color: #94a3b8; }
.cron-accordion-body { border-top: 1px solid #1e293b; padding: 10px 12px; }
.cron-empty { font-size: .78rem; color: #64748b; }
.cron-compact-list { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow-y: auto; }
.cron-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 10px; background: #020617; border: 1px solid #1e293b; border-radius: 8px; flex-wrap: wrap; }
.cron-row-info { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: .75rem; flex: 1; }
.cron-time-pill { background: rgba(2,132,199,.25); color: #7dd3fc; padding: 2px 7px; border-radius: 999px; font-size: .69rem; font-weight: 600; }
.cron-label { color: #38bdf8; font-weight: 600; }
.cron-prompt-preview { color: #94a3b8; max-width: 300px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cron-row-actions, .agents-toolbar-actions, .row-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.agents-toolbar-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.agents-toolbar-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.agents-title-wrap { display: flex; align-items: center; gap: 10px; }
.agents-title-wrap h1 { margin: 0; font-size: 1.02rem; }
.agents-counter { font-size: .72rem; color: #94a3b8; background: #020617; border: 1px solid #1e293b; padding: 2px 8px; border-radius: 999px; }
.view-toggle { display: inline-flex; background: #020617; border: 1px solid #334155; border-radius: 8px; padding: 2px; }
.view-btn { background: transparent; color: #94a3b8; border: none; padding: 5px 10px; border-radius: 6px; font-size: .74rem; font-weight: 600; cursor: pointer; }
.view-btn.active { background: #1e293b; color: #38bdf8; }
.btn-new-agent { padding: 7px 13px !important; font-size: .78rem !important; }
.agents-search-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.search-box { position: relative; flex: 1; min-width: 210px; display: flex; align-items: center; }
.search-icon { position: absolute; left: 10px; font-size: .8rem; pointer-events: none; }
.search-input { width: 100%; padding: 8px 28px 8px 32px; background: #020617; border: 1px solid #334155; border-radius: 8px; color: #f8fafc; font-size: .82rem; }
.clear-search { position: absolute; right: 8px; background: none; border: none; color: #94a3b8; cursor: pointer; }
.filter-pills { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-pill { background: #020617; color: #cbd5e1; border: 1px solid #334155; padding: 5px 10px; border-radius: 999px; font-size: .72rem; font-weight: 600; cursor: pointer; }
.filter-pill.active { background: rgba(56,189,248,.16); border-color: #38bdf8; color: #38bdf8; }
.empty-agents-state { text-align: center; padding: 22px; color: #64748b; background: #0f172a; border: 1px dashed #334155; border-radius: 10px; }
.agents-compact-list { display: flex; flex-direction: column; gap: 6px; }
.agent-row-item { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; }
.agent-row-item.inactive { opacity: .6; }
.agent-row-main { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; cursor: pointer; flex-wrap: wrap; }
.row-identity { display: flex; align-items: center; gap: 9px; min-width: 240px; flex: 1.4; }
.row-icon { font-size: 1.15rem; flex-shrink: 0; }
.row-names { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.row-name-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: .88rem; color: #f8fafc; }
.row-sub-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.row-slug { font-size: .7rem; color: #64748b; }
.row-webhook-pill { background: rgba(2,132,199,.14); border: 1px solid rgba(56,189,248,.35); color: #7dd3fc; font-family: monospace; font-size: .68rem; padding: 2px 7px; border-radius: 6px; cursor: pointer; }
.row-webhook-pill.copied { border-color: #10b981; color: #34d399; background: rgba(16,185,129,.15); }
.mini-type-tag { font-size: .64rem; font-weight: 700; padding: 1px 6px; border-radius: 4px; background: rgba(56,189,248,.14); color: #38bdf8; }
.mini-cron-tag { font-size: .65rem; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: rgba(245,158,11,.16); color: #fbbf24; }
.row-summary { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex: 1; }
.summary-chip { font-size: .7rem; padding: 2px 7px; border-radius: 6px; background: #020617; border: 1px solid #1e293b; color: #cbd5e1; max-width: 230px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.summary-chip.tools-count { color: #7dd3fc; }
.summary-chip.key-own { color: #4ade80; border-color: rgba(34,197,94,.35); }
.btn-xs-primary { background: #0284c7; color: #fff; border: none; padding: 5px 9px; border-radius: 6px; font-size: .72rem; font-weight: 600; cursor: pointer; }
.btn-xs-secondary { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; padding: 5px 9px; border-radius: 6px; font-size: .72rem; font-weight: 600; cursor: pointer; }
.btn-xs-danger { background: rgba(239,68,68,.12); color: #f87171; border: 1px solid rgba(239,68,68,.45); padding: 5px 8px; border-radius: 6px; font-size: .72rem; cursor: pointer; }
.btn-icon-expand { background: #020617; color: #94a3b8; border: 1px solid #334155; padding: 5px 8px; border-radius: 6px; font-size: .72rem; cursor: pointer; }
.agent-row-details { border-top: 1px solid #1e293b; padding: 10px 14px 12px; background: rgba(2,6,23,.7); display: flex; flex-direction: column; gap: 8px; font-size: .78rem; }
.detail-desc { margin: 0; color: #cbd5e1; line-height: 1.4; white-space: pre-line; max-height: 150px; overflow-y: auto; }
.detail-webhook-grid { display: flex; flex-direction: column; gap: 6px; }
.detail-webhook { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; background: #020617; padding: 6px 9px; border-radius: 6px; border: 1px solid #1e3a5f; }
.wh-tag { font-size: .71rem; font-weight: 700; color: #38bdf8; min-width: 115px; }
.detail-webhook code { color: #e0f2fe; font-size: .72rem; word-break: break-all; flex: 1; }
.detail-meta-line { color: #94a3b8; font-size: .74rem; }
.compact-tools { display: flex; gap: 5px; flex-wrap: wrap; }
.compact-tools .tool-chip { font-size: .68rem; padding: 2px 7px; }
.agents-compact-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(275px, 1fr)); gap: 10px; }
.agent-compact-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.agent-compact-card.inactive { opacity: .6; }
.compact-card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.compact-card-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.compact-card-title h3 { margin: 0; font-size: .88rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.compact-head-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.compact-card-desc { margin: 0; font-size: .75rem; color: #94a3b8; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.1em; }
.card-webhook-bar { display: flex; gap: 5px; align-items: center; }
.card-webhook-input { flex: 1; min-width: 0; padding: 5px 7px; background: #020617; border: 1px solid #1e3a5f; border-radius: 6px; color: #7dd3fc; font-family: monospace; font-size: .69rem; }
.compact-card-meta { display: flex; gap: 6px; flex-wrap: wrap; }
.compact-card-footer { margin-top: auto; padding-top: 8px; border-top: 1px solid #1e293b; display: flex; gap: 6px; }
.more-tools { background: #1e293b !important; color: #94a3b8 !important; }
@media (max-width: 768px) { .agent-row-main { flex-direction: column; align-items: flex-start; } .row-actions { width: 100%; justify-content: flex-end; } .agents-compact-grid { grid-template-columns: 1fr; } }
/* === UI_COMPACTA_AGENTES_CSS_END === */


/* === TOGGLE_STATUS_CSS === */
.status-dot-btn { width: 13px; height: 13px; border-radius: 50%; border: 2px solid rgba(255,255,255,.22); padding: 0; cursor: pointer; flex-shrink: 0; transition: transform .15s; }
.status-dot-btn:hover { transform: scale(1.28); }
.status-dot-btn.online { background: #22c55e; box-shadow: 0 0 8px rgba(34,197,94,.75); }
.status-dot-btn.offline { background: #64748b; }
.btn-status-toggle { padding: 5px 9px; border-radius: 999px; font-size: .71rem; font-weight: 700; cursor: pointer; white-space: nowrap; }
.btn-status-toggle.on { background: rgba(34,197,94,.16); color: #4ade80; border: 1px solid rgba(34,197,94,.5); }
.btn-status-toggle.off { background: rgba(245,158,11,.14); color: #fbbf24; border: 1px solid rgba(245,158,11,.45); }
.btn-status-toggle.lg { padding: 7px 12px; font-size: .76rem; }
.modal-status-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; background: #020617; border: 1px solid #1e293b; border-radius: 8px; padding: 9px 12px; margin-bottom: 12px; }
/* === /TOGGLE_STATUS_CSS === */
</style>
