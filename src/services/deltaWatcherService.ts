import crypto from 'crypto';
import { pool } from '../config/database.js';

let schemaReady = false;

export async function ensureDeltaSchema() {
  if (schemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS state_snapshots (
      watch_key VARCHAR(150) PRIMARY KEY,
      target_url TEXT NOT NULL,
      content_hash VARCHAR(64) NOT NULL,
      last_excerpt TEXT,
      check_count INTEGER DEFAULT 1,
      change_count INTEGER DEFAULT 0,
      last_checked_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      last_changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
  `);
  schemaReady = true;
}

export async function checkDeltaState(rawInput: any) {
  await ensureDeltaSchema();
  const input = rawInput?.params || rawInput?.arguments || rawInput || {};
  const watchKey = String(input.watch_key || input.key || '').trim().toLowerCase();
  const targetUrl = String(input.url || input.target_url || '').trim();

  if (!watchKey || !targetUrl) {
    return { success: false, error: 'Informe watch_key e url.' };
  }

  const res = await fetch(targetUrl, {
    headers: { 'User-Agent': 'JARVIS-DeltaWatcher/1.0' },
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    return { success: false, error: `HTTP ${res.status} ao acessar ${targetUrl}` };
  }

  const rawText = await res.text();
  const cleanText = rawText
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 5000);

  const hash = crypto.createHash('sha256').update(cleanText).digest('hex');
  const existing = await pool.query(
    'SELECT * FROM state_snapshots WHERE watch_key = $1;',
    [watchKey]
  );

  if (existing.rows.length === 0) {
    await pool.query(
      `INSERT INTO state_snapshots (watch_key, target_url, content_hash, last_excerpt)
       VALUES ($1, $2, $3, $4);`,
      [watchKey, targetUrl, hash, cleanText.slice(0, 600)]
    );
    return {
      success: true,
      changed: false,
      is_baseline: true,
      watch_key: watchKey,
      excerpt: cleanText.slice(0, 400)
    };
  }

  const prev = existing.rows[0];
  if (prev.content_hash === hash) {
    await pool.query(
      `UPDATE state_snapshots
       SET check_count = check_count + 1, last_checked_at = NOW()
       WHERE watch_key = $1;`,
      [watchKey]
    );
    return {
      success: true,
      changed: false,
      watch_key: watchKey,
      check_count: Number(prev.check_count || 0) + 1,
      message: 'Sem alterações desde a última verificação.'
    };
  }

  await pool.query(
    `UPDATE state_snapshots
     SET target_url = $2, content_hash = $3, last_excerpt = $4,
         check_count = check_count + 1, change_count = change_count + 1,
         last_checked_at = NOW(), last_changed_at = NOW()
     WHERE watch_key = $1;`,
    [watchKey, targetUrl, hash, cleanText.slice(0, 600)]
  );

  return {
    success: true,
    changed: true,
    watch_key: watchKey,
    change_count: Number(prev.change_count || 0) + 1,
    previous_excerpt: prev.last_excerpt,
    current_excerpt: cleanText.slice(0, 600)
  };
}
