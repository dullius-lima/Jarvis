import { spawn, ChildProcess } from 'child_process';
import readline from 'readline';
import fs from 'fs';
import path from 'path';

export interface TtsSynthesizeOptions {
  mode?: string;
  voice?: string;
  rate?: string;
  pitch?: string;
  resonance?: string;
}

export interface TtsSynthesizeResult {
  success: boolean;
  audioBase64?: string;
  engine?: string;
  mimeType?: string;
  error?: string;
}

interface PendingJob {
  payload: Record<string, any>;
  resolve: (res: TtsSynthesizeResult) => void;
  timer?: NodeJS.Timeout;
}

let workerProc: ChildProcess | null = null;
let workerReady = false;
let busy = false;
let currentJob: PendingJob | null = null;
const jobQueue: PendingJob[] = [];

function resolvePythonBin(): string {
  const venv = path.join(process.cwd(), 'whisper-env', 'bin', 'python3');
  return fs.existsSync(venv) ? venv : 'python3';
}

function cleanSpeechText(raw: string): string {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, 'bloco de código na tela.')
    .replace(/\(?(\*{1,4})\s*\+?\d[\d\s().-]{6,}\*{0,4}\)?/g, 'o número cadastrado')
    .replace(/\+?55\s*\(?\d{2}\)?\s*9?\d{4}[-\s]?\d{4}/g, 'o número cadastrado')
    .replace(/https?:\/\/[^\s)]+/g, 'link na tela')
    .replace(/[*#_`~>|]+/g, ' ')
    .replace(/\b(\w+(?:\s+\w+){0,2})(?:\s+\1){1,}\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

function resetWorker(reason: string) {
  workerReady = false;
  if (currentJob) {
    if (currentJob.timer) clearTimeout(currentJob.timer);
    currentJob.resolve({ success: false, error: reason });
    currentJob = null;
  }
  busy = false;
  if (workerProc) {
    try { workerProc.kill('SIGKILL'); } catch {}
    workerProc = null;
  }
}

function ensureWorkerStarted() {
  if (workerProc && !workerProc.killed) return;
  const pyBin = resolvePythonBin();
  const script = path.join(process.cwd(), 'scripts', 'tts_worker.py');
  if (!fs.existsSync(script)) return;

  workerReady = false;
  workerProc = spawn(pyBin, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: workerProc.stdout! });

  rl.on('line', (line) => {
    const raw = line.trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.ready === true) {
        workerReady = true;
        pumpQueue();
        return;
      }
      if (currentJob) {
        const done = currentJob;
        currentJob = null;
        busy = false;
        if (done.timer) clearTimeout(done.timer);
        done.resolve({
          success: Boolean(parsed?.success),
          audioBase64: parsed?.audioBase64 || '',
          engine: parsed?.engine || 'ram-worker',
          mimeType: 'audio/mpeg',
          error: parsed?.error
        });
        pumpQueue();
      }
    } catch {}
  });

  workerProc.on('exit', () => {
    resetWorker('Worker TTS encerrado');
    if (jobQueue.length > 0) setTimeout(ensureWorkerStarted, 400);
  });

  workerProc.on('error', () => {
    resetWorker('Erro no processo Worker TTS');
  });
}

function pumpQueue() {
  if (busy || !workerReady || !workerProc?.stdin || jobQueue.length === 0) return;
  const next = jobQueue.shift()!;
  busy = true;
  currentJob = next;
  next.timer = setTimeout(() => {
    if (currentJob === next) {
      resetWorker('Timeout (12s) no Worker TTS em RAM');
      ensureWorkerStarted();
    }
  }, 12000);
  try {
    workerProc.stdin.write(JSON.stringify(next.payload) + '\n');
  } catch {
    resetWorker('Falha de escrita no stdin do Worker TTS');
  }
}

function fallbackCliSynthesize(cleanText: string, opts: TtsSynthesizeOptions): Promise<TtsSynthesizeResult> {
  return new Promise((resolve) => {
    const py = spawn(resolvePythonBin(), [
      path.join(process.cwd(), 'scripts', 'jarvis_tts.py'),
      cleanText,
      String(opts.mode || 'auto'),
      String(opts.voice || ''),
      String(opts.rate || ''),
      String(opts.pitch || '')
    ]);
    let out = '';
    const guard = setTimeout(() => {
      try { py.kill('SIGKILL'); } catch {}
      resolve({ success: false, error: 'Timeout no fallback TTS CLI (12s).' });
    }, 12000);
    py.stdout.on('data', (d) => (out += d.toString()));
    py.on('close', () => {
      clearTimeout(guard);
      try {
        resolve(JSON.parse(out.trim()));
      } catch {
        resolve({ success: false, error: 'Falha ao sintetizar áudio.' });
      }
    });
  });
}

export function warmUpTtsWorker() {
  if (process.env.SANDBOX_MODE === 'true') return;
  ensureWorkerStarted();
}

export async function synthesizeWithRamTtsWorker(
  text: string,
  opts: TtsSynthesizeOptions = {}
): Promise<TtsSynthesizeResult> {
  const cleanText = cleanSpeechText(text);
  if (!cleanText) return { success: false, error: 'Texto vazio.' };

  ensureWorkerStarted();
  if (!workerProc) return await fallbackCliSynthesize(cleanText, opts);

  const workerResult = await new Promise<TtsSynthesizeResult>((resolve) => {
    const job: PendingJob = {
      payload: {
        text: cleanText,
        mode: opts.mode || 'auto',
        voice: opts.voice || '',
        rate: opts.rate || '',
        pitch: opts.pitch || '',
        resonance: opts.resonance || ''
      },
      resolve
    };
    jobQueue.push(job);
    if (workerReady) {
      pumpQueue();
    } else {
      setTimeout(() => {
        if (!workerReady && jobQueue.includes(job)) {
          const idx = jobQueue.indexOf(job);
          if (idx >= 0) jobQueue.splice(idx, 1);
          resolve({ success: false, error: 'Worker em aquecimento' });
        }
      }, 3500);
    }
  });

  if (workerResult.success && workerResult.audioBase64) return workerResult;
  return await fallbackCliSynthesize(cleanText, opts);
}
