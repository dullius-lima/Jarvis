<template>
  <div style="display:flex;flex-direction:column;gap:14px;color:#e2e8f0;">
    <!-- Cabeçalho e Ações Principais -->
    <div style="background:#0f172a;border:1px solid #1e293b;border-radius:14px;padding:14px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <h3 style="margin:0;font-size:16px;color:#38bdf8;">🌐 Dispositivos no Mesmo IP &amp; Rede Local (Nós n8n)</h3>
          <p style="margin:4px 0 0;font-size:12px;color:#94a3b8;">
            Seu IP atual: <strong style="color:#22d3ee;">{{ scanInfo.callerIp || '...' }}</strong> •
            Conectados como Nó: <strong style="color:#10b981;">{{ scanInfo.totalConnected }}/{{ scanInfo.totalFound }}</strong>
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button
            @click="abrirEditorLimites('cam1')"
            style="padding:10px 14px;border-radius:10px;border:1px solid #22d3ee;background:#0e7490;color:#fff;font-weight:800;font-size:13px;cursor:pointer;"
          >
            🛡️ Limites das Câmeras
          </button>
          <button
            @click="escanearRede"
            :disabled="loading"
            style="padding:10px 14px;border-radius:10px;border:none;background:#0284c7;color:#fff;font-weight:700;font-size:13px;cursor:pointer;"
          >
            {{ loading ? '⏳ Escaneando...' : '🔍 Escanear Rede' }}
          </button>
        </div>
      </div>

      <!-- Filtro de Sub-rede e Migração Rápida de Roteador -->
      <div style="margin-top:12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <input
          v-model="subnetInput"
          placeholder="Sub-rede (ex: 192.168.3.0/24)"
          style="flex:1;min-width:170px;padding:8px 10px;border-radius:8px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:12.5px;"
        />
        <select
          v-model="filtroOrigem"
          style="padding:8px 10px;border-radius:8px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:12.5px;"
        >
          <option value="all">Todos os Dispositivos ({{ devices.length }})</option>
          <option value="lan_scan">Rede Local / NVR / Roteador</option>
          <option value="same_ip_mesh">Mesmo IP / Aparelhos Pessoais</option>
          <option value="home_assistant">Casa Inteligente (HA)</option>
        </select>
        <button
          @click="showMigrateBox = !showMigrateBox"
          style="padding:8px 11px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#fbbf24;font-size:12px;font-weight:600;cursor:pointer;"
        >
          🔄 Trocar Faixa IP
        </button>
      </div>

      <!-- Migração em Lote pelo App -->
      <div v-if="showMigrateBox" style="margin-top:10px;padding:10px;border-radius:10px;background:#020617;border:1px dashed #fbbf24;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <span style="font-size:12px;color:#fde68a;">Migrar nós de:</span>
        <input v-model="oldPrefix" placeholder="192.168.3" style="width:105px;padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fff;font-size:12px;" />
        <span style="font-size:12px;color:#fde68a;">para:</span>
        <input v-model="newPrefix" placeholder="192.168.31" style="width:105px;padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fff;font-size:12px;" />
        <button @click="migrarSubrede" style="padding:6px 12px;border-radius:6px;border:none;background:#f59e0b;color:#020617;font-weight:800;font-size:12px;cursor:pointer;">
          Aplicar no App
        </button>
      </div>

      <div v-if="feedbackMsg" style="margin-top:10px;padding:8px 12px;border-radius:8px;background:#064e3b;color:#a7f3d0;font-size:12px;">
        {{ feedbackMsg }}
      </div>
    </div>

    <!-- PAINEL INTERATIVO: 2 LIMITES DE MOVIMENTO & PERÍMETRO POR CÂMERA -->
    <div v-if="showLimitsPanel && currentCamLimit && currentZone" style="background:#0f172a;border:1px solid #22d3ee;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <h4 style="margin:0;font-size:15px;color:#22d3ee;">🛡️ Limites de Movimento (Até 2 Áreas) &amp; Anti-Cachorro</h4>
          <p style="margin:2px 0 0;font-size:11.5px;color:#94a3b8;">
            Editando <strong :style="{ color: activeZoneIdx === 0 ? '#22d3ee' : '#e879f9' }">Limite {{ activeZoneIdx + 1 }}</strong> — toque na foto para mover o <strong style="color:#fbbf24;">Ponto {{ selectedPointIdx + 1 }}</strong>.
          </p>
        </div>
        <button @click="showLimitsPanel = false" style="padding:6px 10px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-size:12px;cursor:pointer;">
          ✕ Fechar
        </button>
      </div>

      <!-- Seletor das 3 Câmeras -->
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button
          v-for="k in Object.keys(cameraLimits)"
          :key="k"
          @click="selecionarCameraLimite(k)"
          :style="{
            flex: '1',
            minWidth: '105px',
            padding: '8px 10px',
            borderRadius: '9px',
            border: activeCamKey === k ? '1px solid #22d3ee' : '1px solid #334155',
            background: activeCamKey === k ? '#0e7490' : '#020617',
            color: '#fff',
            fontWeight: '700',
            fontSize: '12px',
            cursor: 'pointer'
          }"
        >
          {{ k === 'cam1' ? '📷 Câm 1 (Rua)' : k === 'cam2' ? '📷 Câm 2 (Portão)' : k === 'cam3' ? '📷 Câm 3 (Varanda)' : '📷 ' + (cameraLimits[k]?.label || k.toUpperCase()) }}
          <span style="margin-left:4px;">{{ cameraLimits[k]?.enabled ? '🟢' : '⏸️' }}</span>
        </button>
      </div>

      <!-- Chave Geral da Câmera -->
      <div style="display:flex;justify-content:space-between;align-items:center;background:#020617;padding:9px 12px;border-radius:10px;border:1px solid #1e293b;">
        <div>
          <strong style="font-size:13px;color:#f8fafc;">{{ currentCamLimit.label }}</strong>
          <div style="font-size:11px;color:#94a3b8;">
            {{ !currentCamLimit.enabled ? 'Monitoramento da câmera PAUSADO' : saudeDaCameraAtual(currentCamLimit)?.stream_ok ? '🟢 Stream Online (' + Math.round((saudeDaCameraAtual(currentCamLimit)?.frame_bytes || 0)/1024) + ' KB) • 👁️ Sincronizado à Visão do JARVIS' : '🔴 Habilitada, mas SEM SINAL (' + (saudeDaCameraAtual(currentCamLimit)?.error || 'Timeout/Offline no HA') + ')' }}
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
          <input type="checkbox" v-model="currentCamLimit.enabled" style="width:19px;height:19px;accent-color:#10b981;" />
          <span style="font-size:12px;font-weight:700;" :style="{ color: currentCamLimit.enabled ? '#34d399' : '#f87171' }">
            {{ currentCamLimit.enabled ? 'ATIVO' : 'PAUSADO' }}
          </span>
        </label>
      </div>

      <!-- Seletor Limite 1 vs Limite 2 + Ativação Individual de Cada Área -->
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <div
          v-for="(z, zIdx) in currentCamLimit.zones"
          :key="zIdx"
          @click="activeZoneIdx = zIdx; selectedPointIdx = 0"
          :style="{
            padding: '9px 10px',
            borderRadius: '10px',
            border: activeZoneIdx === zIdx ? (zIdx === 0 ? '2px solid #22d3ee' : '2px solid #e879f9') : '1px solid #334155',
            background: activeZoneIdx === zIdx ? '#0b132b' : '#020617',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px'
          }"
        >
          <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
            <span style="font-weight:800;font-size:12px;" :style="{ color: zIdx === 0 ? '#22d3ee' : '#e879f9' }">
              {{ zIdx === 0 ? '🟦 Limite 1' : '🟪 Limite 2' }}
            </span>
            <label @click.stop style="display:flex;align-items:center;gap:5px;cursor:pointer;">
              <input type="checkbox" v-model="z.enabled" style="width:16px;height:16px;" :style="{ accentColor: zIdx === 0 ? '#22d3ee' : '#e879f9' }" />
              <span style="font-size:11px;font-weight:700;" :style="{ color: z.enabled ? '#34d399' : '#94a3b8' }">
                {{ z.enabled ? 'Ativo' : 'Off' }}
              </span>
            </label>
          </div>
          <div style="font-size:11px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
            {{ z.name }}
          </div>
        </div>
      </div>

      <!-- Visualizador ao Vivo + Polígonos Duplos SVG Interativos -->
      <div style="position:relative;width:100%;max-width:640px;margin:0 auto;border-radius:12px;overflow:hidden;border:1px solid #334155;background:#020617;">
        <img
          v-if="previewDataUrl"
          :src="previewDataUrl"
          alt="Preview Câmera"
          style="display:block;width:100%;height:auto;user-select:none;"
        />
        <div v-else style="padding:48px 16px;text-align:center;color:#94a3b8;font-size:12.5px;">
          {{ loadingPreview ? '⏳ Carregando imagem ao vivo da câmera...' : 'Toque em "Atualizar Foto" para visualizar o enquadramento.' }}
        </div>

        <svg
          v-if="previewDataUrl"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          @click="onSvgTap"
          style="position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;touch-action:manipulation;"
        >
          <!-- Desenha os 2 polígonos simultaneamente -->
          <polygon
            v-for="(z, zIdx) in currentCamLimit.zones"
            :key="'poly-' + zIdx"
            :points="formatZonePoints(z.points)"
            :fill="!z.enabled ? 'rgba(148, 163, 184, 0.10)' : zIdx === 0 ? 'rgba(34, 211, 238, 0.24)' : 'rgba(232, 121, 249, 0.24)'"
            :stroke="!z.enabled ? '#64748b' : zIdx === 0 ? '#22d3ee' : '#e879f9'"
            :stroke-width="activeZoneIdx === zIdx ? 7 : 4"
            :stroke-dasharray="z.enabled ? 'none' : '14,10'"
          />

          <!-- Alças numeradas 1..4 do limite atualmente selecionado -->
          <g v-for="(pt, idx) in currentZone.points" :key="'pt-' + idx">
            <circle
              :cx="pt[0] * 1000"
              :cy="pt[1] * 1000"
              :r="selectedPointIdx === idx ? 26 : 18"
              :fill="selectedPointIdx === idx ? '#fbbf24' : (activeZoneIdx === 0 ? '#0284c7' : '#a21caf')"
              stroke="#ffffff"
              stroke-width="4"
            />
            <text
              :x="pt[0] * 1000"
              :y="pt[1] * 1000 + 8"
              text-anchor="middle"
              fill="#ffffff"
              font-size="22"
              font-weight="bold"
            >
              {{ idx + 1 }}
            </text>
          </g>
        </svg>
      </div>

      <!-- Botões de Canto + Presets + Atualização -->
      <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
        <button
          v-for="idx in [0, 1, 2, 3]"
          :key="idx"
          @click="selectedPointIdx = idx"
          :style="{
            padding: '7px 11px',
            borderRadius: '8px',
            border: selectedPointIdx === idx ? '1px solid #fbbf24' : '1px solid #334155',
            background: selectedPointIdx === idx ? '#78350f' : '#020617',
            color: selectedPointIdx === idx ? '#fde68a' : '#cbd5e1',
            fontWeight: '700',
            fontSize: '12px',
            cursor: 'pointer'
          }"
        >
          📍 Ponto {{ idx + 1 }} ({{ Math.round(currentZone.points[idx][0] * 100) }}%, {{ Math.round(currentZone.points[idx][1] * 100) }}%)
        </button>

        <button @click="carregarPreviewCamera(activeCamKey)" style="padding:7px 11px;border-radius:8px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font-size:12px;font-weight:700;cursor:pointer;">
          🔄 Atualizar Foto
        </button>
        <button @click="aplicarPresetLimite('calibrated')" style="padding:7px 11px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:12px;cursor:pointer;">
          🎯 Calibrado 2 Áreas
        </button>
        <button @click="aplicarPresetLimite('full')" style="padding:7px 11px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:12px;cursor:pointer;">
          ⬜ Área Total
        </button>
      </div>

      <!-- Ajuste Fino por Sliders (X, Y e Confiança da IA) -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;background:#020617;padding:10px;border-radius:10px;">
        <div>
          <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Horizontal Ponto {{ selectedPointIdx + 1 }} (X): {{ Math.round(currentZone.points[selectedPointIdx][0] * 100) }}%</div>
          <input type="range" min="0" max="1" step="0.01" v-model.number="currentZone.points[selectedPointIdx][0]" style="width:100%;accent-color:#fbbf24;" />
        </div>
        <div>
          <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Vertical Ponto {{ selectedPointIdx + 1 }} (Y): {{ Math.round(currentZone.points[selectedPointIdx][1] * 100) }}%</div>
          <input type="range" min="0" max="1" step="0.01" v-model.number="currentZone.points[selectedPointIdx][1]" style="width:100%;accent-color:#fbbf24;" />
        </div>
        <div>
          <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Sensibilidade Humana: {{ Math.round(currentCamLimit.conf * 100) }}%</div>
          <input type="range" min="0.30" max="0.85" step="0.05" v-model.number="currentCamLimit.conf" style="width:100%;accent-color:#22d3ee;" />
        </div>
      </div>

      <!-- Salvar e Testar Detecção -->
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button @click="salvarLimitesCameras" style="flex:2;min-width:170px;padding:10px 14px;border-radius:10px;border:none;background:#10b981;color:#022c22;font-weight:800;font-size:13px;cursor:pointer;">
          💾 Salvar Limites no App
        </button>
        <button @click="testarLimiteAgora" style="flex:1;min-width:140px;padding:10px 14px;border-radius:10px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font-weight:700;font-size:13px;cursor:pointer;">
          🧪 Testar Detecção
        </button>
      </div>

      <div v-if="limitTestResult" style="padding:8px 12px;border-radius:8px;background:#1e293b;color:#f8fafc;font-size:12px;">
        {{ limitTestResult }}
      </div>
    </div>

    <!-- Lista de Dispositivos Descobertos -->
    <!-- REDE_COMPACT_BAR_START -->
  <div class="rede-compact-toolbar">
    <div class="rede-search-wrap">
      <span class="rede-search-ico">🔍</span>
      <input v-model="buscaRede" type="text" class="rede-search-input" placeholder="Buscar dispositivo por nome, IP, tipo, câmera ou Alexa..." />
      <button v-if="buscaRede" type="button" class="rede-clear-btn" @click="buscaRede = ''">✕</button>
    </div>
    <div class="rede-pills">
      <button type="button" :class="['rede-pill', { active: filtroRapidoRede === 'todos' }]" @click="filtroRapidoRede = 'todos'">Todos ({{ contagensRede.todos }})</button>
      <button type="button" :class="['rede-pill', { active: filtroRapidoRede === 'conectados' }]" @click="filtroRapidoRede = 'conectados'">🟢 Conectados ({{ contagensRede.conectados }})</button>
      <button type="button" :class="['rede-pill', { active: filtroRapidoRede === 'disponiveis' }]" @click="filtroRapidoRede = 'disponiveis'">⚪ Disponíveis ({{ contagensRede.disponiveis }})</button>
      <button v-if="contagensRede.cameras > 0" type="button" :class="['rede-pill', { active: filtroRapidoRede === 'cameras' }]" @click="filtroRapidoRede = 'cameras'">📷 Câmeras ({{ contagensRede.cameras }})</button>
      <button v-if="contagensRede.voz > 0" type="button" :class="['rede-pill', { active: filtroRapidoRede === 'voz' }]" @click="filtroRapidoRede = 'voz'">🔊 Voz / Alexa ({{ contagensRede.voz }})</button>
    </div>
    <div class="rede-view-toggle">
      <button type="button" :class="['rede-vbtn', { active: modoRede === 'lista' }]" @click="definirModoRede('lista')">☰ Lista</button>
      <button type="button" :class="['rede-vbtn', { active: modoRede === 'cards' }]" @click="definirModoRede('cards')">⊞ Cards</button>
    </div>
  </div>
