let cpuChain: Promise<any> = Promise.resolve();
let activeOllamaCount = 0;
let activeWhisperCount = 0;
let queuedLocalTasks = 0;

export function isOllamaBusy(): boolean {
  return activeOllamaCount > 0;
}

export function getCpuArbitratorStats() {
  return { activeOllamaCount, activeWhisperCount, queuedLocalTasks };
}

export function runCpuBoundTask<T>(
  kind: 'ollama' | 'whisper' | 'bio',
  fn: () => Promise<T>
): Promise<T> {
  queuedLocalTasks++;
  if (kind === 'ollama') activeOllamaCount++;
  if (kind === 'whisper') activeWhisperCount++;

  const run = async (): Promise<T> => {
    try {
      return await fn();
    } finally {
      queuedLocalTasks = Math.max(0, queuedLocalTasks - 1);
      if (kind === 'ollama') activeOllamaCount = Math.max(0, activeOllamaCount - 1);
      if (kind === 'whisper') activeWhisperCount = Math.max(0, activeWhisperCount - 1);
    }
  };

  const next = cpuChain.then(run, run);
  cpuChain = next.catch(() => {});
  return next;
}
