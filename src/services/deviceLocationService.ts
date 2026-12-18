import crypto from 'crypto';
import * as dbMod from '../config/database.js';
import { listAllRegisteredDevices, resolveDeviceByPromptOrId } from './deviceRegistryService.js';

const pool: any = (dbMod as any).pool || (dbMod as any).default;

let geoSchemaReady = false;

export interface LocationPayload {
  deviceId: string;
  lat: number;
  lng: number;
  accuracy?: number | null;
  speed?: number | null;
  altitude?: number | null;
  batteryLevel?: number | null;
  source?: string;
  address?: string;
  recordedAt?: string;
}

interface PendingLocate {
  resolve: (loc: LocationPayload | null) => void;
  timer: NodeJS.Timeout;
}

const pendingLocateRequests = new Map<string, PendingLocate>();
const lastGeocodeCache = new Map<string, { lat: number; lng: number; address: string; ts: number }>();
const realtimeGeoCache: Map<string, any> = ((globalThis as any).__jarvisRealtimeGeo ||= new Map<string, any>());

export async function ensureDeviceLocationSchema(): Promise<void> {
  if (geoSchemaReady) return;
  await pool.query(`
    ALTER TABLE jarvis_devices
      ADD COLUMN IF NOT EXISTS last_lat DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS last_lng DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS last_accuracy DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS last_address TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS last_location_source VARCHAR(40) DEFAULT '',
      ADD COLUMN IF NOT EXISTS last_battery_level INT,
      ADD COLUMN IF NOT EXISTS last_location_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS location_sharing_enabled BOOLEAN NOT NULL DEFAULT TRUE;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS jarvis_device_locations (
      id BIGSERIAL PRIMARY KEY,
      device_id VARCHAR(140) NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      accuracy DOUBLE PRECISION,
      speed DOUBLE PRECISION,
      altitude DOUBLE PRECISION,
      battery_level INT,
      source VARCHAR(40) DEFAULT 'gps',
      address TEXT DEFAULT '',
      recorded_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_jarvis_device_locations_dev_time
    ON jarvis_device_locations (device_id, recorded_at DESC);
  `);

  geoSchemaReady = true;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function reverseGeocodeCached(deviceId: string, lat: number, lng: number): Promise<string> {
  const prev = lastGeocodeCache.get(deviceId);
  if (prev && Date.now() - prev.ts < 10 * 60 * 1000 && haversineMeters(prev.lat, prev.lng, lat, lng) < 45) {
    return prev.address;
  }
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&accept-language=pt-BR`;
    const r = await fetch(url, {
      headers: { 'User-Agent': 'JARVIS-DeviceMesh/1.0 (self-hosted)' },
      signal: AbortSignal.timeout(4500)
    });
    if (!r.ok) return prev?.address || '';
    const data: any = await r.json().catch(() => null);
    if (!data) return prev?.address || '';
    const a = data.address || {};
    const rua = [a.road || a.pedestrian || a.footway, a.house_number].filter(Boolean).join(', ');
    const bairro = a.suburb || a.neighbourhood || a.quarter || '';
    const cidade = a.city || a.town || a.village || a.municipality || '';
    const estado = a.state || '';
    const formatted = [rua, bairro, cidade, estado].filter(Boolean).join(' - ') || String(data.display_name || '').slice(0, 180);
    if (formatted) {
      lastGeocodeCache.set(deviceId, { lat, lng, address: formatted, ts: Date.now() });
    }
    return formatted;
  } catch {
    return prev?.address || '';
  }
}

export async function saveDeviceLocation(input: LocationPayload): Promise<{ saved: boolean; skipped?: string; location?: LocationPayload }> {
  await ensureDeviceLocationSchema();
  const deviceId = String(input.deviceId || '').trim();
  const lat = Number(input.lat);
  const lng = Number(input.lng);
  if (!deviceId || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { saved: false, skipped: 'Coordenadas inválidas' };
  }

  const devRes = await pool.query(
    `SELECT device_id, location_sharing_enabled, last_lat, last_lng, last_location_at FROM jarvis_devices WHERE device_id = $1 LIMIT 1;`,
    [deviceId]
  );
  if (devRes.rows.length === 0) return { saved: false, skipped: 'Dispositivo não registrado' };
  const dev = devRes.rows[0];
  if (dev.location_sharing_enabled === false) {
    return { saved: false, skipped: 'Rastreamento desativado para este dispositivo' };
  }

  const accuracy = input.accuracy != null && Number.isFinite(Number(input.accuracy)) ? Number(input.accuracy) : null;
  const speed = input.speed != null && Number.isFinite(Number(input.speed)) ? Number(input.speed) : null;
  const altitude = input.altitude != null && Number.isFinite(Number(input.altitude)) ? Number(input.altitude) : null;
  const batteryLevel = input.batteryLevel != null && Number.isFinite(Number(input.batteryLevel)) ? Math.round(Number(input.batteryLevel)) : null;
  const source = String(input.source || 'gps').slice(0, 38);
  const address = (input.address && input.address.trim()) || (await reverseGeocodeCached(deviceId, lat, lng));

  await pool.query(
    `UPDATE jarvis_devices
     SET last_lat = $2,
         last_lng = $3,
         last_accuracy = $4,
         last_address = COALESCE(NULLIF($5, ''), last_address),
         last_location_source = $6,
         last_battery_level = COALESCE($7, last_battery_level),
         last_location_at = NOW(),
         last_seen_at = NOW()
     WHERE device_id = $1;`,
    [deviceId, lat, lng, accuracy, address, source, batteryLevel]
  );

  // Grava no histórico apenas se moveu > 25m ou passou > 10 minutos (evita inflar o PostgreSQL)
  const movedEnough =
    dev.last_lat == null ||
    dev.last_lng == null ||
    haversineMeters(Number(dev.last_lat), Number(dev.last_lng), lat, lng) >= 25;
  const elapsedEnough =
    !dev.last_location_at || Date.now() - new Date(dev.last_location_at).getTime() >= 10 * 60 * 1000;

  if (movedEnough || elapsedEnough) {
    await pool.query(
      `INSERT INTO jarvis_device_locations (device_id, lat, lng, accuracy, speed, altitude, battery_level, source, address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);`,
      [deviceId, lat, lng, accuracy, speed, altitude, batteryLevel, source, address]
    );
    // Retenção automática: mantém últimos 30 dias
    pool.query(`DELETE FROM jarvis_device_locations WHERE device_id = $1 AND recorded_at < NOW() - INTERVAL '30 days';`, [deviceId]).catch(() => {});
  }

  const savedObj = {
    deviceId, lat, lng, accuracy, speed, altitude, batteryLevel, source, address,
    speedKmh: speed != null ? Math.round(speed * 3.6 * 10) / 10 : null,
    movementState: speed != null && speed >= 1.0 ? 'em_movimento' : 'parado',
    triggerPriority: 'realtime_gps',
    wifiIndependent: true,
    recordedAt: new Date().toISOString()
  };
  realtimeGeoCache.set(deviceId, savedObj);
  return {
    saved: true,
    location: {
      deviceId,
      lat,
      lng,
      accuracy,
      speed,
      altitude,
      batteryLevel,
      source,
      address,
      recordedAt: new Date().toISOString()
    }
  };
}

export function resolvePendingLocationRequest(requestId: string, payload: LocationPayload | null): void {
  const entry = pendingLocateRequests.get(requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingLocateRequests.delete(requestId);
  entry.resolve(payload);
}

export async function toggleDeviceLocationSharing(deviceId: string, enabled: boolean): Promise<boolean> {
  await ensureDeviceLocationSchema();
  const r = await pool.query(
    `UPDATE jarvis_devices SET location_sharing_enabled = $2 WHERE device_id = $1 RETURNING device_id;`,
    [deviceId, Boolean(enabled)]
  );
  return (r.rowCount || 0) > 0;
}

export async function getDeviceLocationsSummary(): Promise<any[]> {
  await ensureDeviceLocationSchema();
  const devices = await listAllRegisteredDevices();
  const sockets: Map<string, any> | undefined = (globalThis as any).__jarvisDeviceSockets;

  return devices.map((d: any) => {
    const sess = sockets?.get(d.device_id);
    const online = Boolean(sess && sess.ws && sess.ws.readyState === 1);
    const hasCoords = d.last_lat != null && d.last_lng != null;
    return {
      device_id: d.device_id,
      custom_name: d.custom_name,
      device_type: d.device_type,
      platform: d.platform,
      owner_profile: d.owner_profile,
      status: d.status,
      online,
      location_sharing_enabled: d.location_sharing_enabled !== false,
      lat: hasCoords ? Number(d.last_lat) : null,
      lng: hasCoords ? Number(d.last_lng) : null,
      accuracy: d.last_accuracy != null ? Number(d.last_accuracy) : null,
      address: d.last_address || '',
      source: d.last_location_source || '',
      battery_level: d.last_battery_level != null ? Number(d.last_battery_level) : null,
      last_location_at: d.last_location_at || null,
      maps_url: hasCoords ? `https://www.google.com/maps?q=${d.last_lat},${d.last_lng}` : ''
    };
  });
}

