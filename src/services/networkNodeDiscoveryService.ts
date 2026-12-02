import net from 'net';
import { execSync } from 'child_process';
import * as dbMod from '../config/database.js';

const pool: any = (dbMod as any).pool || (dbMod as any).default;

export interface DiscoveredDevice {
  id: string;
  ip: string;
  publicIp?: string;
  samePublicIp: boolean;
  source: 'same_ip_mesh' | 'lan_scan' | 'home_assistant';
  detectedType: string;
  suggestedName: string;
  suggestedCategory: string;
  icon: string;
  camKey?: string;
  visionSynced?: boolean;
  visionBadge?: string;
  openPorts: number[];
  defaultEndpoint: string;
  connectedAsNode: boolean;
  providerKey: string;
  nodeConfig?: Record<string, any>;
}

const KNOWN_LAN_HINTS: Record<string, { name: string; type: string; category: string; icon: string }> = {
  '192.168.3.1': { name: 'Roteador Principal (Gateway)', type: 'Roteador / Gateway', category: 'Infraestrutura', icon: '📡' },
  '192.168.3.8': { name: 'Gravador NVR XMeye', type: 'NVR CFTV', category: 'Segurança & Câmeras', icon: '📼' }
};

function sanitizeKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '');
}

function checkTcpPort(host: string, port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(ok);
      }
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function classifyByPorts(ip: string, ports: number[]) {
  if (KNOWN_LAN_HINTS[ip]) return KNOWN_LAN_HINTS[ip];
  if (ports.includes(34567) || ports.includes(8899) || ports.includes(554)) {
    return { name: `Câmera / NVR (${ip})`, type: 'Câmera / NVR ONVIF', category: 'Segurança & Câmeras', icon: '📹' };
  }
  if (ports.includes(8123)) {
    return { name: `Home Assistant (${ip})`, type: 'Hub IoT Home Assistant', category: 'IoT', icon: '🏠' };
  }
  if (ports.includes(8080)) {
    return { name: `API / Evolution (${ip})`, type: 'Servidor API Local', category: 'Mensageria', icon: '💬' };
  }
  if (ports.includes(5555) || ports.includes(8008) || ports.includes(8009)) {
    return { name: `Smart TV / Android (${ip})`, type: 'Dispositivo Android / TV', category: 'Dispositivos', icon: '📺' };
  }
  if (ip.endsWith('.1') || ip.endsWith('.254')) {
    return { name: `Roteador Wi-Fi (${ip})`, type: 'Roteador / Gateway', category: 'Infraestrutura', icon: '📡' };
  }
  return { name: `Dispositivo Rede (${ip})`, type: 'Host TCP/HTTP', category: 'Rede Local', icon: '🔌' };
}

function detectLocalSubnets(): string[] {
  const found = new Set<string>(['192.168.3']);
  try {
    const routes = execSync('ip route 2>/dev/null || true', { encoding: 'utf8' });
    const matches = routes.matchAll(/\b(192\.168\.\d+|10\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+)\.0\/24\b/g);
    for (const m of matches) {
      if (!m[1].startsWith('100.')) found.add(m[1]);
    }
  } catch {}
  return Array.from(found);
}

