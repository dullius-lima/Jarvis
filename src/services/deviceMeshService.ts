import {
  buildDeviceNodeKey,
  generateOrSyncDeviceNode,
  removeDeviceNode,
  syncAllRegisteredDeviceNodes
} from './deviceNodeGeneratorService.js';
import {
  ensureDeviceLocationSchema,
  saveDeviceLocation,
  resolvePendingLocationRequest,
  getDeviceLocationsSummary,
  getDeviceLocationHistory,
  requestLiveLocationFromDevice,
  toggleDeviceLocationSharing,
  readDeviceLocationNode
} from './deviceLocationService.js';
import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import type { WebSocket, WebSocketServer } from 'ws';
import { verifyJwtToken, requireJwtAuth, requireDownloadAuth, timingSafeEqualStr, createRateLimiter } from '../middlewares/securityMiddleware.js';
import { resolveSensoryFrame } from './sensoryRouterService.js';
import {
  createDeviceInvite,
  pairDeviceWithCode,
  regenerateDeviceCode,
  validateAuthorizedDevice,
  listAllRegisteredDevices,
  updateRegisteredDevice,
  deleteRegisteredDevice
} from './deviceRegistryService.js';

interface DeviceSession {
  deviceId: string;
  customName: string;
  deviceType: string;
  platform: string;
  ws: WebSocket;
  connectedAt: string;
  apps: Array<{ name: string; packageName: string }>;
  capabilities: string[];
}

const connectedDevices = new Map<string, DeviceSession>();
const deviceAppsRegistry = new Map<string, Array<{ name: string; packageName: string }>>();
const pendingGalleryUploads = new Map<string, { fileName: string; imageBase64: string; receivedAt: number }>();
(globalThis as any).__jarvisDeviceSockets = connectedDevices;

function getMeshSecret(): string {
  return process.env.DEVICE_MESH_SECRET || '';
}

async function isAuthorizedDeviceOrAdmin(req: Request): Promise<boolean> {
  const internalKey = (process.env.INTERNAL_API_KEY || '').trim();
  const apiKeyHeader = String(req.headers['x-api-key'] || '').trim();
  if (internalKey && timingSafeEqualStr(apiKeyHeader, internalKey)) return true;

  const secret = getMeshSecret();
  const deviceToken = String(req.headers['x-device-token'] || '').trim();
  const hdrDevId = String(req.headers['x-device-id'] || req.body?.deviceId || '').trim();
      const hdrDevTok = String(req.headers['x-device-token'] || '').trim();
      const authDevCheck = (hdrDevId && hdrDevTok) ? await validateAuthorizedDevice(hdrDevId, hdrDevTok).catch(() => null) : null;
      const deviceId = authDevCheck ? authDevCheck.device_id : hdrDevId;
  if (secret && timingSafeEqualStr(deviceToken, secret)) return true;
  if (deviceId && deviceToken) {
    const dev = await validateAuthorizedDevice(deviceId, deviceToken).catch(() => null);
    if (dev) return true;
  }
  const authHeader = String(req.headers['authorization'] || '');
  if (authHeader.startsWith('Bearer ')) {
    if (verifyJwtToken(authHeader.slice(7).trim())) return true;
  }
  return false;
}

function findOnlineSession(target: string): DeviceSession | null {
  const norm = String(target || '').toLowerCase().trim();
  if (!norm) return null;

  const exact = connectedDevices.get(target) || connectedDevices.get(norm);
  if (exact && exact.ws.readyState === 1) return exact;

  const wantedType =
    /\b(?:pc|computador|notebook|windows|desktop)\b/.test(norm) ? 'pc' :
    /\b(?:tv|televisao|televisão|tcl)\b/.test(norm) ? 'tv' :
    /\b(?:relogio|relógio|watch)\b/.test(norm) ? 'watch' :
    /\b(?:celular|telefone|s25|galaxy|phone)\b/.test(norm) ? 'phone' : '';

  for (const sess of connectedDevices.values()) {
    if (sess.ws.readyState !== 1) continue;
    const idLow = sess.deviceId.toLowerCase();
    const nameLow = sess.customName.toLowerCase();
    if (idLow.includes(norm) || nameLow.includes(norm)) return sess;
    if (wantedType) {
      if (wantedType === 'pc' && (sess.deviceType === 'pc' || sess.platform === 'windows' || idLow.startsWith('pc_'))) return sess;
      if (wantedType === 'tv' && (sess.deviceType === 'tv' || idLow.startsWith('tv_'))) return sess;
      if (wantedType === 'watch' && (sess.deviceType === 'watch' || idLow.startsWith('watch_'))) return sess;
      if (wantedType === 'phone' && (sess.deviceType === 'phone' || (sess.platform === 'android' && !idLow.startsWith('tv_') && !idLow.startsWith('watch_')))) return sess;
    }
  }
  return null;
}

