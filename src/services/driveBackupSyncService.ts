import fs from 'fs';
import path from 'path';
import { generateEncryptedBackup } from './securityGovernanceService.js';
import { buildTrainingDatasetZip } from './trainingDatasetService.js';

const SYNC_STAMP_FILE = path.resolve(process.cwd(), 'backups', '.last_drive_sync');
const MIN_AUTO_INTERVAL_MS = 20 * 60 * 60 * 1000; // 20h entre envios automáticos

async function getDriveAccessToken(): Promise<string> {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.GOOGLE_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Credenciais GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN ausentes no .env.');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data: any = await res.json();
  if (!res.ok || !data?.access_token) {
    throw new Error(data?.error_description || data?.error || 'Falha ao renovar Access Token do Google Drive.');
  }
  return String(data.access_token);
}

async function ensureDriveFolder(token: string, folderName: string, parentId?: string): Promise<string> {
  const safeName = folderName.replace(/'/g, "\\'");
  const parentClause = parentId ? ` and '${parentId}' in parents` : ` and 'root' in parents`;
  const q = `mimeType='application/vnd.google-apps.folder' and name='${safeName}' and trashed=false${parentClause}`;
  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`;

  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000)
  });
  const searchData: any = await searchRes.json();
  if (searchRes.ok && Array.isArray(searchData?.files) && searchData.files.length > 0) {
    return String(searchData.files[0].id);
  }

  const meta: Record<string, any> = {
    name: folderName,
    mimeType: 'application/vnd.google-apps.folder'
  };
  if (parentId) meta.parents = [parentId];

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(meta),
    signal: AbortSignal.timeout(15000)
  });
  const createData: any = await createRes.json();
  if (!createRes.ok || !createData?.id) {
    throw new Error(`Falha ao criar pasta "${folderName}" no Drive: ${JSON.stringify(createData).slice(0, 180)}`);
  }
  return String(createData.id);
}

async function uploadBinaryToDrive(params: {
  token: string;
  folderId: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const boundary = `jarvis_drive_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const metadata = JSON.stringify({
    name: params.fileName,
    parents: [params.folderId]
  });

  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
    `--${boundary}\r\nContent-Type: ${params.mimeType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const body = Buffer.concat([head, params.buffer, tail]);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body,
      signal: AbortSignal.timeout(120000)
    }
  );
  const data: any = await res.json();
  if (!res.ok || !data?.id) {
    throw new Error(`Falha no upload de "${params.fileName}": ${JSON.stringify(data).slice(0, 200)}`);
  }
  return { id: String(data.id), name: String(data.name || params.fileName), webViewLink: data.webViewLink };
}

async function pruneOldDriveFiles(token: string, folderId: string, keepCount = 7): Promise<number> {
  const q = `'${folderId}' in parents and trashed=false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime desc&fields=files(id,name)&pageSize=40`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) return 0;
  const data: any = await res.json();
  const files: any[] = Array.isArray(data?.files) ? data.files : [];
  let deleted = 0;
  for (const old of files.slice(keepCount)) {
    const del = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(old.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000)
    }).catch(() => null);
    if (del && del.ok) deleted++;
  }
  return deleted;
}

function shouldRunAutoSync(): boolean {
  try {
    if (!fs.existsSync(SYNC_STAMP_FILE)) return true;
    const lastMs = Number(fs.readFileSync(SYNC_STAMP_FILE, 'utf8').trim()) || 0;
    return Date.now() - lastMs >= MIN_AUTO_INTERVAL_MS;
  } catch {
    return true;
  }
}

function markSyncCompleted() {
  try {
    fs.mkdirSync(path.dirname(SYNC_STAMP_FILE), { recursive: true });
    fs.writeFileSync(SYNC_STAMP_FILE, String(Date.now()), 'utf8');
  } catch {}
}

export async function syncBackupsAndDatasetToDrive(options?: {
  includeRawFiles?: boolean;
  force?: boolean;
}) {
  const force = Boolean(options?.force);
  if (!force && !shouldRunAutoSync()) {
    return { success: true, skipped: true, reason: 'Último envio ao Drive ocorreu há menos de 20h.' };
  }

  try {
    const token = await getDriveAccessToken();
    const rootFolderId = await ensureDriveFolder(token, 'JARVIS_Backups');
    const snapshotsFolderId = await ensureDriveFolder(token, 'Snapshots_AES256', rootFolderId);
    const datasetsFolderId = await ensureDriveFolder(token, 'Datasets_Treinamento_IA', rootFolderId);

    const uploaded: Array<{ kind: string; fileName: string; sizeBytes: number; webViewLink?: string }> = [];

    // 1. Snapshot criptografado AES-256-GCM v3
    const bkp = await generateEncryptedBackup();
    if (bkp.success && bkp.fileName) {
      const bkpPath = path.resolve(process.cwd(), 'backups', bkp.fileName);
      if (fs.existsSync(bkpPath)) {
        const buf = fs.readFileSync(bkpPath);
        const up = await uploadBinaryToDrive({
          token,
          folderId: snapshotsFolderId,
          fileName: bkp.fileName,
          mimeType: 'application/octet-stream',
          buffer: buf
        });
        uploaded.push({ kind: 'snapshot_aes256', fileName: up.name, sizeBytes: buf.length, webViewLink: up.webViewLink });
      }
    }

    // 2. Dataset de Treinamento IA (.zip sanitizado)
    const ds = await buildTrainingDatasetZip(Boolean(options?.includeRawFiles));
    const upDs = await uploadBinaryToDrive({
      token,
      folderId: datasetsFolderId,
      fileName: ds.fileName,
      mimeType: 'application/zip',
      buffer: ds.buffer
    });
    uploaded.push({ kind: 'training_dataset', fileName: upDs.name, sizeBytes: ds.buffer.length, webViewLink: upDs.webViewLink });

    // 3. Retenção limpa no Drive (mantém os 7 mais recentes de cada subpasta)
    const prunedSnaps = await pruneOldDriveFiles(token, snapshotsFolderId, 7).catch(() => 0);
    const prunedDs = await pruneOldDriveFiles(token, datasetsFolderId, 7).catch(() => 0);

    markSyncCompleted();
    console.log(`☁️ [Drive Backup Sync] Enviado para JARVIS_Backups/: ${uploaded.map((u) => u.fileName).join(', ')} (podados: ${prunedSnaps + prunedDs})`);

    return {
      success: true,
      skipped: false,
      folder: 'JARVIS_Backups',
      uploaded,
      pruned: prunedSnaps + prunedDs,
      syncedAt: new Date().toISOString()
    };
  } catch (err: any) {
    console.error('❌ [Drive Backup Sync] Falha:', err?.message || err);
    return { success: false, error: err?.message || 'Erro ao sincronizar backup com o Google Drive.' };
  }
}
