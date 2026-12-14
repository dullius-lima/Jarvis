import fs from 'fs';
import os from 'os';
import path from 'path';
import { pool } from '../../config/database.js';
import { redactSecrets } from './devTerminalStream.js';

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'backups', 'whisper-env', 'android', '.vite']);
const ALLOWED_ROOTS = ['src/', 'scripts/'];

export function isAllowedProjectPath(relPath: string): boolean {
  const clean = String(relPath || '').trim().replace(/\\/g, '/');
  if (!clean || clean.includes('..') || /\.env|\.pem|\.key|id_rsa|credentials/i.test(clean)) return false;
  return ALLOWED_ROOTS.some((r) => clean.startsWith(r));
}

export function listFullStackFiles(max = 200): string[] {
  const root = process.cwd();
  const out: string[] = [];
  const walk = (curr: string) => {
    if (out.length >= max || !fs.existsSync(curr)) return;
    for (const ent of fs.readdirSync(curr, { withFileTypes: true })) {
      if (out.length >= max) return;
      if (IGNORED_DIRS.has(ent.name) || /\.env|\.pem|\.key/i.test(ent.name)) continue;
      const full = path.join(curr, ent.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (ent.isDirectory()) walk(full);
      else out.push(rel);
    }
  };
  walk(path.join(root, 'src'));
  walk(path.join(root, 'scripts'));
  return out.sort();
}

export function grepCodebase(query: string, dirRel = 'src', maxMatches = 40): Array<{ file: string; line: number; text: string }> {
  const q = String(query || '').trim();
  if (!q) return [];
  const cleanDir = String(dirRel || 'src').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!['src', 'scripts'].includes(cleanDir.split('/')[0]) || cleanDir.includes('..')) return [];

  const root = process.cwd();
  const startDir = path.join(root, cleanDir);
  if (!fs.existsSync(startDir)) return [];

  const matches: Array<{ file: string; line: number; text: string }> = [];
  const lowerQ = q.toLowerCase();

  const walk = (curr: string) => {
    if (matches.length >= maxMatches) return;
    for (const ent of fs.readdirSync(curr, { withFileTypes: true })) {
      if (matches.length >= maxMatches) return;
      if (IGNORED_DIRS.has(ent.name) || /\.env|\.pem|\.key/i.test(ent.name)) continue;
      const full = path.join(curr, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (/\.(ts|js|mjs|vue|py|css|json)$/i.test(ent.name)) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > 350_000) continue;
          const lines = fs.readFileSync(full, 'utf8').split('\n');
          const rel = path.relative(root, full).replace(/\\/g, '/');
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(lowerQ)) {
              matches.push({ file: rel, line: i + 1, text: redactSecrets(lines[i].trim()).slice(0, 180) });
              if (matches.length >= maxMatches) break;
            }
          }
        } catch {}
      }
    }
  };

  walk(startDir);
  return matches;
}

export function readFileLinesSafe(relPath: string, startLine = 1, endLine = 140): {
  ok: boolean;
  path: string;
  totalLines?: number;
  range?: string;
  content?: string;
  error?: string;
} {
  const clean = String(relPath || '').trim().replace(/\\/g, '/');
  if (!isAllowedProjectPath(clean)) {
    return { ok: false, path: clean, error: 'Apenas arquivos dentro de src/ ou scripts/ são permitidos.' };
  }
  const full = path.join(process.cwd(), clean);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return { ok: false, path: clean, error: 'Arquivo não encontrado.' };
  }
  const all = fs.readFileSync(full, 'utf8').split('\n');
  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.min(all.length, Math.max(s, Math.min(Number(endLine) || s + 139, s + 220)));
  const numbered = all.slice(s - 1, e).map((ln, idx) => `${s + idx}: ${ln}`).join('\n');
  return {
    ok: true,
    path: clean,
    totalLines: all.length,
    range: `${s}-${e}`,
    content: redactSecrets(numbered)
  };
}

export function readRecentPm2Logs(maxLines = 40): { errorLog: string; outLog: string } {
  const pm2Dir = path.join(os.homedir(), '.pm2', 'logs');
  const readTail = (file: string) => {
    const full = path.join(pm2Dir, file);
    if (!fs.existsSync(full)) return '';
    try {
      const txt = fs.readFileSync(full, 'utf8');
      return redactSecrets(txt.split('\n').slice(-maxLines).join('\n')).slice(-3500);
    } catch { return ''; }
  };
  return { errorLog: readTail('jarvis-error.log'), outLog: readTail('jarvis-out.log') };
}

export async function inspectSystemInventory() {
  const [tablesRes, agentsRes, connRes, ledgerRes] = await Promise.all([
    pool.query(`
      SELECT table_name, string_agg(column_name || ':' || data_type, ', ' ORDER BY ordinal_position) AS cols
      FROM information_schema.columns
      WHERE table_schema = 'public'
      GROUP BY table_name
      ORDER BY table_name ASC;
    `).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT slug, name, agent_type, is_active, tools FROM ai_agents ORDER BY id ASC LIMIT 40;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT provider_key, name, is_enabled FROM external_connectors ORDER BY provider_key ASC LIMIT 40;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT id, error_signature, source_agent, summary, occurrences, status FROM hacker_error_ledger WHERE status IN ('OPEN', 'MONITORING') ORDER BY occurrences DESC LIMIT 10;`).catch(() => ({ rows: [] as any[] }))
  ]);

  return {
    tables: tablesRes.rows.map((r: any) => `${r.table_name}(${String(r.cols || '').slice(0, 180)})`),
    agents: agentsRes.rows,
    connectors: connRes.rows,
    open_ledger_errors: ledgerRes.rows,
    pm2_error_tail: readRecentPm2Logs(25).errorLog
  };
}

export async function recordEngineerPlaybookLesson(params: {
  decision: 'APPROVED' | 'REJECTED';
  title: string;
  summary: string;
  notes?: string;
  files?: string[];
}) {
  const tag = params.decision === 'APPROVED' ? 'APROVADO' : 'REJEITADO';
  const content = `[PLAYBOOK ENGENHEIRO | ${tag}] ${params.title}\nResumo: ${params.summary}\nArquivos: ${(params.files || []).join(', ') || 'n/a'}\nNota do operador: ${params.notes || 'sem nota'}`;
  const metadata = {
    category: 'engineer_playbook',
    decision: params.decision,
    title: params.title,
    files: params.files || [],
    created_at: new Date().toISOString()
  };
  await pool.query(
    `INSERT INTO vector_documents (content, metadata) VALUES ($1, $2::jsonb);`,
    [redactSecrets(content), JSON.stringify(metadata)]
  ).catch(() => {});
}

export async function fetchEngineerPlaybookHistory(limit = 8): Promise<string[]> {
  try {
    const r = await pool.query(
      `SELECT content FROM vector_documents WHERE metadata->>'category' = 'engineer_playbook' ORDER BY id DESC LIMIT $1;`,
      [limit]
    );
    return r.rows.map((row: any) => String(row.content || '').slice(0, 320));
  } catch {
    return [];
  }
}