export function attachDeviceMeshWebSocket(wss: WebSocketServer) {
  wss.on('connection', (ws: WebSocket) => {
    let registeredId: string | null = null;

    ws.on('message', async (raw: Buffer | string) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        if (!text.startsWith('{')) return;
        const msg = JSON.parse(text);

        if (msg.type === 'register_device' && msg.deviceId) {
          const authDev = await validateAuthorizedDevice(String(msg.deviceId), String(msg.deviceToken || ''));
          if (!authDev) {
            ws.send(JSON.stringify({ type: 'device_auth_status', status: 'unpaired', deviceId: msg.deviceId }));
            ws.close(4001, 'Device token required or revoked');
            return;
          }
          registeredId = authDev.device_id;
          (ws as any).__deviceMeshAuthed = true;
          connectedDevices.set(registeredId, {
            deviceId: registeredId,
            customName: authDev.custom_name,
            deviceType: authDev.device_type || 'phone',
            platform: String(msg.platform || authDev.platform || 'android'),
            ws,
            connectedAt: new Date().toISOString(),
            apps: deviceAppsRegistry.get(registeredId) || [],
            capabilities: Array.isArray(msg.capabilities) ? msg.capabilities.map((c: any) => String(c)) : (authDev.device_type === 'pc' ? ['ui', 'files', 'media', 'volume', 'screen'] : authDev.device_type === 'tv' ? ['ui', 'dpad', 'media', 'volume'] : ['ui', 'camera', 'screen', 'media'])
          });
          ws.send(JSON.stringify({ type: 'device_auth_status', status: 'approved', deviceId: registeredId, customName: authDev.custom_name }));
          console.log(`📡 [DeviceMesh] Nó online: ${authDev.custom_name} (${registeredId} | ${authDev.device_type})`);
          return;
        }

        if ((msg.type === 'ui_ack' || msg.type === 'command_result') && msg.requestId) {
        if (!registeredId) return;
          resolveSensoryFrame(String(msg.requestId), String(msg.result || 'ACK:Comando executado.'));
          return;
        }

        if (msg.type === 'sensory_frame' && msg.requestId) {
        if (!registeredId) return;
          resolveSensoryFrame(
            String(msg.requestId),
            msg.imageBase64 ? String(msg.imageBase64) : null,
            Boolean(msg.blockedSensitive),
            msg.blockedReason || null
          );
          return;
        }

                if (msg.type === 'location_update' || msg.type === 'location_result') {
          if (!registeredId) return;
          const targetId = registeredId;
          const saved = await saveDeviceLocation({
            deviceId: targetId,
            lat: Number(msg.lat),
            lng: Number(msg.lng),
            accuracy: msg.accuracy != null ? Number(msg.accuracy) : null,
            speed: msg.speed != null ? Number(msg.speed) : null,
            altitude: msg.altitude != null ? Number(msg.altitude) : null,
            batteryLevel: msg.batteryLevel != null ? Number(msg.batteryLevel) : null,
            source: String(msg.source || 'gps'),
            address: msg.address ? String(msg.address) : undefined
          }).catch(() => ({ saved: false, location: undefined }));
          if (msg.requestId) {
            resolvePendingLocationRequest(String(msg.requestId), saved.location || null);
          }
          return;
        }

        if (msg.type === 'ping' && registeredId) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {}
    });

    ws.on('close', () => {
      if (registeredId && connectedDevices.get(registeredId)?.ws === ws) {
        connectedDevices.delete(registeredId);
        console.log(`📴 [DeviceMesh] Nó desconectado: ${registeredId}`);
      }
    });
  });
}

