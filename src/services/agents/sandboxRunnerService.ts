import { Worker } from 'worker_threads';
import fs from 'fs';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
let isSandboxBusy = false;
let lastSandboxRun: { at: string; passed: boolean; stage?: string; duration_ms?: number } | null = null;
export function getSandboxStatus() { return { busy: isSandboxBusy, lastRun: lastSandboxRun }; }

export interface FilePatch {
  path: string;
  action: 'write' | 'replace';
  content?: string;
  search?: string;
  replace?: string;
}

export interface SmokeTestItem {
  method?: 'GET' | 'POST';
  path: string;
  body?: Record<string, any>;
  expectedStatus?: number;
}

export function validateSafeSrcPatches(patches: FilePatch[]): { valid: boolean; error?: string } {
  if (!Array.isArray(patches) || patches.length === 0) {
    return { valid: false, error: 'Nenhum patch de arquivo informado.' };
  }
  for (const p of patches) {
    const clean = String(p?.path || '').trim().replace(/\\/g, '/');
    if (!clean.startsWith('src/') || clean.includes('..') || /\.env|\.key|\.pem/i.test(clean)) {
      return { valid: false, error: `Caminho bloqueado pela política de sandbox: "${clean}". Apenas arquivos dentro de src/ são permitidos.` };
    }
    if (p.action === 'replace' && (!p.search || typeof p.replace !== 'string')) {
      return { valid: false, error: `Patch "replace" inválido em "${clean}": campos search e replace são obrigatórios.` };
    }
    if (p.action === 'write' && typeof p.content !== 'string') {
      return { valid: false, error: `Patch "write" inválido em "${clean}": campo content obrigatório.` };
    }
  }
  return { valid: true };
}

