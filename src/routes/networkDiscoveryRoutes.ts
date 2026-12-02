import { runCameraAndVisionAudit } from '../services/agents/cameraAuditProbe.js';
import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  discoverAllNetworkNodes,
  connectOrUpdateDeviceNode,
  migrateSubnetPrefix
} from '../services/networkNodeDiscoveryService.js';
import * as dbMod from '../config/database.js';

const pool: any = (dbMod as any).pool || (dbMod as any).default;
const router = Router();
const CONFIG_FILE = path.resolve(process.cwd(), 'scripts', 'perimeter_config.json');
const HA_URL = 'http://127.0.0.1:8123';
const HA_TOKEN = process.env.HOME_ASSISTANT_TOKEN || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiI0OTg4YjcwNGMyMjc0ODAyYTQ4YmY0NjZmZDMwMGEyMCIsImlhdCI6MTc5Mzc1NzExNCwiZXhwIjoyMTA5MTE3MTE0fQ.mMgpXsFNit0Y4BSt10DNFM2q0lXazssVAkN8mlUGFtQ';

const DEFAULT_LIMITS: Record<string, any> = {
  cam1: {
    key: 'cam1',
    label: 'Câmera 1 (Rua / Calçada)',
    entity_id: 'camera.camera_1_sala_substream',
    fallback_ids: ['camera.camera_1_sala_substream', 'camera.camera_1_sala_mainstream'],
    enabled: true,
    conf: 0.50,
    zones: [
      { name: 'Limite 1 (Calçada Inferior)', enabled: true, points: [[0.22, 0.52], [0.48, 0.52], [0.72, 0.98], [0.22, 0.98]] },
      { name: 'Limite 2 (Calçada Superior)', enabled: true, points: [[0.02, 0.28], [0.35, 0.28], [0.55, 0.49], [0.02, 0.49]] }
    ]
  },
  cam2: {
    key: 'cam2',
    label: 'Câmera 2 (Portão)',
    entity_id: 'camera.camera_2_mainstream',
    fallback_ids: ['camera.camera_2_mainstream', 'camera.camera_2_substream'],
    enabled: true,
    conf: 0.50,
    zones: [
      { name: 'Limite 1 (Portão / Pátio)', enabled: true, points: [[0.02, 0.26], [0.98, 0.26], [0.98, 0.98], [0.02, 0.98]] },
      { name: 'Limite 2 (Área Superior)', enabled: false, points: [[0.02, 0.02], [0.98, 0.02], [0.98, 0.25], [0.02, 0.25]] }
    ]
  },
  cam3: {
    key: 'cam3',
    label: 'Câmera 3 (Varanda Lateral)',
    entity_id: 'camera.camera_3_mainstream',
    fallback_ids: ['camera.camera_3_mainstream', 'camera.camera_3_substream'],
    enabled: true,
    conf: 0.50,
    zones: [
      { name: 'Limite 1 (Garagem)', enabled: true, points: [[0.04, 0.50], [0.96, 0.50], [0.96, 0.98], [0.04, 0.98]] },
      { name: 'Limite 2 (Corredor Lateral)', enabled: true, points: [[0.42, 0.06], [0.78, 0.06], [0.78, 0.49], [0.42, 0.49]] }
    ]
  }
};