<!-- REDE_COMPACT_BAR_END -->
<div :class="modoRede === 'lista' ? 'rede-compact-list' : 'rede-compact-grid'">
      <div
        v-for="dev in dispositivosVisiveisRede"
        :key="dev.providerKey"
        :style="{
          background: '#0f172a',
          border: dev.connectedAsNode ? '1px solid #10b981' : '1px solid #1e293b',
          borderRadius: '12px',
          padding: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px'
        }"
      >
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:22px;">{{ dev.icon }}</span>
            <div>
              <div style="font-weight:700;font-size:13.5px;color:#f8fafc;">{{ dev.suggestedName }}</div>
              <div style="font-size:11px;color:#94a3b8;">{{ dev.detectedType }} <span v-if="dev.visionSynced || String(dev.id || '').startsWith('camera.')" style="display:inline-flex;align-items:center;gap:4px;margin-left:6px;padding:2px 8px;border-radius:999px;background:rgba(16,185,129,0.16);border:1px solid #10b981;color:#34d399;font-size:10.5px;font-weight:700;">👁️ Sincronizado à Visão do JARVIS</span></div>
            </div>
          </div>
          <span
            :style="{
              fontSize: '10.5px',
              fontWeight: '700',
              padding: '3px 8px',
              borderRadius: '999px',
              background: dev.connectedAsNode ? '#064e3b' : '#1e293b',
              color: dev.connectedAsNode ? '#34d399' : '#94a3b8'
            }"
          >
            {{ dev.connectedAsNode ? '🟢 Nó Conectado' : '⚪ Disponível' }}
          </span>
        </div>

        <div style="font-size:11.5px;color:#cbd5e1;background:#020617;padding:7px 9px;border-radius:8px;font-family:monospace;word-break:break-all;">
          IP: {{ dev.ip }}<br />
          URL: {{ dev.defaultEndpoint }}
          <span v-if="dev.openPorts.length"> • Portas: {{ dev.openPorts.join(', ') }}</span>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button
            v-if="!dev.connectedAsNode"
            @click="conectarComoNo(dev)"
            style="flex:1;padding:7px 10px;border-radius:8px;border:none;background:#10b981;color:#022c22;font-weight:800;font-size:12px;cursor:pointer;"
          >
            🔌 Conectar como Nó
          </button>
          <button
            v-if="detectarCamKeyDoCard(dev)"
            @click="abrirEditorLimites(detectarCamKeyDoCard(dev)!)"
            style="flex:1;padding:7px 10px;border-radius:8px;border:1px solid #22d3ee;background:#0e7490;color:#fff;font-weight:700;font-size:12px;cursor:pointer;"
          >
            🛡️ Limites
          </button>
          <button
            @click="abrirEdicao(dev)"
            style="flex:1;padding:7px 10px;border-radius:8px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font-weight:700;font-size:12px;cursor:pointer;"
          >
            ✏️ Editar
          </button>
          <button
            v-if="dev.connectedAsNode"
            @click="desconectarNo(dev)"
            style="padding:7px 10px;border-radius:8px;border:1px solid #7f1d1d;background:#450a0a;color:#fecaca;font-size:12px;cursor:pointer;"
          >
            🗑️
          </button>
        </div>

        <!-- Editor Inline -->
        <div v-if="editingKey === dev.providerKey" style="margin-top:4px;padding:10px;border-radius:10px;background:#020617;border:1px solid #38bdf8;display:flex;flex-direction:column;gap:7px;">
          <label style="font-size:11px;color:#94a3b8;">Nome do Nó:</label>
          <input v-model="editForm.name" style="padding:7px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:12px;" />

          <label style="font-size:11px;color:#94a3b8;">Endereço IP:</label>
          <input v-model="editForm.ip" style="padding:7px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:12px;" />

          <label style="font-size:11px;color:#94a3b8;">Endpoint / URL do Nó:</label>
          <input v-model="editForm.endpointUrl" style="padding:7px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:12px;" />

          <label style="font-size:11px;color:#94a3b8;">Senha / Token / API Key (Opcional):</label>
          <input v-model="editForm.apiKey" type="text" placeholder="Ex: math1997 ou Bearer token" style="padding:7px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:12px;" />

          <div style="display:flex;gap:6px;margin-top:4px;">
            <button @click="salvarEdicao" style="flex:1;padding:7px;border-radius:6px;border:none;background:#38bdf8;color:#020617;font-weight:800;font-size:12px;cursor:pointer;">
              💾 Salvar
            </button>
            <button @click="editingKey = ''" style="padding:7px 10px;border-radius:6px;border:1px solid #475569;background:transparent;color:#cbd5e1;font-size:12px;cursor:pointer;">
              Cancelar
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';