export async function getDeviceLocationHistory(deviceId: string, limit = 50): Promise<any[]> {
  await ensureDeviceLocationSchema();
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const res = await pool.query(
    `SELECT id, device_id, lat, lng, accuracy, speed, altitude, battery_level, source, address, recorded_at
     FROM jarvis_device_locations
     WHERE device_id = $1
     ORDER BY recorded_at DESC
     LIMIT $2;`,
    [deviceId, safeLimit]
  );
  return res.rows;
}

export async function requestLiveLocationFromDevice(deviceId: string, timeoutMs = 8000): Promise<{
  ok: boolean;
  live: boolean;
  deviceId: string;
  location: any | null;
  message: string;
}> {
  await ensureDeviceLocationSchema();
  const sockets: Map<string, any> | undefined = (globalThis as any).__jarvisDeviceSockets;
  const sess = sockets?.get(deviceId);

  if (sess && sess.ws && sess.ws.readyState === 1) {
    const requestId = `loc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const liveLoc = await new Promise<LocationPayload | null>((resolve) => {
      const timer = setTimeout(() => {
        pendingLocateRequests.delete(requestId);
        resolve(null);
      }, timeoutMs);
      pendingLocateRequests.set(requestId, { resolve, timer });
      try {
        sess.ws.send(JSON.stringify({ type: 'GET_LOCATION', action: 'get_location', requestId, timestamp: Date.now() }));
      } catch {
        clearTimeout(timer);
        pendingLocateRequests.delete(requestId);
        resolve(null);
      }
    });

    if (liveLoc) {
      return {
        ok: true,
        live: true,
        deviceId,
        location: { ...liveLoc, maps_url: `https://www.google.com/maps?q=${liveLoc.lat},${liveLoc.lng}` },
        message: 'Localização em tempo real atualizada.'
      };
    }
  }

  // Fallback: última posição salva no PostgreSQL
  const all = await getDeviceLocationsSummary();
  const dev = all.find((d) => d.device_id === deviceId);
  if (dev && dev.lat != null && dev.lng != null) {
    return {
      ok: true,
      live: false,
      deviceId,
      location: dev,
      message: 'Retornando última localização registrada (dispositivo offline ou sem resposta imediata de GPS).'
    };
  }

  return {
    ok: false,
    live: false,
    deviceId,
    location: null,
    message: 'Ainda não há coordenadas registradas para este dispositivo.'
  };
}

