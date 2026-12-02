import fs from 'fs';
import path from 'path';
import { pool } from '../../config/database.js';

const HA_URL = 'http://127.0.0.1:8123';

function getHaToken(): string {
  if (process.env.HOME_ASSISTANT_TOKEN) return process.env.HOME_ASSISTANT_TOKEN;
  if (process.env.HA_TOKEN) return process.env.HA_TOKEN;
  try {
    const envTxt = fs.readFileSync(path.resolve(process.cwd(), '.env'), 'utf8');
    const m = envTxt.match(/^(?:HOME_ASSISTANT_TOKEN|HA_TOKEN|HASS_TOKEN)=(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  } catch {}
  return 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiI0OTg4YjcwNGMyMjc0ODAyYTQ4YmY0NjZmZDMwMGEyMCIsImlhdCI6MTc5Mzc1NzExNCwiZXhwIjoyMTA5MTE3MTE0fQ.mMgpXsFNit0Y4BSt10DNFM2q0lXazssVAkN8mlUGFtQ';
}

export async function runCameraAndVisionAudit() {
  const haToken = getHaToken();
  const haCameras: any[] = [];
  let haReachable = false;

  try {
    const stRes = await fetch(`${HA_URL}/api/states`, {
      headers: { Authorization: `Bearer ${haToken}` },
      signal: AbortSignal.timeout(5000)
    });
    if (stRes.ok) {
      haReachable = true;
      const states: any[] = await stRes.json();
      const camStates = states.filter((s) => String(s?.entity_id || '').startsWith('camera.'));
      for (const c of camStates) {
        const eid = c.entity_id;
        let httpStatus = 0;
        let bytes = 0;
        let errorMsg = '';
        try {
          const snap = await fetch(`${HA_URL}/api/camera_proxy/${eid}`, {
            headers: { Authorization: `Bearer ${haToken}` },
            signal: AbortSignal.timeout(6500)
          });
          httpStatus = snap.status;
          if (snap.ok) {
            const buf = Buffer.from(await snap.arrayBuffer());
            bytes = buf.length;
          } else {
            errorMsg = `HTTP ${snap.status}`;
          }
        } catch (e: any) {
          errorMsg = e?.name === 'TimeoutError' ? 'Timeout (>6.5s sem resposta da câmara)' : (e?.message || 'Falha de ligação');
        }
        haCameras.push({
          entity_id: eid,
          friendly_name: c.attributes?.friendly_name || eid,
          ha_state: c.state,
          stream_ok: httpStatus === 200 && bytes > 2000,
          http_status: httpStatus,
          frame_bytes: bytes,
          error: errorMsg || null
        });
      }
    }
  } catch (e: any) {
    haReachable = false;
  }

  let perimeterStatus: any = { reachable: false };
  try {
    const cfgRes = await fetch('http://127.0.0.1:8765/config', { signal: AbortSignal.timeout(3000) });
    if (cfgRes.ok) {
      const cfgJson: any = await cfgRes.json();
      perimeterStatus = { reachable: true, cameras: cfgJson.data || {} };
    }
  } catch (e: any) {
    perimeterStatus = { reachable: false, error: e?.message || 'Porta 8765 indisponível' };
  }

  let perimeterErrorTail = '';
  try {
    const logPath = path.join(process.env.HOME || '/home/ubuntu', '.pm2', 'logs', 'jarvis-perimeter-error.log');
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
      perimeterErrorTail = lines.slice(-15).join('\n');
    }
  } catch {}

  const visionDb = await pool
    .query(`SELECT COUNT(*)::int AS total_events FROM access_events;`)
    .then((r) => r.rows[0])
    .catch(() => ({ total_events: 0 }));

  return {
    ha_reachable: haReachable,
    cameras_tested: haCameras,
    perimeter_service: perimeterStatus,
    perimeter_recent_errors: perimeterErrorTail || 'Sem erros recentes no log',
    vision_memory_stats: visionDb
  };
}