function normalizeCameraEntry(key: string, raw: any) {
  if (!DEFAULT_LIMITS[key] && raw && typeof raw === 'object') {
    return {
      key,
      label: raw.label || key.toUpperCase(),
      entity_id: raw.entity_id || '',
      fallback_ids: Array.isArray(raw.fallback_ids) ? raw.fallback_ids : [raw.entity_id].filter(Boolean),
      enabled: raw.enabled !== false,
      auto_watch: raw.auto_watch !== false,
      conf: typeof raw.conf === 'number' ? raw.conf : 0.50,
      zones: Array.isArray(raw.zones) && raw.zones.length ? raw.zones : [
        { name: 'Limite 1 (Área Monitorada)', enabled: true, points: [[0.05, 0.25], [0.95, 0.25], [0.95, 0.95], [0.05, 0.95]] },
        { name: 'Limite 2 (Secundário)', enabled: false, points: [[0.05, 0.05], [0.95, 0.05], [0.95, 0.24], [0.05, 0.24]] }
      ]
    };
  }
  const base = JSON.parse(JSON.stringify(DEFAULT_LIMITS[key]));
  if (!raw || typeof raw !== 'object') return base;
  if (typeof raw.enabled === 'boolean') base.enabled = raw.enabled;
  if (typeof raw.conf === 'number') base.conf = Math.min(0.95, Math.max(0.25, raw.conf));
  if (Array.isArray(raw.zones)) {
    for (let i = 0; i < Math.min(2, raw.zones.length); i++) {
      const z = raw.zones[i];
      if (!z || typeof z !== 'object') continue;
      if (typeof z.name === 'string' && z.name.trim()) base.zones[i].name = z.name.trim();
      if (typeof z.enabled === 'boolean') base.zones[i].enabled = z.enabled;
      if (Array.isArray(z.points) && z.points.length === 4) {
        base.zones[i].points = z.points.map((pt: any) => [
          Math.min(1, Math.max(0, Number(Number(pt[0]).toFixed(3)))),
          Math.min(1, Math.max(0, Number(Number(pt[1]).toFixed(3))))
        ]);
      }
    }
  } else if (Array.isArray(raw.points) && raw.points.length === 4) {
    base.zones[0].points = raw.points.map((pt: any) => [
      Math.min(1, Math.max(0, Number(Number(pt[0]).toFixed(3)))),
      Math.min(1, Math.max(0, Number(Number(pt[1]).toFixed(3))))
    ]);
  }
  return base;
}

function readLimitsConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      const out: Record<string, any> = {};
      for (const k of Array.from(new Set([...Object.keys(DEFAULT_LIMITS), ...Object.keys(parsed || {})]))) {
        out[k] = normalizeCameraEntry(k, parsed[k]);
      }
      return out;
    }
  } catch {}
  return JSON.parse(JSON.stringify(DEFAULT_LIMITS));
}

function writeLimitsConfig(cfg: any) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
}

router.get('/scan', async (req: Request, res: Response) => {
  try {
    const forwarded = req.headers['x-forwarded-for'];
    const callerIp = Array.isArray(forwarded) ? forwarded[0] : (forwarded || req.socket.remoteAddress || '');
    const customSubnet = typeof req.query.subnet === 'string' ? req.query.subnet.trim() : undefined;
    const data = await discoverAllNetworkNodes(callerIp, customSubnet || undefined);
    return res.status(200).json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Falha ao escanear rede' });
  }
});

router.post('/connect', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    if (!body.name || !body.endpointUrl) {
      return res.status(400).json({ success: false, error: 'Nome e Endpoint/IP são obrigatórios.' });
    }
    const saved = await connectOrUpdateDeviceNode(body);
    return res.status(200).json({ success: true, message: `Nó "${body.name}" conectado e salvo!`, data: saved });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao conectar nó' });
  }
});

router.post('/migrate-subnet', async (req: Request, res: Response) => {
  try {
    const { oldPrefix, newPrefix } = req.body || {};
    if (!oldPrefix || !newPrefix) {
      return res.status(400).json({ success: false, error: 'Informe o prefixo antigo e o novo.' });
    }
    const count = await migrateSubnetPrefix(String(oldPrefix), String(newPrefix));
    return res.status(200).json({ success: true, message: `${count} nó(s) migrado(s) para ${newPrefix}.x!` });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro na migração de sub-rede' });
  }
});