function formatAgo(iso?: string | null): string {
  if (!iso) return 'desconhecido';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `há ${diffSec}s`;
  if (diffSec < 3600) return `há ${Math.round(diffSec / 60)} min`;
  if (diffSec < 86400) return `há ${Math.round(diffSec / 3600)} h`;
  return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Campo_Grande' });
}

export async function tryHandleDeviceLocationPrompt(prompt: string, originDeviceId: string): Promise<string | null> {
  const clean = String(prompt || '').trim();
  const isGeoQuery =
    /\b(?:onde\s+est[aá]|onde\s+ficam?|onde\s+est[aã]o|localiza(?:[cç][aã]o|r)?|rastrei[ae]|rastrear|posi[cç][aã]o\s+(?:do|da|dos|das)|gps\s+(?:do|da))\b/i.test(clean) &&
    /\b(?:celular|telefone|s25|s23|galaxy|rel[oó]gio|watch|tablet|pc|computador|notebook|tv|dispositivos?|aparelhos?|esposa|est[eé]fana|matheus)\b/i.test(clean);

  if (!isGeoQuery) return null;

  await ensureDeviceLocationSchema();
  const all = (await getDeviceLocationsSummary()).filter((d) => d.status === 'approved');
  if (all.length === 0) return 'Nenhum dispositivo autorizado foi encontrado no registro.';

  // Pedido geral: "onde estão meus dispositivos?"
  if (/\b(?:todos\s+os\s+dispositivos|meus\s+dispositivos|aparelhos|onde\s+est[aã]o)\b/i.test(clean)) {
    const lines = all.map((d) => {
      if (d.lat == null || d.lng == null) {
        return `• ${d.custom_name} (${d.online ? 'Online' : 'Offline'}): sem coordenadas registradas ainda.`;
      }
      const locText = d.address ? `${d.address} (${d.lat.toFixed(5)}, ${d.lng.toFixed(5)})` : `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}`;
      const bat = d.battery_level != null ? ` • Bateria ${d.battery_level}%` : '';
      return `• ${d.custom_name} (${d.online ? 'Online' : 'Offline'}): ${locText} — atualizado ${formatAgo(d.last_location_at)}${bat}\n  Mapa: ${d.maps_url}`;
    });
    return `📍 Localização dos dispositivos conectados:\n${lines.join('\n')}`;
  }

  // Pedido específico para 1 aparelho
  const target = await resolveDeviceByPromptOrId(clean, originDeviceId);
  const devInfo = all.find((d) => d.device_id === target.id);
  const stale = !devInfo?.last_location_at || Date.now() - new Date(devInfo.last_location_at).getTime() > 90_000;

  let locData = devInfo;
  let liveFlag = false;
  if (devInfo?.online && stale) {
    const liveRes = await requestLiveLocationFromDevice(target.id, 6500);
    if (liveRes.ok && liveRes.location) {
      liveFlag = liveRes.live;
      locData = { ...devInfo, ...liveRes.location };
    }
  }

  if (!locData || locData.lat == null || locData.lng == null) {
    return `Não encontrei coordenadas salvas para "${target.label}" ainda. Verifique se o aparelho está com a permissão de Localização ativa e conectado ao JARVIS.`;
  }

  const addr = locData.address || `${Number(locData.lat).toFixed(5)}, ${Number(locData.lng).toFixed(5)}`;
  const acc = locData.accuracy != null ? ` (precisão ±${Math.round(Number(locData.accuracy))}m)` : '';
  const bat = locData.battery_level != null ? ` • Bateria: ${locData.battery_level}%` : '';
  const when = liveFlag ? 'agora mesmo (tempo real)' : formatAgo(locData.last_location_at || locData.recordedAt);
  const mapsUrl = `https://www.google.com/maps?q=${locData.lat},${locData.lng}`;

  return `📍 **${target.label}** está em: ${addr}${acc}.\nAtualizado ${when}${bat}.\nMapa: ${mapsUrl}`;
}


