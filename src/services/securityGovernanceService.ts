// src/services/securityGovernanceService.ts
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { pool } from '../config/database.js';

function getBackupSecret(): string {
  const secret = (process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (!secret || secret.length < 24) {
    throw new Error('BACKUP_ENCRYPTION_KEY ausente ou fraca no .env (backup abortado por segurança).');
  }
  return secret;
}

/**
 * Gera Backup Criptografado Autenticado (AES-256-GCM + scrypt salt aleatório) com rotação de 15 ficheiros
 */
export async function generateEncryptedBackup(): Promise<{
  success: boolean;
  fileName?: string;
  sizeBytes?: number;
  error?: string;
}> {
  const client = await pool.connect();
  try {
    const secret = getBackupSecret();
    const backupDir = path.join(process.cwd(), 'backups');
    await fs.mkdir(backupDir, { recursive: true });

    const [
      agents, configs, connectors, routines, promptVersions, dynamicCollections,
      contatos, episodic, graphNodes, graphEdges, conductLessons,
      voiceProfiles, learnedRoutines, sessionSummaries, trainingPairs
    ] = await Promise.all([
      client.query('SELECT * FROM ai_agents').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM system_configs').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM external_connectors').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM jarvis_routines').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM prompt_versions ORDER BY id DESC LIMIT 100').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM dynamic_collections ORDER BY created_at DESC LIMIT 200').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM contatos_agenda').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM jarvis_episodic_memory WHERE expires_at IS NULL OR expires_at > NOW()').catch(() => ({ rows: [] })),
      client.query('SELECT entity_key, label, entity_type, properties, mention_count, updated_at FROM knowledge_nodes').catch(() => ({ rows: [] })),
      client.query('SELECT source_key, relation, target_key, weight, metadata, updated_at FROM knowledge_edges').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM jarvis_conduct_lessons WHERE is_active = TRUE').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM family_voice_profiles').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM learned_routines WHERE is_active = TRUE').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM jarvis_session_summaries').catch(() => ({ rows: [] })),
      client.query('SELECT * FROM training_dataset_pairs WHERE trainable = TRUE ORDER BY id DESC LIMIT 5000').catch(() => ({ rows: [] }))
    ]);

    const payload = JSON.stringify({
      version: 3,
      timestamp: new Date().toISOString(),
      agents: agents.rows,
      configs: configs.rows,
      connectors: connectors.rows,
      routines: routines.rows,
      promptVersions: promptVersions.rows,
      dynamicCollections: dynamicCollections.rows,
      contatos: contatos.rows,
      episodicMemory: episodic.rows,
      knowledgeNodes: graphNodes.rows,
      knowledgeEdges: graphEdges.rows,
      conductLessons: conductLessons.rows,
      voiceProfiles: voiceProfiles.rows,
      learnedRoutines: learnedRoutines.rows,
      sessionSummaries: sessionSummaries.rows,
      trainingPairs: trainingPairs.rows
    });

    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(secret, salt, 32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope = JSON.stringify({
      v: 2,
      alg: 'aes-256-gcm',
      kdf: 'scrypt',
      salt: salt.toString('hex'),
      iv: iv.toString('hex'),
      tag: authTag.toString('hex'),
      ciphertext: encrypted.toString('hex')
    });

    const fileName = `jarvis-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.enc`;
    const filePath = path.join(backupDir, fileName);
    await fs.writeFile(filePath, envelope, { encoding: 'utf8', mode: 0o600 });

    // Retenção automática: mantém os 15 backups mais recentes
    const files = (await fs.readdir(backupDir)).filter((f) => f.endsWith('.enc')).sort().reverse();
    for (const oldFile of files.slice(15)) {
      await fs.unlink(path.join(backupDir, oldFile)).catch(() => {});
    }

    console.log(`🔒 [Backup AES-256-GCM] Snapshot autenticado gerado: ${fileName}`);
    return { success: true, fileName, sizeBytes: Buffer.byteLength(envelope, 'utf8') };
  } catch (error: any) {
    console.error('❌ [Backup AES-256-GCM] Falha ao gerar backup:', error.message);
    return { success: false, error: error.message };
  } finally {
    client.release();
  }
}

export async function listEncryptedBackups() {
  try {
    const backupDir = path.join(process.cwd(), 'backups');
    await fs.mkdir(backupDir, { recursive: true });
    const files = (await fs.readdir(backupDir)).filter((f) => f.endsWith('.enc')).sort().reverse();
    const details = await Promise.all(
      files.slice(0, 20).map(async (file) => {
        const stat = await fs.stat(path.join(backupDir, file));
        return {
          fileName: file,
          sizeKB: Number((stat.size / 1024).toFixed(2)),
          createdAt: stat.birthtime
        };
      })
    );
    return { success: true, backups: details };
  } catch (error: any) {
    return { success: false, backups: [], error: error.message };
  }
}

let backupSchedulerStarted = false;
export function startMemoryAndBackupScheduler() {
  if (backupSchedulerStarted) return;
  backupSchedulerStarted = true;
  const runDailyCycle = async () => {
    await generateEncryptedBackup();
    const { syncBackupsAndDatasetToDrive } = await import('./driveBackupSyncService.js');
    await syncBackupsAndDatasetToDrive({ includeRawFiles: false, force: false }).catch(() => {});
  };
  setTimeout(() => { runDailyCycle().catch(() => {}); }, 25000).unref();
  setInterval(() => { runDailyCycle().catch(() => {}); }, 24 * 60 * 60 * 1000).unref();
  console.log('🔐 [Segurança] Agendador de Backups Autenticados (AES-256-GCM) ativado.');
}