const loading = ref(false);
const subnetInput = ref('192.168.3.0/24');
const filtroOrigem = ref('all');
const feedbackMsg = ref('');
const devices = ref<any[]>([]);
const scanInfo = ref({ callerIp: '', totalFound: 0, totalConnected: 0 });

const showMigrateBox = ref(false);
const oldPrefix = ref('192.168.3');
const newPrefix = ref('192.168.31');

const editingKey = ref('');
const editForm = ref({ providerKey: '', name: '', category: '', icon: '🔌', ip: '', endpointUrl: '', apiKey: '' });

// Estado do Editor Visual de 2 Limites das Câmeras
const showLimitsPanel = ref(false);
const activeCamKey = ref('cam1');
const activeZoneIdx = ref(0);
const selectedPointIdx = ref(0);
const previewDataUrl = ref('');
const loadingPreview = ref(false);
const limitTestResult = ref('');
const cameraHealthMap = ref<Record<string, any>>({});

const CALIBRATED_ZONES: Record<string, any[]> = {
  cam1: [
    { name: 'Limite 1 (Calçada Inferior)', enabled: true, points: [[0.22, 0.52], [0.48, 0.52], [0.72, 0.98], [0.22, 0.98]] },
    { name: 'Limite 2 (Calçada Superior)', enabled: true, points: [[0.02, 0.28], [0.35, 0.28], [0.55, 0.49], [0.02, 0.49]] }
  ],
  cam2: [
    { name: 'Limite 1 (Portão / Pátio)', enabled: true, points: [[0.02, 0.26], [0.98, 0.26], [0.98, 0.98], [0.02, 0.98]] },
    { name: 'Limite 2 (Área Superior)', enabled: false, points: [[0.02, 0.02], [0.98, 0.02], [0.98, 0.25], [0.02, 0.25]] }
  ],
  cam3: [
    { name: 'Limite 1 (Garagem)', enabled: true, points: [[0.04, 0.50], [0.96, 0.50], [0.96, 0.98], [0.04, 0.98]] },
    { name: 'Limite 2 (Corredor Lateral)', enabled: true, points: [[0.42, 0.06], [0.78, 0.06], [0.78, 0.49], [0.42, 0.49]] }
  ]
};

