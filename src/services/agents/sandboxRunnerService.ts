import { Worker } from 'worker_threads';
import fs from 'fs';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { emitDevLog } from './devTerminalStream.js';

const execFileAsync = promisify(execFile);
let isSandboxBusy = false;
let totalSandboxRuns = 0;
let lastSandboxRun: Record<string, any> | null = null;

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

export function getSandboxStatus() {
  return {
    busy: isSandboxBusy,
    running: isSandboxBusy,
    isRunning: isSandboxBusy,
    active: isSandboxBusy,
    sandboxPort: 3334,
    port: 3334,
    totalRuns: totalSandboxRuns,
    lastRun: lastSandboxRun
  };
}

export function validateSafeSrcPatches(patches: FilePatch[]): { valid: boolean; error?: string } {
  if (!Array.isArray(patches) || patches.length === 0) {
    return { valid: false, error: 'Nenhum patch de arquivo informado.' };
  }
  for (const p of patches) {
    const clean = String(p?.path || '').trim().replace(/\\/g, '/');
    const isSrc = clean.startsWith('src/');
    const isSafeScript = clean.startsWith('scripts/') && /\.(py|mjs|js|ts)$/i.test(clean);
    if ((!isSrc && !isSafeScript) || clean.includes('..') || /\.env|\.key|\.pem|id_rsa/i.test(clean)) {
      return { valid: false, error: `Caminho bloqueado pela política de sandbox: "${clean}". Permitidos: src/ e scripts/*.{py,mjs,js,ts}.` };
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
  if (/process|child_process|fs\b|require\s*\(|import\s*\(|globalThis|Worker|eval\b|Function\b|constructor/i.test(code)) {
    return { success: false, sanity_check: 'BLOCKED_BY_POLICY', error: 'Código bloqueado: acesso a APIs de sistema ou metaprogramação não permitido no sandbox.' };
  }
  const workerSrc = `
    const vm = require('vm');
    const { parentPort, workerData } = require('worker_threads');
    (async () => {
      try {
        const safePayload = JSON.parse(JSON.stringify(workerData.payload ?? {}));
        const sandbox = Object.create(null);
        sandbox.payload = safePayload;
        sandbox.env = 'sandbox_worker';
        sandbox.JSON = JSON;
        sandbox.Math = Math;
        sandbox.Date = Date;
        const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
        const wrapped = '(async (payload, env) => { "use strict";\n' + String(workerData.code || '') + '\n})(payload, env)';
        const res = await vm.runInContext(wrapped, ctx, { timeout: 5000 });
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
      env: {},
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
        ? { success: true, sanity_check: '200_OK_VM_ISOLATED', execution_time_ms: Date.now() - start, sandbox_output: msg.output }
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
  totalSandboxRuns++;
  const rootDir = process.cwd();
  const sbxDir = `/tmp/jarvis_sbx_${Date.now()}`;
  const port = params.sandboxPort || 3334;
  const start = Date.now();
  let childProc: any = null;

  const touchesFrontend = params.patches.some((p) => p.path.replace(/\\/g, '/').startsWith('src/frontend/'));
  const touchesPython = params.patches.some((p) => p.path.replace(/\\/g, '/').endsWith('.py'));
  const touchesBackend = params.patches.some((p) => {
    const c = p.path.replace(/\\/g, '/');
    return c.startsWith('src/') && !c.startsWith('src/frontend/');
  });

  try {
    fs.mkdirSync(sbxDir, { recursive: true });
    fs.cpSync(path.join(rootDir, 'src'), path.join(sbxDir, 'src'), { recursive: true });
    if (touchesPython && fs.existsSync(path.join(rootDir, 'scripts'))) {
      fs.cpSync(path.join(rootDir, 'scripts'), path.join(sbxDir, 'scripts'), { recursive: true });
    }
    for (const rootFile of ['package.json', 'tsconfig.json', 'vite.config.ts', 'index.html', 'settings.html']) {
      if (fs.existsSync(path.join(rootDir, rootFile))) {
        fs.copyFileSync(path.join(rootDir, rootFile), path.join(sbxDir, rootFile));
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

    const checksPassed: string[] = [];

    if (touchesPython) {
      for (const p of params.patches.filter((x) => x.path.endsWith('.py'))) {
        emitDevLog('build', 'PY_CHECK', `Validando sintaxe Python: ${p.path}...`);
        try {
          await execFileAsync('python3', ['-m', 'py_compile', path.join(sbxDir, p.path)], { timeout: 15000 });
          checksPassed.push(`py_compile:${p.path}`);
          emitDevLog('success', 'PY_CHECK', `Python OK: ${p.path}`);
        } catch (pyErr: any) {
          const d = [pyErr?.stderr, pyErr?.message].filter(Boolean).join('\n').slice(-900);
          emitDevLog('error', 'PY_ERR', d);
          throw new Error(`Erro de sintaxe Python em ${p.path}:\n${d}`);
        }
      }
    }

    if (touchesFrontend) {
      emitDevLog('build', 'VITE_BUILD', 'Compilando frontend Vue.js no sandbox...');
      try {
        const fRes = await execFileAsync('npm', ['run', 'build:frontend'], { cwd: sbxDir, timeout: 75000 });
        if (fRes.stdout) emitDevLog('build', 'VITE_OUT', String(fRes.stdout).trim().slice(-400));
        checksPassed.push('vite_frontend_build');
        emitDevLog('success', 'VITE_BUILD', 'Build do Frontend Vue.js aprovado!');
      } catch (fErr: any) {
        const d = [fErr?.stderr, fErr?.stdout, fErr?.message].filter(Boolean).join('\n').slice(-1400);
        emitDevLog('error', 'VITE_ERR', d);
        throw new Error(`Falha no build do Frontend Vue:\n${d}`);
      }
    }

    const testResults: any[] = [];
    if (touchesBackend || (!touchesFrontend && !touchesPython)) {
      emitDevLog('build', 'TSUP_BUILD', `Compilando backend TypeScript no sandbox (${params.patches.length} arquivo(s))...`);
      try {
        const bRes = await execFileAsync('npm', ['run', 'build'], { cwd: sbxDir, timeout: 60000 });
        if (bRes.stdout) emitDevLog('build', 'BUILD_OUT', String(bRes.stdout).trim().slice(-400));
        checksPassed.push('tsup_backend_build');
      } catch (bErr: any) {
        const d = [bErr?.stderr, bErr?.stdout, bErr?.message].filter(Boolean).join('\n').slice(-1400);
        emitDevLog('error', 'BUILD_ERR', d);
        throw new Error(`Falha na compilação Backend no sandbox:\n${d}`);
      }

      childProc = spawn('node', ['dist/server.js'], {
        cwd: sbxDir,
        env: {
        PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        HOME: '/tmp',
        NODE_ENV: 'test',
        PORT: String(port),
        SANDBOX_MODE: 'true',
        JWT_SECRET: `sbx_jwt_${Date.now()}`,
        INTERNAL_API_KEY: `sbx_ikey_${Date.now()}`,
        BACKUP_ENCRYPTION_KEY: `sbx_bkp_unused_${Date.now()}_00000000`,
        APP_MASTER_KEY: `sbx_mst_unused_${Date.now()}_00000000`,
        PGHOST: '127.0.0.1',
        PGPORT: '1'
      },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let bootLogs = '';
      childProc.stdout?.on('data', (d: Buffer) => {
        const t = d.toString();
        bootLogs += t.slice(-800);
        if (t.trim()) emitDevLog('sandbox', `PORT:${port}`, t.trim().slice(0, 320));
      });
      childProc.stderr?.on('data', (d: Buffer) => {
        const t = d.toString();
        bootLogs += t.slice(-800);
        if (t.trim()) emitDevLog('warn', `PORT:${port}`, t.trim().slice(0, 320));
      });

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
      for (const t of testsToRun) {
        const m = (t.method || 'GET').toUpperCase();
        const url = `http://127.0.0.1:${port}${t.path.startsWith('/') ? t.path : '/' + t.path}`;
        const resp = await fetch(url, {
          method: m,
          headers: m === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
          body: m === 'POST' ? JSON.stringify(t.body || {}) : undefined,
          signal: AbortSignal.timeout(8000)
        });
        const expected = t.expectedStatus || 200;
        const bodyPreview = (await resp.text()).slice(0, 250);
        testResults.push({ endpoint: `${m} ${t.path}`, status: resp.status, expected, ok: resp.status === expected, preview: bodyPreview });
        emitDevLog(resp.status === expected ? 'success' : 'error', 'SMOKE', `${m} ${t.path} -> HTTP ${resp.status} (esperado ${expected})`);
        if (resp.status !== expected) throw new Error(`Smoke test falhou em ${m} ${t.path}: HTTP ${resp.status} (esperado ${expected})`);
      }
      checksPassed.push(`sandbox_port_${port}_healthy`);
    }

    const resObj = {
      success: true,
      passed: true,
      sandbox_port: port,
      duration_ms: Date.now() - start,
      checks_passed: checksPassed,
      touches_frontend: touchesFrontend,
      touches_backend: touchesBackend,
      touches_python: touchesPython,
      patched_files: params.patches.map((p) => `${p.action.toUpperCase()}: ${p.path}`),
      smoke_tests: testResults
    };
    lastSandboxRun = { ...resObj, finishedAt: new Date().toISOString() };
    return resObj;
  } catch (err: any) {
    const errObj = {
      success: false,
      passed: false,
      sandbox_port: port,
      duration_ms: Date.now() - start,
      error: err?.message || String(err)
    };
    lastSandboxRun = { ...errObj, finishedAt: new Date().toISOString() };
    return errObj;
  } finally {
    try { if (childProc && !childProc.killed) childProc.kill('SIGKILL'); } catch {}
    try { fs.rmSync(sbxDir, { recursive: true, force: true }); } catch {}
    isSandboxBusy = false;
  }
}
