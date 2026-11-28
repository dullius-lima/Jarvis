import os from 'os';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const SENSITIVE_RX = /(^|[\\/])(\.env|\.git|node_modules|whisper-env|backups|assets[\\/]voices)([\\/]|$)|\.(pem|key|enc|sqlite|db|p12|pfx)$/i;

export async function collectVmTelemetry() {
  const cpuCores = Math.max((os.cpus() || []).length, 1);
  const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));
  const cpuLoadPercent = Math.min(100, Number(((loadAvg1m / cpuCores) * 100).toFixed(1)));
  const ramTotalMb = Math.round(os.totalmem() / 1048576);
  const ramFreeMb = Math.round(os.freemem() / 1048576);
  const ramUsedMb = Math.max(0, ramTotalMb - ramFreeMb);

  let swapTotalMb = 0, swapUsedMb = 0;
  try {
    const { stdout } = await execFileAsync('free', ['-m'], { timeout: 3000 });
    const ln = stdout.split('\n').find((l) => /^Swap:/i.test(l.trim()));
    if (ln) { const p = ln.trim().split(/\s+/); swapTotalMb = Number(p[1]) || 0; swapUsedMb = Number(p[2]) || 0; }
  } catch {}

  let diskTotalGb = 0, diskUsedGb = 0, diskFreeGb = 0, diskUsagePercent = 0;
  try {
    const { stdout } = await execFileAsync('df', ['-k', '/'], { timeout: 3000 });
    const p = stdout.trim().split('\n').pop()?.trim().split(/\s+/) || [];
    if (p.length >= 5) {
      diskTotalGb = Number(((Number(p[1]) || 0) / 1048576).toFixed(2));
      diskUsedGb = Number(((Number(p[2]) || 0) / 1048576).toFixed(2));
      diskFreeGb = Number(((Number(p[3]) || 0) / 1048576).toFixed(2));
      diskUsagePercent = Number(String(p[4] || '0').replace('%', '')) || 0;
    }
  } catch {}

  const pm2Processes: any[] = [];
  try {
    const { stdout } = await execFileAsync('pm2', ['jlist'], { timeout: 4000 });
    for (const item of JSON.parse(stdout || '[]')) {
      pm2Processes.push({ name: item?.name || 'unknown', status: item?.pm2_env?.status || 'unknown', cpu: Number(item?.monit?.cpu || 0), memoryMb: Math.round((Number(item?.monit?.memory) || 0) / 1048576) });
    }
  } catch {}

  return {
    hostname: os.hostname(), arch: os.arch(), uptimeHours: Number((os.uptime() / 3600).toFixed(1)),
    cpuCores, loadAvg1m, cpuLoadPercent, ramTotalMb, ramUsedMb, ramFreeMb, swapTotalMb, swapUsedMb,
    diskTotalGb, diskUsedGb, diskFreeGb, diskUsagePercent, pm2Processes,
    recommendedMaxNewServiceRamMb: Math.max(128, Math.round(ramFreeMb * 0.35)),
    recommendedMaxNewDiskMb: Math.max(256, Math.round(Math.max(0, diskFreeGb - 2) * 1024 * 0.35))
  };
}

export async function evaluateVmResourceBudget(estRamMb = 25, estDiskMb = 10) {
  const telemetry = await collectVmTelemetry();
  const freeDiskMb = Math.round(telemetry.diskFreeGb * 1024);
  const fits = estRamMb <= telemetry.recommendedMaxNewServiceRamMb && freeDiskMb - estDiskMb >= 2048;
  return {
    fits_vm_budget: fits, estimated_ram_mb: estRamMb, estimated_disk_mb: estDiskMb,
    available_ram_mb: telemetry.ramFreeMb, available_disk_mb: freeDiskMb,
    reason: fits ? `Aprovado na VM (${telemetry.ramFreeMb} MB RAM livres e ${telemetry.diskFreeGb} GB livres em disco).` : `Alerta: recursos próximos do limite.`,
    telemetry
  };
}

export function listProjectTreeSafe(subDir = 'src', maxFiles = 100): string[] {
  const root = process.cwd(), start = path.resolve(root, subDir);
  if (!start.startsWith(root)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    if (out.length >= maxFiles || !fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (out.length >= maxFiles) break;
      const full = path.join(d, e.name), rel = path.relative(root, full);
      if (SENSITIVE_RX.test(rel)) continue;
      if (e.isDirectory()) walk(full); else if (e.isFile()) out.push(rel);
    }
  };
  walk(start);
  return out;
}

export function readProjectFileSafe(relPath: string, maxChars = 10000) {
  const root = process.cwd(), full = path.resolve(root, String(relPath || '').trim()), rel = path.relative(root, full);
  if (!full.startsWith(root + path.sep) || SENSITIVE_RX.test(rel)) return { ok: false, path: relPath, error: 'Acesso bloqueado.' };
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return { ok: false, path: rel, error: 'Ficheiro não encontrado.' };
  const raw = fs.readFileSync(full, 'utf8');
  return { ok: true, path: rel, truncated: raw.length > maxChars, content: raw.slice(0, maxChars) };
}