export async function discoverAllNetworkNodes(callerIp: string, customSubnet?: string) {
  const cleanCallerIp = String(callerIp || '').replace(/^::ffff:/, '').split(',')[0].trim();

  const savedRes = await pool.query('SELECT * FROM external_connectors;').catch(() => ({ rows: [] as any[] }));
  const savedConnectors = savedRes.rows || [];

  const findSavedMatch = (idOrIp: string, keyHint?: string) => {
    return savedConnectors.find((row: any) => {
      const cfg = typeof row.config === 'string' ? JSON.parse(row.config || '{}') : row.config || {};
      const url = String(cfg.endpoint_url || '');
      return (keyHint && row.provider_key === keyHint) || (idOrIp && (cfg.ip === idOrIp || url.includes(idOrIp)));
    });
  };

  const results: DiscoveredDevice[] = [];
  const seenKeys = new Set<string>();

  // 1. Consulta estados do Home Assistant para agrupar por dispositivo físico real
  const haToken = process.env.HOME_ASSISTANT_TOKEN || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiI0OTg4YjcwNGMyMjc0ODAyYTQ4YmY0NjZmZDMwMGEyMCIsImlhdCI6MTc5Mzc1NzExNCwiZXhwIjoyMTA5MTE3MTE0fQ.mMgpXsFNit0Y4BSt10DNFM2q0lXazssVAkN8mlUGFtQ';
  let states: any[] = [];
  try {
    const haRes = await fetch('http://127.0.0.1:8123/api/states', {
      headers: { Authorization: `Bearer ${haToken}` },
      signal: AbortSignal.timeout(4000)
    });
    if (haRes.ok) states = await haRes.json();
  } catch {}

  const stateMap = new Map<string, any>(states.map((s) => [s.entity_id, s]));
  const getStateVal = (id: string) => stateMap.get(id)?.state;

  // 1A. As 3 Câmeras Físicas (consolida mainstream, substream, sensores de movimento e IP LAN)
  const CAMERA_GROUPS: Array<{
    camKey: 'cam1' | 'cam2' | 'cam3';
    primaryId: string;
    altId: string;
    motionId: string;
    ip: string;
    name: string;
  }> = [
    {
      camKey: 'cam1',
      primaryId: 'camera.camera_1_sala_substream',
      altId: 'camera.camera_1_sala_mainstream',
      motionId: 'binary_sensor.camera_1_sala_motion_alarm',
      ip: '192.168.3.33',
      name: 'Câmera 1 (Rua / Calçada)'
    },
    {
      camKey: 'cam2',
      primaryId: 'camera.camera_2_mainstream',
      altId: 'camera.camera_2_substream',
      motionId: 'binary_sensor.camera_2_motion_alarm',
      ip: '192.168.3.32',
      name: 'Câmera 2 (Portão)'
    },
    {
      camKey: 'cam3',
      primaryId: 'camera.camera_3_mainstream',
      altId: 'camera.camera_3_substream',
      motionId: 'binary_sensor.camera_3_motion_alarm',
      ip: '192.168.3.34',
      name: 'Câmera 3 (Varanda Lateral)'
    }
  ];

  for (const cam of CAMERA_GROUPS) {
    const ent = stateMap.get(cam.primaryId) || stateMap.get(cam.altId);
    if (!ent) continue;
    const pKey = `ha_camera_${cam.camKey}`;
    seenKeys.add(pKey);

    const motionState = getStateVal(cam.motionId);
    const motionTxt = motionState === 'on' ? ' • Movimento ativo' : '';
    const saved = findSavedMatch(cam.primaryId, pKey) || findSavedMatch(cam.ip);
    const defaultUrl = `http://127.0.0.1:8123/api/camera_proxy/${ent.entity_id}`;

    results.push({
      id: ent.entity_id,
      ip: `${cam.ip} (${ent.entity_id})`,
      samePublicIp: true,
      source: 'home_assistant',
      detectedType: `CÂMERA CFTV • Estado: ${ent.state}${motionTxt}`,
      visionSynced: true,
      visionBadge: '👁️ Sincronizado à Visão do JARVIS',
      suggestedName: saved?.name || cam.name,
      suggestedCategory: saved?.category || 'Segurança & Câmeras',
      icon: saved?.icon || '🎥',
      camKey: cam.camKey,
      openPorts: [80, 554, 8123],
      defaultEndpoint: saved?.config?.endpoint_url || defaultUrl,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved
        ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config)
        : { endpoint_url: defaultUrl, http_method: 'GET', api_key: haToken, ip: cam.ip }
    });
  }


  const knownCamIds = new Set<string>(CAMERA_GROUPS.flatMap((g) => [g.primaryId, g.altId]));
  const extraBuckets = new Map<string, { primary: any; slug: string }>();
  for (const [eid, ent] of stateMap.entries()) {
    if (!eid.startsWith('camera.') || knownCamIds.has(eid)) continue;
    const slug = eid.replace(/^camera\./, '').replace(/_(mainstream|substream)$/i, '');
    if (!extraBuckets.has(slug) || eid.endsWith('_mainstream')) extraBuckets.set(slug, { primary: ent, slug });
  }
  let nextIdx = 4;
  for (const [, b] of extraBuckets.entries()) {
    const camKey = `cam${nextIdx++}`;
    const ent = b.primary;
    const pKey = `ha_camera_${camKey}`;
    seenKeys.add(pKey);
    const saved = findSavedMatch(ent.entity_id, pKey);
    const defaultUrl = `http://127.0.0.1:8123/api/camera_proxy/${ent.entity_id}`;
    results.push({
      id: ent.entity_id,
      ip: `HA (${ent.entity_id})`,
      samePublicIp: true,
      source: 'home_assistant',
      detectedType: `CÂMERA CFTV • Estado: ${ent.state}`,
      suggestedName: saved?.name || ent.attributes?.friendly_name || `Câmera ${nextIdx - 1} (${b.slug})`,
      suggestedCategory: saved?.category || 'Segurança & Câmeras',
      icon: saved?.icon || '🎥',
      camKey,
      visionSynced: true,
      visionBadge: '👁️ Sincronizado à Visão do JARVIS',
      openPorts: [80, 554, 8123],
      defaultEndpoint: saved?.config?.endpoint_url || defaultUrl,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config) : { endpoint_url: defaultUrl, http_method: 'GET', api_key: haToken }
    });
  }

  // 1B. Os 3 Ares-Condicionados Samsung (consolida temperatura, umidade, potência e energia num só cartão)
  const AC_GROUPS = [
    {
      id: 'climate.sala_de_estar_ar_condicionado_da_sala',
      name: 'Ar-condicionado da Sala',
      temp: 'sensor.sala_de_estar_ar_condicionado_da_sala_temperatura',
      hum: 'sensor.sala_de_estar_ar_condicionado_da_sala_umidade',
      watts: 'sensor.sala_de_estar_ar_condicionado_da_sala_potencia',
      kwh: 'sensor.sala_de_estar_ar_condicionado_da_sala_energia'
    },
    {
      id: 'climate.casal_ar_condicionado_do_quarto',
      name: 'Ar-condicionado Quarto Casal',
      temp: 'sensor.casal_ar_condicionado_do_quarto_temperatura',
      hum: 'sensor.casal_ar_condicionado_do_quarto_umidade',
      watts: 'sensor.casal_ar_condicionado_do_quarto_potencia',
      kwh: 'sensor.casal_ar_condicionado_do_quarto_energia'
    },
    {
      id: 'climate.quarto_2_ar_condicionado_quarto_2',
      name: 'Ar-condicionado Quarto Yarin',
      temp: 'sensor.quarto_2_ar_condicionado_quarto_2_temperatura',
      hum: 'sensor.quarto_2_ar_condicionado_quarto_2_umidade',
      watts: 'sensor.quarto_2_ar_condicionado_quarto_2_potencia',
      kwh: 'sensor.quarto_2_ar_condicionado_quarto_2_energia'
    }
  ];

  for (const ac of AC_GROUPS) {
    const ent = stateMap.get(ac.id);
    if (!ent) continue;
    const pKey = sanitizeKey(`ha_${ac.id}`);
    seenKeys.add(pKey);

    const t = getStateVal(ac.temp);
    const h = getStateVal(ac.hum);
    const w = getStateVal(ac.watts);
    const telemetria = [
      t && t !== 'unavailable' ? `${t}°C` : null,
      h && h !== 'unavailable' ? `${h}%` : null,
      w && w !== 'unavailable' ? `${w}W` : null
    ].filter(Boolean).join(' • ');

    const saved = findSavedMatch(ac.id, pKey);
    const defaultUrl = 'http://127.0.0.1:8123/api/services/climate/set_hvac_mode';

    results.push({
      id: ac.id,
      ip: `HA • ${ac.id}`,
      samePublicIp: true,
      source: 'home_assistant',
      detectedType: `CLIMATIZAÇÃO • ${ent.state}${telemetria ? ` (${telemetria})` : ''}`,
      suggestedName: saved?.name || ac.name,
      suggestedCategory: saved?.category || 'Climatização (HA)',
      icon: saved?.icon || '❄️',
      openPorts: [8123],
      defaultEndpoint: saved?.config?.endpoint_url || defaultUrl,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved
        ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config)
        : { endpoint_url: defaultUrl, http_method: 'POST', api_key: haToken }
    });
  }

  // 1C. Aspirador Robô (consolida bateria, área limpa e tempo num único cartão)
  const vacEnt = stateMap.get('vacuum.aspirador');
  if (vacEnt) {
    const pKey = 'ha_vacuum_aspirador';
    seenKeys.add(pKey);
    const bat = getStateVal('sensor.aspirador_bateria');
    const area = getStateVal('sensor.aspirador_area_de_limpeza');
    const extra = [
      bat && bat !== 'unavailable' ? `Bateria: ${bat}%` : null,
      area && area !== 'unavailable' ? `Área: ${area} m²` : null
    ].filter(Boolean).join(' • ');

    const saved = findSavedMatch('vacuum.aspirador', pKey);
    const defaultUrl = 'http://127.0.0.1:8123/api/services/vacuum/start';

    results.push({
      id: 'vacuum.aspirador',
      ip: 'HA • vacuum.aspirador',
      samePublicIp: true,
      source: 'home_assistant',
      detectedType: `ASPIRADOR ROBÔ • ${vacEnt.state}${extra ? ` (${extra})` : ''}`,
      suggestedName: saved?.name || 'Aspirador Robô',
      suggestedCategory: saved?.category || 'Casa Inteligente (HA)',
      icon: saved?.icon || '🤖',
      openPorts: [8123],
      defaultEndpoint: saved?.config?.endpoint_url || defaultUrl,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved
        ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config)
        : { endpoint_url: defaultUrl, http_method: 'POST', api_key: haToken }
    });
  }

  // 1D. Interruptores de Luz & Travas Reais (filtra clones fantasmas unavailable e auxiliares de câmera/ar)
  const FRIENDLY_SWITCH_NAMES: Record<string, string> = {
    'switch.luz_1_switch_1': 'Luz da Sala (Circuito 1)',
    'switch.luz_2_switch_1': 'Luz da Sala (Circuito 2)',
    'switch.luz_do_quarto_1_switch_1': 'Luz Quarto Casal (Circuito 1)',
    'switch.luz_do_quarto_2_switch_1': 'Luz Quarto Casal (Circuito 2)',
    'switch.luz_do_quarto_3_switch_1': 'Luz Quarto Yarin (Circuito 1)',
    'switch.luz_do_quarto_4_switch_1': 'Luz Quarto Yarin (Circuito 2)',
    'switch.quarto_luz_da_cozinha_switch_1': 'Luz da Cozinha',
    'switch.cozinha_luz_do_fundo': 'Luz do Fundo / Quintal',
    'switch.quarto_luz_da_varanda': 'Luz da Varanda',
    'switch.luz_do_quarto_2_trava_para_criancas': 'Trava Infantil (Quarto 2)',
    'switch.luz_do_quarto_3_trava_para_criancas': 'Trava Infantil (Quarto 3)'
  };

  for (const ent of states) {
    if (!ent.entity_id.startsWith('switch.')) continue;
    // Ignora auxiliares de câmera, display/bipe de ar-condicionado e não-perturbe já agrupados
    if (/(camera_|_display_lighting|_sound_effect|aspirador_nao_perturbe)/.test(ent.entity_id)) continue;

    const isKnownLight = Boolean(FRIENDLY_SWITCH_NAMES[ent.entity_id]);
    // Ignora duplicados órfãos unavailable que não pertencem ao mapa oficial
    if (!isKnownLight && ent.state === 'unavailable') continue;

    const pKey = sanitizeKey(`ha_${ent.entity_id}`);
    if (seenKeys.has(pKey)) continue;
    seenKeys.add(pKey);

    const saved = findSavedMatch(ent.entity_id, pKey);
    const defaultUrl = 'http://127.0.0.1:8123/api/services/switch/toggle';
    const isTrava = ent.entity_id.includes('trava');

    results.push({
      id: ent.entity_id,
      ip: `HA • ${ent.entity_id}`,
      samePublicIp: true,
      source: 'home_assistant',
      detectedType: `${isTrava ? 'TRAVA' : 'ILUMINAÇÃO'} • Estado: ${ent.state}`,
      suggestedName: saved?.name || FRIENDLY_SWITCH_NAMES[ent.entity_id] || ent.attributes?.friendly_name || ent.entity_id,
      suggestedCategory: saved?.category || 'Iluminação (HA)',
      icon: saved?.icon || (isTrava ? '🔒' : '💡'),
      openPorts: [8123],
      defaultEndpoint: saved?.config?.endpoint_url || defaultUrl,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved
        ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config)
        : { endpoint_url: defaultUrl, http_method: 'POST', api_key: haToken }
    });
  }

  // 1E. Novos dispositivos de outros domínios futuros (light, lock, cover, media_player, fan, climate, vacuum, camera)
  const EXTRA_DOMAINS = /^(light|lock|cover|media_player|fan|climate|vacuum|camera)\./;
  const ALREADY_GROUPED_IDS = new Set([
    ...CAMERA_GROUPS.flatMap((c) => [c.primaryId, c.altId]),
    ...AC_GROUPS.map((a) => a.id),
    'vacuum.aspirador'
  ]);

  for (const ent of states) {
    if (!EXTRA_DOMAINS.test(ent.entity_id) || ALREADY_GROUPED_IDS.has(ent.entity_id)) continue;
    const pKey = sanitizeKey(`ha_${ent.entity_id}`);
    if (seenKeys.has(pKey)) continue;
    seenKeys.add(pKey);

    const domain = ent.entity_id.split('.')[0];
    const saved = findSavedMatch(ent.entity_id, pKey);
    const defaultUrl = `http://127.0.0.1:8123/api/services/${domain}/toggle`;

    results.push({
      id: ent.entity_id,
      ip: `HA • ${ent.entity_id}`,
      samePublicIp: true,
      source: 'home_assistant',
      detectedType: `${domain.toUpperCase()} • Estado: ${ent.state}`,
      suggestedName: saved?.name || ent.attributes?.friendly_name || ent.entity_id,
      suggestedCategory: saved?.category || (domain === 'media_player' ? 'Alto-Falantes (Alexa / Google)' : 'Casa Inteligente (HA)'),
      icon: saved?.icon || (domain === 'media_player' ? '🔊' : '🔌'),
      openPorts: [8123],
      defaultEndpoint: saved?.config?.endpoint_url || defaultUrl,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved
        ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config)
        : { endpoint_url: defaultUrl, http_method: 'POST', api_key: haToken }
    });
  }

  // 2. Dispositivos Pessoais & Malha Mesmo IP (deduplicados entre jarvis_devices e sensores HA)
  const devRes = await pool.query('SELECT * FROM jarvis_devices ORDER BY last_seen_at DESC NULLS LAST;').catch(() => ({ rows: [] as any[] }));
  let matheusMerged = false;

  for (const d of devRes.rows || []) {
    const devIp = String(d.last_ip || d.ip_address || '').replace(/^::ffff:/, '').trim();
    const sameIp = Boolean(cleanCallerIp && devIp && devIp === cleanCallerIp);
    const pKey = sanitizeKey(`node_dev_${d.device_id || d.id}`);
    if (seenKeys.has(pKey)) continue;
    seenKeys.add(pKey);

    const isS25 = String(d.device_id || d.custom_name || '').toLowerCase().includes('s25');
    if (isS25) matheusMerged = true;

    const presM = isS25 ? (getStateVal('binary_sensor.s25_de_matheus_presenca') === 'on' ? ' • Em casa' : ' • Fora') : '';
    const batM = isS25 && getStateVal('sensor.matheus_battery_level') ? ` • Bateria: ${getStateVal('sensor.matheus_battery_level')}%` : '';

    const saved = findSavedMatch(devIp || d.device_id, pKey);
    const label = d.custom_name || d.model_info || d.device_id || 'Dispositivo JARVIS';

    results.push({
      id: String(d.device_id || d.id),
      ip: devIp || 'WebSocket /ws',
      publicIp: devIp,
      samePublicIp: sameIp,
      source: 'same_ip_mesh',
      detectedType: `${d.platform || 'Android'} (${d.status || 'online'})${presM}${batM}`,
      suggestedName: saved?.name || (isS25 ? 'Galaxy S25 (Matheus)' : label),
      suggestedCategory: saved?.category || 'Dispositivos Mesmo IP',
      icon: saved?.icon || (String(d.device_type).includes('tv') ? '📺' : String(d.device_type).includes('pc') ? '💻' : '📱'),
      openPorts: [],
      defaultEndpoint: `http://127.0.0.1:3333/api/v1/devices/${d.device_id}/command`,
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey,
      nodeConfig: saved ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config) : undefined
    });
  }

  // Consolida Estéfana (S23 Ultra) e Galaxy Watch Ultra sem multiplicar sensores
  if (!matheusMerged && stateMap.has('binary_sensor.s25_de_matheus_presenca')) {
    const pres = getStateVal('binary_sensor.s25_de_matheus_presenca') === 'on' ? 'Em casa' : 'Fora';
    const bat = getStateVal('sensor.matheus_battery_level') || '?';
    const pKey = 'ha_device_matheus_s25';
    const saved = findSavedMatch('s25_de_matheus', pKey);
    results.push({
      id: 'binary_sensor.s25_de_matheus_presenca',
      ip: 'HA • Galaxy S25',
      samePublicIp: true,
      source: 'same_ip_mesh',
      detectedType: `TELEMÓVEL • ${pres} • Bateria: ${bat}%`,
      suggestedName: saved?.name || 'Galaxy S25 (Matheus)',
      suggestedCategory: saved?.category || 'Dispositivos Pessoais',
      icon: saved?.icon || '📱',
      openPorts: [8123],
      defaultEndpoint: 'http://127.0.0.1:8123/api/states/binary_sensor.s25_de_matheus_presenca',
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey
    });
  }

  if (stateMap.has('binary_sensor.s23_ultra_de_estefana_presenca') || stateMap.has('sensor.estefana_battery_level')) {
    const pres = getStateVal('binary_sensor.s23_ultra_de_estefana_presenca') === 'on' ? 'Em casa' : 'Fora';
    const bat = getStateVal('sensor.estefana_battery_level') || '?';
    const pKey = 'ha_device_estefana_s23';
    const saved = findSavedMatch('s23_ultra_de_estefana', pKey);
    results.push({
      id: 'binary_sensor.s23_ultra_de_estefana_presenca',
      ip: 'HA • Galaxy S23 Ultra',
      samePublicIp: true,
      source: 'same_ip_mesh',
      detectedType: `TELEMÓVEL • ${pres} • Bateria: ${bat}%`,
      suggestedName: saved?.name || 'Galaxy S23 Ultra (Estéfana)',
      suggestedCategory: saved?.category || 'Dispositivos Pessoais',
      icon: saved?.icon || '📱',
      openPorts: [8123],
      defaultEndpoint: 'http://127.0.0.1:8123/api/states/binary_sensor.s23_ultra_de_estefana_presenca',
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey
    });
  }

  if (stateMap.has('sensor.galaxy_watch_ultra_3ztx_battery_level')) {
    const bat = getStateVal('sensor.galaxy_watch_ultra_3ztx_battery_level') || '?';
    const st = getStateVal('sensor.galaxy_watch_ultra_3ztx_battery_state') || '';
    const pKey = 'ha_device_galaxy_watch_ultra';
    const saved = findSavedMatch('galaxy_watch_ultra', pKey);
    results.push({
      id: 'sensor.galaxy_watch_ultra_3ztx_battery_level',
      ip: 'HA • Galaxy Watch Ultra',
      samePublicIp: true,
      source: 'same_ip_mesh',
      detectedType: `SMARTWATCH • Bateria: ${bat}% ${st ? `(${st})` : ''}`,
      suggestedName: saved?.name || 'Galaxy Watch Ultra (3ZTX)',
      suggestedCategory: saved?.category || 'Dispositivos Pessoais',
      icon: saved?.icon || '⌚',
      openPorts: [8123],
      defaultEndpoint: 'http://127.0.0.1:8123/api/states/sensor.galaxy_watch_ultra_3ztx_battery_level',
      connectedAsNode: Boolean(saved),
      providerKey: saved?.provider_key || pKey
    });
  }

  // 3. Varredura da sub-rede local (exclui os IPs das 3 câmeras já agrupadas acima)
  const CAMERA_IPS = new Set(['192.168.3.32', '192.168.3.33', '192.168.3.34']);
  const subnets = customSubnet
    ? [customSubnet.replace(/\.0\/24$/, '').replace(/\.\d+$/, '').trim()]
    : detectLocalSubnets();

  const PORTS_TO_PROBE = [80, 554, 8080, 8123, 8899, 34567, 5555];

  for (const prefix of subnets) {
    if (!/^\d+\.\d+\.\d+$/.test(prefix)) continue;
    const hosts = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);

    for (let i = 0; i < hosts.length; i += 45) {
      const batch = hosts.slice(i, i + 45);
      const scanned = await Promise.all(
        batch.map(async (ip) => {
          if (CAMERA_IPS.has(ip)) return { ip, openPorts: [] as number[] };
          const portChecks = await Promise.all(PORTS_TO_PROBE.map(async (p) => ((await checkTcpPort(ip, p, 300)) ? p : null)));
          const openPorts = portChecks.filter((p): p is number => p !== null);
          return { ip, openPorts };
        })
      );

      for (const item of scanned) {
        if (item.openPorts.length === 0) continue;
        const pKey = sanitizeKey(`node_ip_${item.ip.replace(/\./g, '_')}`);
        if (seenKeys.has(pKey)) continue;
        seenKeys.add(pKey);

        const hint = classifyByPorts(item.ip, item.openPorts);
        const saved = findSavedMatch(item.ip, pKey);
        const defaultPort = item.openPorts.includes(8123)
          ? 8123
          : item.openPorts.includes(8080)
          ? 8080
          : item.openPorts.includes(80)
          ? 80
          : item.openPorts[0];

        const proto = defaultPort === 554 ? 'rtsp' : 'http';
        const defaultEndpoint = `${proto}://${item.ip}:${defaultPort}`;

        results.push({
          id: item.ip,
          ip: item.ip,
          samePublicIp: true,
          source: 'lan_scan',
          detectedType: hint.type,
          suggestedName: saved?.name || hint.name,
          suggestedCategory: saved?.category || hint.category,
          icon: saved?.icon || hint.icon,
          openPorts: item.openPorts,
          defaultEndpoint: saved?.config?.endpoint_url || defaultEndpoint,
          connectedAsNode: Boolean(saved),
          providerKey: saved?.provider_key || pKey,
          nodeConfig: saved ? (typeof saved.config === 'string' ? JSON.parse(saved.config) : saved.config) : undefined
        });
      }
    }
  }

  return {
    callerIp: cleanCallerIp || 'Desconhecido',
    scannedSubnets: subnets.map((s) => `${s}.0/24`),
    totalFound: results.length,
    totalConnected: results.filter((r) => r.connectedAsNode).length,
    devices: results
  };
}

