import fs from 'fs';
import path from 'path';

const FILE = path.resolve(process.cwd(), 'data', 'cron_state_gate.json');
let cache: Record<string, { estado: string; ts: string }> | null = null;

const load = () => {
  if (cache) return cache;
  try { if (fs.existsSync(FILE)) return (cache = JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch {}
  return (cache = {});
};
const save = (s: Record<string, { estado: string; ts: string }>) => {
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(s, null, 2)); } catch {}
};
const norm = (t: string, keepTarget: boolean) => {
  let s = String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, '<h>');
  s = keepTarget
    ? s.replace(/\d+([.,]\d+)?\s*(%|kwh|kw|w|min|seg|s)(?![a-z])/gi, '<m>')
    : s.replace(/\d+([.,]\d+)?\s*(°\s*c|%|kwh|kw|w|c|min|seg|s|h)?/gi, '<n>');
  return s.replace(/\s+/g, ' ').trim();
};

const SILENT_RE = /nenhum alerta|sem novidades|sem altera[cç]|sem mudan[cç]|ignorado|silencioso|"silencioso":\s*true|"notificar":\s*false|"sem_mudanca":\s*true|"chat_enviado":\s*true|"redirectedToChat":\s*true|est[aá]ve(?:l|is)|mantid[oa]s?|j[aá] est[aã]o|normal:\s*\d|opera[cç][aã]o normal|tudo (?:ok|certo|normal)|dentro d[oa] (?:limite|faixa|meta)|nenhuma a[cç]|aguardando|car[eê]ncia|undefined\s*->|null\s*->/i;
const ACTION_RE = /ativad[oa]|desativad[oa]|desligad[oa]|ligad[oa]|alterad[oa]|alternad[oa]|ajustad[oa]|trocad[oa]|alerta|sobrecarga|pico|erro|falha|cr[ií]tic|offline|cheg(?:ou|ada)|saiu|casa vazia/i;

export function deveEnviarCronParaChat(chave: string, out: unknown, isManual = false): boolean {
  if (isManual) return true;
  const txt = typeof out === 'string' ? out : JSON.stringify(out ?? '');
  const store = load();
  const k = String(chave || 'cron').toLowerCase().replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
  if (!txt.trim() || SILENT_RE.test(txt)) {
    if (store[k]?.estado !== '__estavel__') { store[k] = { estado: '__estavel__', ts: new Date().toISOString() }; save(store); }
    return false;
  }
  let obj: any = out && typeof out === 'object' ? out : null;
  if (!obj && txt.trim().startsWith('{')) { try { obj = JSON.parse(txt); } catch {} }
  const acao = Boolean(obj?.critico || obj?.acaoExecutada || ACTION_RE.test(txt));
  const atual = obj?.estado !== undefined ? String(obj.estado).trim().toLowerCase() : norm(txt, acao);
  const ant = store[k]?.estado;
  if (ant === undefined) { store[k] = { estado: atual, ts: new Date().toISOString() }; save(store); return acao; }
  if (ant === atual) return false;
  store[k] = { estado: atual, ts: new Date().toISOString() }; save(store);
  return true;
}