function buildLocalGeoNodeKey(deviceId: string): string {
  const clean = String(deviceId || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 95);
  return `device_geo_${clean}`;
}

export async function resolveDeviceIdFromGeoNodeRef(ref: {
  deviceId?: string;
  providerKey?: string;
  endpointUrl?: string;
}): Promise<string> {
  if (ref.deviceId && String(ref.deviceId).trim()) return String(ref.deviceId).trim();

  const url = String(ref.endpointUrl || '').trim();
  const mNode = url.match(/^jarvis-node:\/\/device-geo\/([^/?#]+)/i);
  if (mNode) return decodeURIComponent(mNode[1]);

  const mHttp = url.match(/\/api\/v1\/devices\/([^/?#]+)\/location-node/i);
  if (mHttp) return decodeURIComponent(mHttp[1]);

  const pKey = String(ref.providerKey || '').trim().toLowerCase();
  if (pKey.startsWith('device_geo_')) {
    const all = await listAllRegisteredDevices().catch(() => []);
    const found = all.find((d: any) => buildLocalGeoNodeKey(d.device_id) === pKey);
    if (found) return found.device_id;
    return pKey.replace(/^device_geo_/, '');
  }
  return '';
}

export async function readDeviceLocationNode(deviceId: string, forceLive = false): Promise<any> {
  await ensureDeviceLocationSchema();
  const id = String(deviceId || '').trim();
  let all = await getDeviceLocationsSummary();
  let dev = all.find((d: any) => d.device_id === id);
  if (!dev) {
    return {
      success: false,
      error: `Dispositivo "${id}" não encontrado no registro.`,
      node_key: buildLocalGeoNodeKey(id)
    };
  }

  const isFixedDevice = dev.device_type === 'tv';
  const cachedMem = realtimeGeoCache.get(id);
  const ageSeconds = dev.last_location_at
    ? Math.max(0, Math.round((Date.now() - new Date(dev.last_location_at).getTime()) / 1000))
    : null;

  // Prioriza GPS em tempo real via /ws (funciona em 4G/5G mesmo com Wi-Fi desligado)
  let liveFetched = false;
  if (!isFixedDevice && dev.online && dev.location_sharing_enabled && (forceLive || ageSeconds === null || ageSeconds > 15)) {
    const ping = await requestLiveLocationFromDevice(id, 4000).catch(() => null);
    if (ping?.ok && ping.live) {
      liveFetched = true;
      all = await getDeviceLocationsSummary();
      dev = all.find((d: any) => d.device_id === id) || dev;
    }
  }

  // Fallback opcional de distância até Casa (se HOME_LAT e HOME_LNG estiverem no .env ou system_configs)
  let distanceHomeMeters: number | null = null;
  let inHomeZone: boolean | null = null;
  let homeLat = Number(process.env.HOME_LAT || '');
  let homeLng = Number(process.env.HOME_LNG || '');
  let homeRadius = Number(process.env.HOME_RADIUS_M || '80');
  if (!Number.isFinite(homeLat) || !Number.isFinite(homeLng)) {
    try {
      const cfgRes = await pool.query(`SELECT value FROM system_configs WHERE key = 'home_geofence' LIMIT 1;`);
      if (cfgRes.rows?.[0]?.value) {
        const raw = typeof cfgRes.rows[0].value === 'string' ? JSON.parse(cfgRes.rows[0].value) : cfgRes.rows[0].value;
        if (Number.isFinite(Number(raw?.lat)) && Number.isFinite(Number(raw?.lng))) {
          homeLat = Number(raw.lat);
          homeLng = Number(raw.lng);
          if (Number.isFinite(Number(raw?.radius_m))) homeRadius = Number(raw.radius_m);
        }
      }
    } catch {}
  }

  if (dev.lat != null && dev.lng != null && Number.isFinite(homeLat) && Number.isFinite(homeLng)) {
    distanceHomeMeters = Math.round(haversineMeters(dev.lat, dev.lng, homeLat, homeLng));
    inHomeZone = distanceHomeMeters <= (Number.isFinite(homeRadius) ? homeRadius : 80);
  }

  const finalAge = dev.last_location_at
    ? Math.max(0, Math.round((Date.now() - new Date(dev.last_location_at).getTime()) / 1000))
    : null;

  return {
    success: true,
    node_key: buildLocalGeoNodeKey(id),
    execution_mode: 'in_memory_fastpath',
    trigger_priority: isFixedDevice ? 'fixed_presence' : 'realtime_gps',
    wifi_independent: !isFixedDevice,
    realtime: liveFetched || (finalAge !== null && finalAge <= 30),
    age_seconds: finalAge,
    speed_kmh: cachedMem?.speedKmh ?? null,
    movement_state: cachedMem?.movementState ?? (isFixedDevice ? 'fixo' : 'desconhecido'),
    distance_home_meters: distanceHomeMeters,
    in_home_zone: inHomeZone,
    device: dev
  };
}

export async function testDeviceGeolocationNodeDirect(ref: {
  deviceId?: string;
  providerKey?: string;
  endpointUrl?: string;
}): Promise<{ success: boolean; status: number; message?: string; error?: string; data?: any }> {
  const deviceId = await resolveDeviceIdFromGeoNodeRef(ref);
  if (!deviceId) {
    return { success: false, status: 400, error: 'Não foi possível identificar o device_id deste nó.' };
  }
  const nodeData = await readDeviceLocationNode(deviceId, true);
  if (!nodeData.success) {
    return { success: false, status: 404, error: nodeData.error || 'Dispositivo não encontrado.' };
  }
  const d = nodeData.device;
  const statusNet = d.online ? 'Online na malha /ws' : 'Offline no momento';

  if (d.device_type === 'tv' && (d.lat == null || d.lng == null)) {
    return {
      success: true,
      status: 200,
      message: `🟢 Nó interno conectado (${d.custom_name} — ${statusNet} | Dispositivo fixo sem antena GPS).`,
      data: nodeData
    };
  }

  if (d.lat != null && d.lng != null) {
    const locTxt = d.address || `${Number(d.lat).toFixed(5)}, ${Number(d.lng).toFixed(5)}`;
    const accTxt = d.accuracy != null ? ` ±${Math.round(Number(d.accuracy))}m` : '';
    const batTxt = d.battery_level != null ? ` • 🔋 ${d.battery_level}%` : '';
    const ageTxt = nodeData.realtime ? 'tempo real' : (nodeData.age_seconds != null ? `há ${nodeData.age_seconds}s` : 'salvo');
    return {
      success: true,
      status: 200,
      message: `🟢 Nó GPS Tempo Real ativo (${statusNet})! 📌 ${locTxt}${accTxt} • ${ageTxt}${batTxt} (prioridade GPS, independente de Wi-Fi).`,
      data: nodeData
    };
  }

  return {
    success: true,
    status: 200,
    message: `🟢 Nó interno conectado (${d.custom_name} — ${statusNet}). Aguardando 1º sinal GPS do aparelho (instale o APK atualizado e ative Localização → Permitir o tempo todo).`,
    data: nodeData
  };
}