export async function runIsolatedScriptSandbox(code: string, payload: any = { test: true }) {
  if (/process|child_process|fs\b|require\s*\(|import\s*\(|globalThis|Worker|eval\b|Function\b/.test(code)) {
    return { success: false, sanity_check: 'BLOCKED_BY_POLICY', error: 'Código bloqueado: acesso a APIs de sistema não permitido no sandbox.' };
  }
  const workerSrc = `
    const { parentPort, workerData } = require('worker_threads');
    (async () => {
      try {
        const AsyncFn = Object.getPrototypeOf(async function(){}).constructor;
        const fn = new AsyncFn('payload', 'env', workerData.code);
        const res = await fn(workerData.payload, 'sandbox_worker');
        parentPort.postMessage({ ok: true, output: res });
      } catch (e) {
        parentPort.postMessage({ ok: false, error: e && e.message ? e.message : String(e) });
      }
    })();
  `;
  const start = Date.now();
  return await new Promise<any>((resolve) => {
    const w = new Worker(workerSrc, {
      eval: true,
      workerData: { code, payload },
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 }
    });
    const timer = setTimeout(() => {
      w.terminate().catch(() => {});
      resolve({ success: false, sanity_check: 'TIMEOUT_8S', execution_time_ms: Date.now() - start, error: 'Loop infinito ou timeout (>8s) encerrado com segurança.' });
    }, 8000);
    w.on('message', (msg: any) => {
      clearTimeout(timer);
      w.terminate().catch(() => {});
      resolve(msg?.ok
        ? { success: true, sanity_check: '200_OK_WORKER_ISOLATED', execution_time_ms: Date.now() - start, sandbox_output: msg.output }
        : { success: false, sanity_check: 'RUNTIME_ERROR', execution_time_ms: Date.now() - start, error: msg?.error || 'Erro no worker.' });
    });
    w.on('error', (err) => {
      clearTimeout(timer);
      resolve({ success: false, sanity_check: 'WORKER_ERROR', execution_time_ms: Date.now() - start, error: err.message });
    });
  });
}

export async function runWorktreeBackendSandbox(params: {
  patches: FilePatch[];
  smokeTests?: SmokeTestItem[];
  sandboxPort?: number;
}) {
  if (isSandboxBusy) {
    return { success: false, passed: false, stage: 'MUTEX_BUSY', error: 'Já existe uma janela de sandbox em execução na VM. Aguarde concluir.' };
  }
  const check = validateSafeSrcPatches(params.patches);
  if (!check.valid) return { success: false, passed: false, stage: 'POLICY_CHECK', error: check.error };

  isSandboxBusy = true;
  const rootDir = process.cwd();
  const sbxDir = `/tmp/jarvis_sbx_${Date.now()}`;
  const port = params.sandboxPort || 3334;
  const start = Date.now();
  let childProc: any = null;

  try {
    fs.mkdirSync(sbxDir, { recursive: true });
    fs.cpSync(path.join(rootDir, 'src'), path.join(sbxDir, 'src'), { recursive: true });
    fs.copyFileSync(path.join(rootDir, 'package.json'), path.join(sbxDir, 'package.json'));
    for (const cfgFile of ['tsconfig.json', 'vite.config.ts', 'vite.config.js', 'index.html', 'settings.html']) {
      if (fs.existsSync(path.join(rootDir, cfgFile))) {
        fs.copyFileSync(path.join(rootDir, cfgFile), path.join(sbxDir, cfgFile));
      }
    }
    fs.symlinkSync(path.join(rootDir, 'node_modules'), path.join(sbxDir, 'node_modules'), 'dir');

    for (const p of params.patches) {
      const target = path.join(sbxDir, p.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (p.action === 'write') {
        fs.writeFileSync(target, String(p.content || ''), 'utf8');
      } else {
        if (!fs.existsSync(target)) throw new Error(`Arquivo alvo não existe para replace: ${p.path}`);
        const cur = fs.readFileSync(target, 'utf8');
        if (!cur.includes(String(p.search))) throw new Error(`Trecho search não encontrado em ${p.path}`);
        fs.writeFileSync(target, cur.replace(String(p.search), String(p.replace)), 'utf8');
      }
    }

    const touchesFrontend = params.patches.some((p) => String(p.path || '').startsWith('src/frontend/'));
    const touchesBackend = params.patches.some((p) => !String(p.path || '').startsWith('src/frontend/'));
    try {
      if (touchesBackend || !touchesFrontend) {
        await execFileAsync('npm', ['run', 'build'], { cwd: sbxDir, timeout: 55000 });
      }
      if (touchesFrontend) {
        await execFileAsync('npm', ['run', 'build:frontend'], { cwd: sbxDir, timeout: 65000 });
      }
    } catch (bErr: any) {
      const detail = String(bErr?.stderr || bErr?.stdout || bErr?.message || bErr).slice(-900);
      throw new Error(`Erro de compilação no Sandbox: ${detail}`);
    }

    childProc = spawn('node', ['dist/server.js'], {
      cwd: sbxDir,
      env: {
        PATH: process.env.PATH || '',
        HOME: process.env.HOME || '',
        NODE_ENV: 'sandbox',
        PORT: String(port),
        SANDBOX_MODE: 'true',
        DATABASE_URL: process.env.SANDBOX_DATABASE_URL || process.env.DATABASE_URL || '',
        JWT_SECRET: `sandbox_${Date.now()}`,
        INTERNAL_API_KEY: `sbx_int_${Date.now()}`
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let bootLogs = '';
    childProc.stdout?.on('data', (d: Buffer) => { bootLogs += d.toString().slice(-800); });
    childProc.stderr?.on('data', (d: Buffer) => { bootLogs += d.toString().slice(-800); });

    let healthy = false;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        const h = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
        if (h.ok) {
          const j: any = await h.json().catch(() => ({}));
          if (j?.status === 'online') { healthy = true; break; }
        }
      } catch {}
    }
    if (!healthy) throw new Error(`Segunda janela na porta ${port} não respondeu /health em 16s. Logs: ${bootLogs.slice(-300)}`);

    const testsToRun: SmokeTestItem[] = [
      { method: 'GET', path: '/health', expectedStatus: 200 },
      ...(Array.isArray(params.smokeTests) ? params.smokeTests : [])
    ];
    const testResults: any[] = [];
    for (const t of testsToRun) {
      const m = (t.method || 'GET').toUpperCase();
      const url = `http://127.0.0.1:${port}${t.path.startsWith('/') ? t.path : '/' + t.path}`;
      const resp = await fetch(url, {
        method: m,
        headers: m === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body: m === 'POST' ? JSON.stringify(t.body || {}) : undefined,
        signal: AbortSignal.timeout(5000)
      });
      const expected = t.expectedStatus || 200;
      const bodyPreview = (await resp.text()).slice(0, 250);
      testResults.push({ endpoint: `${m} ${t.path}`, status: resp.status, expected, ok: resp.status === expected, preview: bodyPreview });
      if (resp.status !== expected) throw new Error(`Smoke test falhou em ${m} ${t.path}: HTTP ${resp.status} (esperado ${expected})`);
    }

    lastSandboxRun = { at: new Date().toISOString(), passed: true, duration_ms: Date.now() - start };
    return {
      success: true,
      passed: true,
      sandbox_port: port,
      duration_ms: Date.now() - start,
      patched_files: params.patches.map((p) => `${p.action.toUpperCase()}: ${p.path}`),
      smoke_tests: testResults
    };
  } catch (err: any) {
    lastSandboxRun = { at: new Date().toISOString(), passed: false, duration_ms: Date.now() - start };
    return {
      success: false,
      passed: false,
      sandbox_port: port,
      duration_ms: Date.now() - start,
      error: err?.message || String(err)
    };
  } finally {
    try { if (childProc && !childProc.killed) childProc.kill('SIGKILL'); } catch {}
    try { fs.rmSync(sbxDir, { recursive: true, force: true }); } catch {}
    isSandboxBusy = false;
  }
}