const cameraLimits = ref<Record<string, any>>({
  cam1: { key: 'cam1', label: 'Câmera 1 (Rua / Calçada)', enabled: true, conf: 0.50, zones: JSON.parse(JSON.stringify(CALIBRATED_ZONES.cam1)) },
  cam2: { key: 'cam2', label: 'Câmera 2 (Portão)', enabled: true, conf: 0.50, zones: JSON.parse(JSON.stringify(CALIBRATED_ZONES.cam2)) },
  cam3: { key: 'cam3', label: 'Câmera 3 (Varanda Lateral)', enabled: true, conf: 0.50, zones: JSON.parse(JSON.stringify(CALIBRATED_ZONES.cam3)) }
});

const currentCamLimit = computed(() => cameraLimits.value[activeCamKey.value]);
const currentZone = computed(() => currentCamLimit.value?.zones?.[activeZoneIdx.value]);

function formatZonePoints(pts: number[][]) {
  return (pts || []).map((p: number[]) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`).join(' ');
}

const filteredDevices = computed(() => {
  if (filtroOrigem.value === 'all') return devices.value;
  return devices.value.filter((d) => d.source === filtroOrigem.value);
});

function authHeaders() {
  const token = localStorage.getItem('jarvis_token') || localStorage.getItem('jarvis_paired_device_token') || '';
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

function detectarCamKeyDoCard(dev: any): string | null {
  if (dev.camKey === 'cam1' || dev.camKey === 'cam2' || dev.camKey === 'cam3') return dev.camKey;
  if (String(dev.id || '').startsWith('camera.')) {
    const str = String(dev.id).toLowerCase();
    if (str.includes('camera_1')) return 'cam1';
    if (str.includes('camera_2')) return 'cam2';
    if (str.includes('camera_3')) return 'cam3';
  }
  return null;
}

async function carregarSaudeCameras() {
  try {
    const r = await fetch('/api/v1/network-nodes/camera-health', { headers: authHeaders() });
    const j = await r.json();
    if (j.success && Array.isArray(j.data?.cameras_tested)) {
      const map: Record<string, any> = {};
      for (const c of j.data.cameras_tested) {
        map[c.entity_id] = c;
      }
      cameraHealthMap.value = map;
    }
  } catch {}
}

function saudeDaCameraAtual(camObj: any) {
  if (!camObj) return null;
  const ids = [camObj.entity_id, ...(camObj.fallback_ids || [])].filter(Boolean);
  for (const id of ids) {
    if (cameraHealthMap.value[id]?.stream_ok) return cameraHealthMap.value[id];
  }
  return cameraHealthMap.value[camObj.entity_id] || null;
}

async function carregarLimitesCameras() {
  try {
    const r = await fetch('/api/v1/network-nodes/camera-limits', { headers: authHeaders() });
    const j = await r.json();
    if (j.success && j.data) {
      cameraLimits.value = j.data;
    }
  } catch {}
}

async function carregarPreviewCamera(camKey: string) {
  loadingPreview.value = true;
  previewDataUrl.value = '';
  try {
    const r = await fetch(`/api/v1/network-nodes/camera-preview/${camKey}`, { headers: authHeaders() });
    const j = await r.json();
    if (j.success && j.imageDataUrl) {
      previewDataUrl.value = j.imageDataUrl;
    }
  } catch {} finally {
    loadingPreview.value = false;
  }
}

async function abrirEditorLimites(camKey: string) {
  showLimitsPanel.value = true;
  await carregarLimitesCameras();
  await selecionarCameraLimite(camKey);
}

async function selecionarCameraLimite(camKey: string) {
  activeCamKey.value = camKey;
  activeZoneIdx.value = 0;
  selectedPointIdx.value = 0;
  limitTestResult.value = '';
  await carregarPreviewCamera(camKey);
}

function onSvgTap(ev: MouseEvent) {
  const svg = ev.currentTarget as SVGSVGElement;
  if (!svg || !currentZone.value) return;
  const rect = svg.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, Number(((ev.clientX - rect.left) / rect.width).toFixed(2))));
  const y = Math.min(1, Math.max(0, Number(((ev.clientY - rect.top) / rect.height).toFixed(2))));
  currentZone.value.points[selectedPointIdx.value] = [x, y];
  selectedPointIdx.value = (selectedPointIdx.value + 1) % 4;
}

function aplicarPresetLimite(mode: 'calibrated' | 'full') {
  if (!currentCamLimit.value || !currentZone.value) return;
  if (mode === 'calibrated') {
    currentCamLimit.value.zones = JSON.parse(JSON.stringify(CALIBRATED_ZONES[activeCamKey.value]));
  } else {
    currentZone.value.enabled = true;
    currentZone.value.points = [[0.02, 0.02], [0.98, 0.02], [0.98, 0.98], [0.02, 0.98]];
  }
}

async function salvarLimitesCameras() {
  const r = await fetch('/api/v1/network-nodes/camera-limits', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(cameraLimits.value)
  });
  const j = await r.json();
  if (j.success) {
    feedbackMsg.value = `✅ ${j.message}`;
    limitTestResult.value = '✅ Limite 1 e Limite 2 salvos e ativos no filtro anti-cachorro!';
  }
}

async function testarLimiteAgora() {
  limitTestResult.value = '⏳ Analisando frame atual nas áreas ativas...';
  await salvarLimitesCameras();
  try {
    const r = await fetch(`/api/v1/network-nodes/camera-test/${activeCamKey.value}`, {
      method: 'POST',
      headers: authHeaders()
    });
    const j = await r.json();
    if (j.success && j.data) {
      if (!j.data.enabled) {
        limitTestResult.value = '⏸️ Detecção pausada para esta câmera.';
      } else if (j.data.alarme) {
        const zonasHit = (j.data.pessoas_no_limite || []).map((p: any) => p.zona).join(', ');
        limitTestResult.value = `🚨 Pessoa detectada DENTRO de: ${zonasHit || 'Área monitorada'}!`;
      } else {
        limitTestResult.value = '🟢 Áreas limpas: nenhuma pessoa dentro do Limite 1 ou Limite 2.';
      }
    }
  } catch (e: any) {
    limitTestResult.value = `⚠️ Falha no teste: ${e.message}`;
  }
}

async function escanearRede() {
  loading.value = true;
  feedbackMsg.value = '';
  try {
    const q = subnetInput.value.trim() ? `?subnet=${encodeURIComponent(subnetInput.value.trim())}` : '';
    const r = await fetch(`/api/v1/network-nodes/scan${q}`, { headers: authHeaders() });
    const j = await r.json();
    if (j.success && j.data) {
      devices.value = j.data.devices || [];
      scanInfo.value = {
        callerIp: j.data.callerIp,
        totalFound: j.data.totalFound,
        totalConnected: j.data.totalConnected
      };
    }
  } catch (e: any) {
    feedbackMsg.value = `Erro ao escanear: ${e.message}`;
  } finally {
    loading.value = false;
  }
}

async function conectarComoNo(dev: any) {
  const r = await fetch('/api/v1/network-nodes/connect', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      providerKey: dev.providerKey,
      name: dev.suggestedName,
      category: dev.suggestedCategory,
      icon: dev.icon,
      ip: dev.ip,
      endpointUrl: dev.defaultEndpoint,
      isEnabled: true
    })
  });
  const j = await r.json();
  if (j.success) {
    feedbackMsg.value = `✅ ${j.message}`;
    await escanearRede();
  }
}

function abrirEdicao(dev: any) {
  editingKey.value = dev.providerKey;
  editForm.value = {
    providerKey: dev.providerKey,
    name: dev.suggestedName,
    category: dev.suggestedCategory,
    icon: dev.icon,
    ip: dev.ip,
    endpointUrl: dev.nodeConfig?.endpoint_url || dev.defaultEndpoint,
    apiKey: dev.nodeConfig?.api_key || ''
  };
}

async function salvarEdicao() {
  const r = await fetch('/api/v1/network-nodes/connect', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ ...editForm.value, isEnabled: true })
  });
  const j = await r.json();
  if (j.success) {
    feedbackMsg.value = `✅ ${j.message}`;
    editingKey.value = '';
    await escanearRede();
  }
}

async function desconectarNo(dev: any) {
  const r = await fetch(`/api/v1/network-nodes/${encodeURIComponent(dev.providerKey)}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  const j = await r.json();
  if (j.success) {
    feedbackMsg.value = `🗑️ ${dev.suggestedName} removido dos nós.`;
    await escanearRede();
  }
}

async function migrarSubrede() {
  const r = await fetch('/api/v1/network-nodes/migrate-subnet', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ oldPrefix: oldPrefix.value, newPrefix: newPrefix.value })
  });
  const j = await r.json();
  if (j.success) {
    feedbackMsg.value = `✅ ${j.message}`;
    subnetInput.value = `${newPrefix.value}.0/24`;
    showMigrateBox.value = false;
    await escanearRede();
  }
}