async function syncDynamicCamerasFromHA(cfg: Record<string, any>) {
  try {
    const r = await fetch(`${HA_URL}/api/states`, { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: AbortSignal.timeout(3000) });
    if (!r.ok) return cfg;
    const states: any[] = await r.json();
    const known = new Set<string>();
    Object.values(cfg).forEach((e: any) => { if (e?.entity_id) known.add(e.entity_id); (e?.fallback_ids || []).forEach((id: string) => known.add(id)); });
    const buckets = new Map<string, string[]>();
    for (const s of states) {
      const eid = String(s?.entity_id || '');
      if (!eid.startsWith('camera.') || known.has(eid)) continue;
      const slug = eid.replace(/^camera\./, '').replace(/_(mainstream|substream)$/i, '');
      if (!buckets.has(slug)) buckets.set(slug, []);
      buckets.get(slug)!.push(eid);
    }
    let changed = false, idx = Object.keys(cfg).length + 1;
    for (const [slug, eids] of buckets.entries()) {
      const sorted = eids.sort((a, b) => (a.endsWith('_mainstream') ? -1 : b.endsWith('_mainstream') ? 1 : 0));
      const key = `cam${idx++}`;
      const st = states.find((s) => s.entity_id === sorted[0]);
      cfg[key] = { key, label: st?.attributes?.friendly_name || `Câmera ${idx - 1} (${slug})`, entity_id: sorted[0], fallback_ids: sorted, enabled: true, auto_watch: true, conf: 0.50, zones: [{ name: 'Limite 1 (Área Monitorada)', enabled: true, points: [[0.05, 0.25], [0.95, 0.25], [0.95, 0.95], [0.05, 0.95]] }, { name: 'Limite 2 (Secundário)', enabled: false, points: [[0.05, 0.05], [0.95, 0.05], [0.95, 0.24], [0.05, 0.24]] }] };
      changed = true;
    }
    if (changed) {
      writeLimitsConfig(cfg);
      await fetch('http://127.0.0.1:8765/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg), signal: AbortSignal.timeout(2500) }).catch(() => {});
    }
  } catch {}
  return cfg;
}

router.get('/camera-health', async (_req: Request, res: Response) => {
  try {
    const audit = await runCameraAndVisionAudit();
    return res.status(200).json({ success: true, data: audit });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao verificar saúde das câmaras' });
  }
});

router.get('/camera-limits', async (_req: Request, res: Response) => {
  try {
    const cfg = await syncDynamicCamerasFromHA(readLimitsConfig());
    return res.status(200).json({ success: true, data: cfg });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao ler limites' });
  }
});

router.post('/camera-limits', async (req: Request, res: Response) => {
  try {
    const incoming = req.body || {};
    const current = readLimitsConfig();
    for (const key of Object.keys(current)) {
      if (incoming[key]) {
        current[key] = normalizeCameraEntry(key, incoming[key]);
      }
    }
    writeLimitsConfig(current);

    await fetch('http://127.0.0.1:8765/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(current),
      signal: AbortSignal.timeout(3000)
    }).catch(() => {});

    return res.status(200).json({ success: true, message: 'Limites (Área 1 e Área 2) salvos e aplicados!', data: current });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao salvar limites' });
  }
});

