import * as dbMod from '../config/database.js';
import { listAllRegisteredDevices, type RegisteredDevice } from './deviceRegistryService.js';

const pool: any = (dbMod as any).pool || (dbMod as any).default;

export interface GeneratedDeviceNode {
  provider_key: string;
  device_id: string;
  name: string;
  category: string;
  icon: string;
  is_enabled: boolean;
  endpoint_url: string;
}

function sanitizeKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 95);
}

export function buildDeviceNodeKey(deviceId: string): string {
  return `device_geo_${sanitizeKey(deviceId)}`;
}

function resolveDeviceIcon(deviceType = ''): string {
  const t = String(deviceType || '').toLowerCase();
  if (t === 'watch') return '⌚';
  if (t === 'pc') return '💻';
  if (t === 'tv') return '📺';
  if (t === 'tablet') return '📟';
  return '📱';
}

/**
 * Gera ou atualiza um Nó nativo em external_connectors para um dispositivo cadastrado.
 * Não cria nem altera nenhum agente em ai_agents.
 */
export async function generateOrSyncDeviceNode(
  device: Partial<RegisteredDevice> & { device_id: string }
): Promise<GeneratedDeviceNode | null> {
  const deviceId = String(device?.device_id || '').trim();
  if (!deviceId) return null;

  const providerKey = buildDeviceNodeKey(deviceId);
  const customName = String(device.custom_name || deviceId).trim();
  const deviceType = String(device.device_type || 'phone').trim();
  const ownerProfile = String(device.owner_profile || 'Matheus-Admin').trim();
  const platform = String(device.platform || 'android').trim();
  const icon = resolveDeviceIcon(deviceType);
  const isEnabled = String(device.status || 'approved') === 'approved';
  const encodedId = encodeURIComponent(deviceId);

  const endpointUrl = `jarvis-node://device-geo/${encodedId}`;
  const liveLocateUrl = `jarvis-node://device-geo/${encodedId}?live=true`;
  const historyUrl = `jarvis-node://device-geo/${encodedId}/history`;

  const nodeName = `📍 ${customName}`;
  const category = 'Localização em Tempo Real';
  const description =
    `Nó de geolocalização em tempo real do dispositivo "${customName}" ` +
    `(ID: ${deviceId} | Tipo: ${deviceType} | Perfil: ${ownerProfile}). ` +
    `Retorna coordenadas GPS, endereço, precisão, bateria e status online com baixa latência direta da malha JARVIS.`;

  const config = {
    tool_type: 'device_geolocation_node',
    source: 'jarvis_device_registry',
    auto_generated: true,
    trigger_priority: deviceType === 'tv' ? 'fixed_presence' : 'realtime_gps',
    wifi_independent: deviceType !== 'tv',
    http_method: 'GET',
    endpoint_url: endpointUrl,
    live_locate_url: liveLocateUrl,
    history_url: historyUrl,
    device_id: deviceId,
    device_name: customName,
    device_type: deviceType,
    platform,
    owner_profile: ownerProfile,
    ip: device.ip_address || ''
  };

  await pool.query(
    `INSERT INTO external_connectors (provider_key, name, category, icon, description, config, is_enabled, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
     ON CONFLICT (provider_key) DO UPDATE SET
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       icon = EXCLUDED.icon,
       description = EXCLUDED.description,
       config = EXCLUDED.config,
       is_enabled = EXCLUDED.is_enabled,
       updated_at = NOW();`,
    [providerKey, nodeName, category, icon, description, JSON.stringify(config), isEnabled]
  );

  return {
    provider_key: providerKey,
    device_id: deviceId,
    name: nodeName,
    category,
    icon,
    is_enabled: isEnabled,
    endpoint_url: endpointUrl
  };
}

/**
 * Remove o nó de geolocalização quando o dispositivo é excluído do registro.
 */
export async function removeDeviceNode(deviceId: string): Promise<boolean> {
  const providerKey = buildDeviceNodeKey(deviceId);
  const res = await pool.query(`DELETE FROM external_connectors WHERE provider_key = $1;`, [providerKey]);
  return (res.rowCount || 0) > 0;
}

/**
 * Gera/sincroniza automaticamente um nó para CADA dispositivo cadastrado em jarvis_devices
 * e limpa nós órfãos de dispositivos já excluídos.
 */
export async function syncAllRegisteredDeviceNodes(): Promise<{
  totalDevices: number;
  synced: GeneratedDeviceNode[];
  removedOrphans: number;
}> {
  const devices = await listAllRegisteredDevices();
  const synced: GeneratedDeviceNode[] = [];
  const validKeys = new Set<string>();

  for (const dev of devices) {
    const node = await generateOrSyncDeviceNode(dev);
    if (node) {
      synced.push(node);
      validKeys.add(node.provider_key);
    }
  }

  let removedOrphans = 0;
  try {
    const existingRes = await pool.query(
      `SELECT provider_key FROM external_connectors WHERE provider_key LIKE 'device_geo_%';`
    );
    for (const row of existingRes.rows || []) {
      if (!validKeys.has(row.provider_key)) {
        await pool.query(`DELETE FROM external_connectors WHERE provider_key = $1;`, [row.provider_key]);
        removedOrphans++;
      }
    }
  } catch {}

  console.log(`🧩 [DeviceNodeGen] ${synced.length} nó(s) de dispositivos sincronizados (${removedOrphans} órfão(s) removido(s)).`);
  return { totalDevices: devices.length, synced, removedOrphans };
}