onMounted(() => {
  escanearRede();
  carregarLimitesCameras();
  carregarSaudeCameras();
});

// === REDE_COMPACT_JS_START ===
const buscaRede = ref('');
const filtroRapidoRede = ref<'todos' | 'conectados' | 'disponiveis' | 'cameras' | 'voz'>('todos');
const modoRede = ref<'lista' | 'cards'>(
  typeof localStorage !== 'undefined' && localStorage.getItem('jarvis_rede_view') === 'cards' ? 'cards' : 'lista'
);
function definirModoRede(m: 'lista' | 'cards') {
  modoRede.value = m;
  try { localStorage.setItem('jarvis_rede_view', m); } catch {}
}
function normRede(s: string) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function ehCameraRede(d: any) {
  return /(cam|camera|rtsp|onvif|nvr)/.test(normRede(`${d.name} ${d.type} ${d.category} ${d.providerKey}`));
}
function ehVozRede(d: any) {
  return /(alexa|echo|google|nest|speaker|media_player|alto-falante|voz)/.test(normRede(`${d.name} ${d.type} ${d.category} ${d.providerKey} ${d.entityId}`));
}
const contagensRede = computed(() => {
  const list = filteredDevices.value || [];
  const c = { todos: list.length, conectados: 0, disponiveis: 0, cameras: 0, voz: 0 };
  for (const d of list) {
    if (d.connected || d.isConnected) c.conectados++; else c.disponiveis++;
    if (ehCameraRede(d)) c.cameras++;
    if (ehVozRede(d)) c.voz++;
  }
  return c;
});
const dispositivosVisiveisRede = computed(() => {
  const q = normRede(buscaRede.value.trim());
  return [...(filteredDevices.value || [])]
    .filter((d: any) => {
      const conn = Boolean(d.connected || d.isConnected);
      if (filtroRapidoRede.value === 'conectados' && !conn) return false;
      if (filtroRapidoRede.value === 'disponiveis' && conn) return false;
      if (filtroRapidoRede.value === 'cameras' && !ehCameraRede(d)) return false;
      if (filtroRapidoRede.value === 'voz' && !ehVozRede(d)) return false;
      if (!q) return true;
      return normRede(`${d.name} ${d.ip} ${d.host} ${d.providerKey} ${d.category} ${d.source} ${d.description}`).includes(q);
    })
    .sort((a: any, b: any) => {
      const ac = a.connected || a.isConnected ? 0 : 1;
      const bc = b.connected || b.isConnected ? 0 : 1;
      return ac !== bc ? ac - bc : String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR');
    });
});
// === REDE_COMPACT_JS_END ===
</script>