export async function connectOrUpdateDeviceNode(input: {
  providerKey?: string;
  name: string;
  category?: string;
  icon?: string;
  description?: string;
  ip?: string;
  endpointUrl: string;
  httpMethod?: string;
  apiKey?: string;
  isEnabled?: boolean;
}) {
  const cleanKey = sanitizeKey(input.providerKey || input.name);
  const config = {
    endpoint_url: String(input.endpointUrl || '').trim(),
    http_method: String(input.httpMethod || 'GET').toUpperCase(),
    api_key: String(input.apiKey || '').trim(),
    auth_token: String(input.apiKey || '').trim(),
    ip: String(input.ip || '').trim()
  };

  const res = await pool.query(
    `INSERT INTO external_connectors (provider_key, name, category, icon, description, config, is_enabled, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
     ON CONFLICT (provider_key) DO UPDATE SET
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       icon = EXCLUDED.icon,
       description = EXCLUDED.description,
       config = EXCLUDED.config,
       is_enabled = EXCLUDED.is_enabled,
       updated_at = NOW()
     RETURNING *;`,
    [
      cleanKey,
      input.name,
      input.category || 'Dispositivo Rede',
      input.icon || '🔌',
      input.description || `Nó conectado via auto-discovery (${input.ip || 'IP Local'}).`,
      JSON.stringify(config),
      input.isEnabled !== undefined ? Boolean(input.isEnabled) : true
    ]
  );
  return res.rows[0];
}

export async function migrateSubnetPrefix(oldPrefix: string, newPrefix: string) {
  const cleanOld = oldPrefix.replace(/\.$/, '').trim();
  const cleanNew = newPrefix.replace(/\.$/, '').trim();
  const all = await pool.query('SELECT * FROM external_connectors;');
  let updatedCount = 0;

  for (const row of all.rows) {
    const cfg = typeof row.config === 'string' ? JSON.parse(row.config || '{}') : row.config || {};
    const rawStr = JSON.stringify(cfg);
    if (rawStr.includes(`${cleanOld}.`)) {
      const replaced = JSON.parse(rawStr.split(`${cleanOld}.`).join(`${cleanNew}.`));
      await pool.query(
        'UPDATE external_connectors SET config = $1::jsonb, updated_at = NOW() WHERE provider_key = $2;',
        [JSON.stringify(replaced), row.provider_key]
      );
      updatedCount++;
    }
  }
  return updatedCount;
}