router.get('/camera-preview/:camKey', async (req: Request, res: Response) => {
  try {
    const cfg = readLimitsConfig();
    const cam = cfg[req.params.camKey] || cfg.cam1;
    const ids: string[] = cam.fallback_ids || [cam.entity_id];

    for (const eid of ids) {
      try {
        const r = await fetch(`${HA_URL}/api/camera_proxy/${eid}`, {
          headers: { Authorization: `Bearer ${HA_TOKEN}` },
          signal: AbortSignal.timeout(10000)
        });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 2000) {
            return res.status(200).json({
              success: true,
              entityId: eid,
              imageDataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`
            });
          }
        }
      } catch {}
    }
    return res.status(502).json({ success: false, error: 'Câmera não respondeu ao snapshot do Home Assistant.' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao capturar preview' });
  }
});

router.post('/camera-test/:camKey', async (req: Request, res: Response) => {
  try {
    const camKey = req.params.camKey || 'cam1';
    const r = await fetch(`http://127.0.0.1:8765/check?cam=${encodeURIComponent(camKey)}&frames=1`, {
      signal: AbortSignal.timeout(10000)
    });
    const data = await r.json();
    return res.status(200).json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Serviço perimeter_guard indisponível' });
  }
});


router.post('/speak', async (req: Request, res: Response) => {
    try {
      const _haUrl = (process.env.HOME_ASSISTANT_URL || 'http://127.0.0.1:8123').replace(/\/$/, '');
      const _haTok = (process.env.HOME_ASSISTANT_TOKEN || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiI0OTg4YjcwNGMyMjc0ODAyYTQ4YmY0NjZmZDMwMGEyMCIsImlhdCI6MTc5Mzc1NzExNCwiZXhwIjoyMTA5MTE3MTE0fQ.mMgpXsFNit0Y4BSt10DNFM2q0lXazssVAkN8mlUGFtQ').replace(/^Bearer\s+/i, '').trim();
      const _b = req.body || {};
      if (_b.entity_id && _b.message) {
        const _alexaRes = await fetch(`${_haUrl}/api/services/notify/alexa_media`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${_haTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: String(_b.message),
            target: [String(_b.entity_id)],
            data: { type: 'tts' }
          }),
          signal: AbortSignal.timeout(8000)
        });
        if (_alexaRes.ok) {
          return res.json({ success: true, provider: 'alexa_media', entity_id: _b.entity_id, message: 'Mensagem enviada para a Alexa.' });
        }
      }
    } catch (_e) {}

  try {
    const { entityId, message } = req.body || {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ success: false, error: 'Digite a mensagem para falar.' });
    }
    const text = String(message).trim();
    const statesRes = await fetch(`${HA_URL}/api/states`, {
      headers: { Authorization: `Bearer ${HA_TOKEN}` },
      signal: AbortSignal.timeout(6000)
    });
    const states: any[] = statesRes.ok ? await statesRes.json() : [];
    const players = states.filter((st) => st.entity_id.startsWith('media_player.') && st.state !== 'unavailable');
    const targets = entityId && entityId !== 'all'
      ? players.filter((pl) => pl.entity_id === entityId)
      : players;

    if (targets.length === 0) {
      return res.status(404).json({ success: false, error: 'Nenhum alto-falante Alexa/Google disponível no Home Assistant.' });
    }

    const servicesRes = await fetch(`${HA_URL}/api/services`, {
      headers: { Authorization: `Bearer ${HA_TOKEN}` },
      signal: AbortSignal.timeout(6000)
    });
    const servicesList: any[] = servicesRes.ok ? await servicesRes.json() : [];
    const hasAlexaNotify = servicesList.some((d) => d.domain === 'notify' && d.services?.alexa_media);
    const ttsDomain = servicesList.find((d) => d.domain === 'tts')?.services || {};
    const ttsService = ttsDomain.google_translate_say ? 'google_translate_say' : (ttsDomain.cloud_say ? 'cloud_say' : Object.keys(ttsDomain)[0]);

    const falados: string[] = [];
    for (const pl of targets) {
      const eid = pl.entity_id;
      const isAlexa = /alexa|echo|dot|pop|show/i.test(`${eid} ${pl.attributes?.friendly_name || ''}`);
      let ok = false;

      if (isAlexa && hasAlexaNotify) {
        const r = await fetch(`${HA_URL}/api/services/notify/alexa_media`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${HA_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, target: eid, data: { type: 'tts' } }),
          signal: AbortSignal.timeout(8000)
        });
        ok = r.ok;
      } else if (ttsService) {
        const r = await fetch(`${HA_URL}/api/services/tts/${ttsService}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${HA_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ entity_id: eid, message: text, language: 'pt-BR' }),
          signal: AbortSignal.timeout(8000)
        });
        ok = r.ok;
      }
      if (ok) falados.push(pl.attributes?.friendly_name || eid);
    }

    return res.status(200).json({
      success: falados.length > 0,
      message: falados.length > 0 ? `🔊 Anunciado em: ${falados.join(', ')}` : 'Não foi possível enviar TTS (verifique integração Alexa Media Player ou Google Cast no HA).'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao enviar voz' });
  }
});

router.delete('/:key', async (req: Request, res: Response) => {
  try {
    await pool.query('DELETE FROM external_connectors WHERE provider_key = $1;', [req.params.key]);
    return res.status(200).json({ success: true, message: 'Nó desconectado.' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao remover nó' });
  }
});

export default router;
