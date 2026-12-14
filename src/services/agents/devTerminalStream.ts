import { EventEmitter } from 'events';

export type DevLogLevel = 'info' | 'plan' | 'read' | 'patch' | 'build' | 'sandbox' | 'cmd' | 'warn' | 'error' | 'success';

export interface DevLogEntry {
  id: number;
  ts: string;
  runId: string | null;
  level: DevLogLevel;
  stage: string;
  message: string;
  diff?: string;
}

const bus = new EventEmitter();
bus.setMaxListeners(50);

const MAX_BUFFER = 300;
const logBuffer: DevLogEntry[] = [];
let seq = 1;
let isRunning = false;
let currentRunId: string | null = null;
let currentTask = '';
let abortRequested = false;

export function redactSecrets(input: string): string {
  return String(input || '')
    .replace(/(gsk_[a-zA-Z0-9]{12,}|sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{12,}|eyJ[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,})/g, '[REDACTED_SECRET]')
    .replace(/((?:API_KEY|SECRET|PASSWORD|TOKEN|DATABASE_URL|BEARER)\s*[:=]\s*)([^\s'"`,;]+)/gi, '$1[REDACTED]');
}

export function emitDevLog(level: DevLogLevel, stage: string, message: string, diff?: string): DevLogEntry {
  const entry: DevLogEntry = {
    id: seq++,
    ts: new Date().toISOString(),
    runId: currentRunId,
    level,
    stage,
    message: redactSecrets(message),
    ...(diff ? { diff: redactSecrets(diff) } : {})
  };
  logBuffer.push(entry);
  if (logBuffer.length > MAX_BUFFER) logBuffer.shift();
  bus.emit('log', entry);
  return entry;
}

export function beginDevRun(task: string): string {
  const runId = `dev_${Date.now()}`;
  isRunning = true;
  currentRunId = runId;
  currentTask = task;
  abortRequested = false;
  bus.emit('status', getDevTerminalState(0));
  emitDevLog('info', 'ENGINEER', `Nova tarefa iniciada (${runId}): ${task}`);
  return runId;
}

export function endDevRun(ok: boolean, summary: string) {
  emitDevLog(ok ? 'success' : 'error', 'ENGINEER', summary);
  isRunning = false;
  abortRequested = false;
  bus.emit('status', getDevTerminalState(0));
}

export function requestDevAbort(): boolean {
  if (!isRunning) return false;
  abortRequested = true;
  emitDevLog('warn', 'ABORT', 'Sinal de interrupção solicitado pelo operador. Encerrando ciclo atual...');
  bus.emit('status', getDevTerminalState(0));
  return true;
}

export function isDevRunAborted(): boolean {
  return abortRequested;
}

export function clearDevLogs() {
  logBuffer.length = 0;
  emitDevLog('info', 'TERMINAL', 'Histórico do terminal limpo.');
}

export function getDevTerminalState(logLimit = 100) {
  return {
    running: isRunning,
    runId: currentRunId,
    currentTask,
    abortRequested,
    logs: logLimit > 0 ? logBuffer.slice(-logLimit) : []
  };
}

export function subscribeDevStream(onLog: (e: DevLogEntry) => void, onStatus: (s: any) => void) {
  bus.on('log', onLog);
  bus.on('status', onStatus);
  return () => {
    bus.off('log', onLog);
    bus.off('status', onStatus);
  };
}