<style scoped>
/* === REDE_COMPACT_CSS === */
.rede-compact-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 10px 12px; }
.rede-search-wrap { position: relative; flex: 1; min-width: 210px; display: flex; align-items: center; }
.rede-search-ico { position: absolute; left: 10px; font-size: .8rem; pointer-events: none; }
.rede-search-input { width: 100%; padding: 7px 26px 7px 30px; background: #020617; border: 1px solid #334155; border-radius: 8px; color: #f8fafc; font-size: .8rem; }
.rede-clear-btn { position: absolute; right: 8px; background: none; border: none; color: #94a3b8; cursor: pointer; }
.rede-pills { display: flex; gap: 5px; flex-wrap: wrap; }
.rede-pill { background: #020617; color: #cbd5e1; border: 1px solid #334155; padding: 5px 9px; border-radius: 999px; font-size: .71rem; font-weight: 600; cursor: pointer; }
.rede-pill.active { background: rgba(56,189,248,.16); border-color: #38bdf8; color: #38bdf8; }
.rede-view-toggle { display: inline-flex; background: #020617; border: 1px solid #334155; border-radius: 8px; padding: 2px; }
.rede-vbtn { background: transparent; color: #94a3b8; border: none; padding: 5px 9px; border-radius: 6px; font-size: .72rem; font-weight: 600; cursor: pointer; }
.rede-vbtn.active { background: #1e293b; color: #38bdf8; }
.rede-compact-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; }
.rede-compact-list { display: flex; flex-direction: column; gap: 6px; }
.rede-compact-list > div { display: flex !important; flex-direction: row !important; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px !important; padding: 9px 12px !important; border-radius: 10px !important; }
.rede-compact-list > div > div { margin: 0 !important; }
@media (max-width: 768px) { .rede-compact-list > div { flex-direction: column !important; align-items: stretch; } .rede-compact-grid { grid-template-columns: 1fr; } }
</style>