export function broadcastToOnlineDevices(payload: any): number {
  let count = 0;
  const serialized = JSON.stringify(payload);
  for (const sess of connectedDevices.values()) {
    if (sess.ws.readyState === 1) {
      try {
        sess.ws.send(serialized);
        count++;
      } catch {}
    }
  }
  return count;
}

export function sendToDeviceById(deviceId: string, payload: any): boolean {
  const session = findOnlineSession(deviceId);
  if (!session || session.ws.readyState !== 1) return false;
  try {
    session.ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function dispatchCommandToDevice(
  targetDevice: string,
  action: string,
  payload: Record<string, unknown> = {}
): { ok: boolean; message: string } {
  const session = findOnlineSession(targetDevice);
  if (!session) {
    const online = Array.from(connectedDevices.values()).map((d) => `${d.customName} (${d.deviceId})`);
    return {
      ok: false,
      message: `Dispositivo "${targetDevice}" está offline na malha. Conectados agora: ${online.length ? online.join(', ') : 'nenhum'}.`
    };
  }
  session.ws.send(JSON.stringify({ type: 'device_command', requestId: (payload as any)?.requestId || '', action, payload, timestamp: Date.now() }));
  return { ok: true, message: `Comando "${action}" enviado para ${session.customName} (${session.deviceId}).` };
}

export async function requestGalleryPhotoFromPhone(index = 0): Promise<{ ok: boolean; fileName?: string; imageBase64?: string; message: string }> {
  const requestId = `gal_${Date.now()}`;
  const sent = dispatchCommandToDevice('phone', 'get_gallery_photo', { index, requestId });
  if (!sent.ok) return { ok: false, message: sent.message };
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const found = pendingGalleryUploads.get(requestId);
    if (found) {
      pendingGalleryUploads.delete(requestId);
      return { ok: true, fileName: found.fileName, imageBase64: found.imageBase64, message: `Foto "${found.fileName}" recuperada.` };
    }
  }
  return { ok: false, message: 'Tempo esgotado aguardando foto da galeria.' };
}

export function registerDeviceMeshRoutes(app: Express, pool?: any) {
  const pairRateLimiter = createRateLimiter(10, 60 * 1000);
  app.get('/download/jarvis-pc-agent.mjs', requireDownloadAuth, (_req: Request, res: Response) => {
    const p = path.join(process.cwd(), 'scripts', 'jarvis_pc_agent.mjs');
    if (!fs.existsSync(p)) return res.status(404).send('Agente PC ainda não gerado.');
    res.setHeader('Content-Disposition', 'attachment; filename="jarvis-pc-agent.mjs"');
    return res.sendFile(p);
  });

  app.get('/download/iniciar-jarvis-pc.bat', requireDownloadAuth, (req: Request, res: Response) => {
    const bat = [
      '@echo off',
      'title JARVIS PC Windows Mesh Agent',
      'cd /d "%~dp0"',
      `if not exist jarvis-pc-agent.mjs curl -fsSL -o jarvis-pc-agent.mjs "${(process.env.SERVER_BASE_URL || 'https://163.176.111.18.sslip.io').replace(/\/+$/, '')}/download/jarvis-pc-agent.mjs?token=${encodeURIComponent(String(req.query?.token || process.env.DOWNLOAD_TOKEN || ''))}"`,
      'node jarvis-pc-agent.mjs',
      'pause'
    ].join('\r\n');
    res.setHeader('Content-Type', 'application/bat');
    res.setHeader('Content-Disposition', 'attachment; filename="iniciar-jarvis-pc.bat"');
    return res.send(bat);
  });

  
  ensureDeviceLocationSchema().catch(() => {});

  
  syncAllRegisteredDeviceNodes().catch((e: any) =>
    console.warn('⚠️ [DeviceNodeGen] Aviso na sincronização inicial:', e?.message || e)
  );

  app.post('/api/v1/devices/sync-nodes', requireJwtAuth, async (_req: Request, res: Response) => {
    try {
      const result = await syncAllRegisteredDeviceNodes();
      return res.json({ success: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao sincronizar nós dos dispositivos' });
    }
  });

  app.post('/api/v1/devices/:deviceId/generate-node', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      const list = await listAllRegisteredDevices();
      const dev = list.find((d: any) => d.device_id === id);
      if (!dev) return res.status(404).json({ success: false, error: 'Dispositivo não encontrado' });
      const node = await generateOrSyncDeviceNode(dev);
      return res.json({ success: true, node });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao gerar nó do dispositivo' });
    }
  });

  app.get('/api/v1/devices/:deviceId/location-node', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      const forceLive = String(req.query.live || '').toLowerCase() === 'true';
      const out = await readDeviceLocationNode(id, forceLive);
      return res.status(out.success ? 200 : 404).json(out);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao ler nó de localização' });
    }
  });

  app.get('/api/v1/devices/locations', requireJwtAuth, async (_req: Request, res: Response) => {
    try {
      const rawData = await getDeviceLocationsSummary();
      const data = rawData.map((d: any) => ({ ...d, node_key: buildDeviceNodeKey(d.device_id) }));
      return res.json({ success: true, data });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao buscar localizações' });
    }
  });

  app.post('/api/v1/devices/location', async (req: Request, res: Response) => {
    try {
      if (!(await isAuthorizedDeviceOrAdmin(req))) {
        return res.status(401).json({ success: false, error: 'Dispositivo não autorizado' });
      }
      const deviceId = String(req.headers['x-device-id'] || req.body?.deviceId || '').trim();
      const result = await saveDeviceLocation({
        deviceId,
        lat: Number(req.body?.lat),
        lng: Number(req.body?.lng),
        accuracy: req.body?.accuracy != null ? Number(req.body.accuracy) : null,
        speed: req.body?.speed != null ? Number(req.body.speed) : null,
        altitude: req.body?.altitude != null ? Number(req.body.altitude) : null,
        batteryLevel: req.body?.batteryLevel != null ? Number(req.body.batteryLevel) : null,
        source: String(req.body?.source || 'gps'),
        address: req.body?.address ? String(req.body.address) : undefined
      });
      if (req.body?.requestId) {
        resolvePendingLocationRequest(String(req.body.requestId), result.location || null);
      }
      return res.json({ success: result.saved, ...result });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao salvar localização' });
    }
  });

  app.post('/api/v1/devices/:deviceId/locate', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      const out = await requestLiveLocationFromDevice(id, 8000);
      return res.status(out.ok ? 200 : 404).json({ success: out.ok, ...out });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao localizar dispositivo' });
    }
  });

  app.get('/api/v1/devices/:deviceId/locations/history', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      const limit = Number(req.query.limit || 40);
      const rows = await getDeviceLocationHistory(id, limit);
      return res.json({ success: true, data: rows });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao buscar histórico' });
    }
  });

  app.patch('/api/v1/devices/:deviceId/location-sharing', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      const ok = await toggleDeviceLocationSharing(id, Boolean(req.body?.enabled));
      return res.json({ success: ok });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao atualizar privacidade' });
    }
  });

  app.get('/api/v1/devices', requireJwtAuth, async (_req: Request, res: Response) => {
    try {
      const list = await listAllRegisteredDevices();
      const enriched = list.map((d) => ({
        ...d,
        online: connectedDevices.has(d.device_id) && connectedDevices.get(d.device_id)?.ws.readyState === 1,
        appsCount: (deviceAppsRegistry.get(d.device_id) || []).length
      }));
      return res.json({ success: true, data: enriched });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao listar dispositivos' });
    }
  });

  app.post('/api/v1/devices/create-invite', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const { custom_name, device_type, owner_profile, is_primary } = req.body || {};
      if (!custom_name || !String(custom_name).trim()) return res.status(400).json({ success: false, error: 'Informe um nome para o dispositivo.' });
      const created = await createDeviceInvite({ custom_name, device_type, owner_profile, is_primary });
      if (created?.device_id) await generateOrSyncDeviceNode(created).catch(() => {});
      return res.json({ success: true, data: created });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao gerar código de acesso' });
    }
  });

  app.post('/api/v1/devices/pair', pairRateLimiter, async (req: Request, res: Response) => {
    try {
      const { pairingCode, hardwareId, platform, deviceType, modelInfo } = req.body || {};
      const ipAddress = req.ip || req.socket.remoteAddress || '';
      const paired = await pairDeviceWithCode({ pairingCode, hardwareId, platform, deviceType, modelInfo, ipAddress });
      if (!paired) return res.status(401).json({ success: false, error: 'Código de acesso inválido ou revogado.' });
      await generateOrSyncDeviceNode(paired).catch(() => {});
      return res.json({ success: true, deviceId: paired.device_id, deviceToken: paired.device_token, customName: paired.custom_name, ownerProfile: paired.owner_profile, isPrimary: paired.is_primary });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao vincular dispositivo' });
    }
  });

  app.post('/api/v1/devices/:deviceId/regenerate-code', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      if (connectedDevices.has(id)) { try { connectedDevices.get(id)?.ws.close(4003, 'Token regenerated'); } catch {} connectedDevices.delete(id); }
      const updated = await regenerateDeviceCode(id);
      if (!updated) return res.status(404).json({ success: false, error: 'Dispositivo não encontrado' });
      await generateOrSyncDeviceNode(updated).catch(() => {});
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao gerar novo código' });
    }
  });

  app.put('/api/v1/devices/:deviceId', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      const updated = await updateRegisteredDevice(id, req.body || {});
      if (!updated) return res.status(404).json({ success: false, error: 'Dispositivo não encontrado' });
      await generateOrSyncDeviceNode(updated).catch(() => {});
      if (updated.status !== 'approved' && connectedDevices.has(id)) { try { connectedDevices.get(id)?.ws.close(4003, 'Device revoked'); } catch {} connectedDevices.delete(id); }
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao atualizar dispositivo' });
    }
  });

  app.delete('/api/v1/devices/:deviceId', requireJwtAuth, async (req: Request, res: Response) => {
    try {
      const id = decodeURIComponent(req.params.deviceId);
      if (connectedDevices.has(id)) { try { connectedDevices.get(id)?.ws.close(4003, 'Device deleted'); } catch {} connectedDevices.delete(id); }
      await deleteRegisteredDevice(id);
      await removeDeviceNode(id).catch(() => {});
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao excluir dispositivo' });
    }
  });

  app.get('/api/v1/device/chat-history', async (req: Request, res: Response) => {
    if (!(await isAuthorizedDeviceOrAdmin(req))) return res.status(401).json({ success: false, error: 'Não autorizado' });
    try {
      const sessionId = String(req.query.sessionId || 'sess_main_admin').trim();
      const limit = Math.min(Math.max(Number(req.query.limit || 40), 5), 100);
      const dbPool = pool || (await import('../config/database.js')).pool;
      const r = await dbPool.query(
        `SELECT id, role, content, TO_CHAR(created_at AT TIME ZONE 'America/Campo_Grande', 'YYYY-MM-DD\"T\"HH24:MI:SS-04:00') AS created_at FROM jarvis_chat_memory WHERE session_id = $1 ORDER BY id DESC LIMIT $2;`,
        [sessionId, limit]
      );
      return res.json({ success: true, data: [...r.rows].reverse() });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao carregar histórico' });
    }
  });

  app.post('/api/v1/device/proactive-alert', async (req: Request, res: Response) => {
    if (!(await isAuthorizedDeviceOrAdmin(req))) return res.status(401).json({ success: false, error: 'Não autorizado' });
    try {
      const { title, message, text, source, sessionId } = req.body || {};
      const msg = String(message || text || '').trim();
      if (!msg) return res.status(400).json({ success: false, error: 'Mensagem vazia' });
      const { deliverToJarvisChat } = await import('./proactiveChatService.js');
      const out = await deliverToJarvisChat(msg, { title, source, sessionId });
      return res.json({ success: true, ...out });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao enviar alerta' });
    }
  });

  app.get('/api/v1/device/mesh-status', async (req: Request, res: Response) => {
    if (!(await isAuthorizedDeviceOrAdmin(req))) return res.status(401).json({ success: false, error: 'Não autorizado' });
    const list = Array.from(connectedDevices.values()).map((d) => ({ deviceId: d.deviceId, customName: d.customName, deviceType: d.deviceType, platform: d.platform, connectedAt: d.connectedAt, appsCount: d.apps.length, capabilities: d.capabilities || [] }));
    return res.json({ success: true, devices: list });
  });

  app.post('/api/v1/device/dispatch', async (req: Request, res: Response) => {
    if (!(await isAuthorizedDeviceOrAdmin(req))) return res.status(401).json({ success: false, error: 'Não autorizado' });
    const { targetDevice, action, payload } = req.body || {};
    if (!targetDevice || !action) return res.status(400).json({ success: false, error: 'Informe targetDevice e action.' });
    const result = dispatchCommandToDevice(String(targetDevice), String(action), payload || {});
    return res.status(result.ok ? 200 : 404).json(result);
  });

  app.post('/api/v1/device/gallery-upload', async (req: Request, res: Response) => {
    if (!(await isAuthorizedDeviceOrAdmin(req))) return res.status(401).json({ success: false, error: 'Não autorizado' });
    const { requestId, fileName, imageBase64 } = req.body || {};
    if (!requestId || !imageBase64) return res.status(400).json({ success: false });
    pendingGalleryUploads.set(String(requestId), { fileName: String(fileName || 'foto.jpg'), imageBase64: String(imageBase64), receivedAt: Date.now() });
    return res.json({ success: true });
  });

  app.post('/api/v1/device/sync-context', async (req: Request, res: Response) => {
    if (!(await isAuthorizedDeviceOrAdmin(req))) return res.status(401).json({ success: false, error: 'Não autorizado' });
    try {
      const { deviceId = 'galaxy_s25', apps = [], contacts = [], usagePatterns = [] } = req.body || {};
      if (dbPool && Array.isArray(usagePatterns) && usagePatterns.length > 0) {
        const uKey = `device_usage:${String(deviceId)}`;
        await dbPool.query(
          `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
           VALUES ('device_usage_patterns', $1, $2::jsonb, $3, 'LEARNED')
           ON CONFLICT (event_id) DO UPDATE SET document_data = EXCLUDED.document_data, created_at = NOW();`,
          [uKey, JSON.stringify({ deviceId, usagePatterns, appsCount: apps.length, updatedAt: new Date().toISOString() }), String(deviceId)]
        ).catch(() => {});
      }
      if (Array.isArray(apps) && apps.length > 0) deviceAppsRegistry.set(String(deviceId), apps);
      const dbPool = pool || (await import('../config/database.js')).pool;
      let savedContacts = 0;
      if (dbPool && Array.isArray(contacts) && contacts.length > 0) {
        const seen = new Set<string>(), nomes: string[] = [], telefones: string[] = [], apelidos: string[] = [];
        for (const c of contacts) {
          if (!c?.name || !c?.phone) continue;
          const rawName = String(c.name).trim(), cleanPhone = String(c.phone).replace(/[^0-9+]/g, '');
          if (!rawName || cleanPhone.length < 8) continue;
          let key = rawName.toLowerCase();
          if (seen.has(key)) key = `${key} (${cleanPhone.slice(-4)})`;
          if (seen.has(key)) continue;
          seen.add(key); nomes.push(key); telefones.push(cleanPhone); apelidos.push(rawName);
        }
        if (nomes.length > 0) {
          await dbPool.query(`INSERT INTO contatos_agenda (nome, telefone, apelidos) SELECT u.nome, u.telefone, ARRAY[u.apelido] FROM UNNEST($1::text[], $2::text[], $3::text[]) AS u(nome, telefone, apelido) ON CONFLICT (nome) DO UPDATE SET telefone = EXCLUDED.telefone`, [nomes, telefones, apelidos]);
          savedContacts = nomes.length;
        }
      }
      return res.json({ success: true, deviceId, appsCount: apps.length, savedContacts });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro na sincronia' });
    }
  });
}
