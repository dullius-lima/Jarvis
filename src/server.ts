import { UNIVERSAL_WEARABLE_DEFAULTS, getWearablePauseState, enrichUniversalVitalsFromRecords, tryHandleWearablePeriodVoiceCommand } from './services/universalWearableEngine.js';
import { decryptSecret } from './services/secretVaultService.js';
import { synthesizeWithRamTtsWorker, warmUpTtsWorker } from './services/ttsWorkerService.js';
import { transcribeLongMeetingAudio } from './services/meetingTranscriberService.js';
import { isOllamaBusy, runCpuBoundTask } from './services/cpuArbitrator.js';
import { startMemoryJanitorScheduler, runMemoryJanitor } from "./services/memoryJanitorService.js";
import { getTrainingDatasetStats, saveExplicitFeedback, buildTrainingDatasetZip, listKnowledgeVaultFiles } from "./services/trainingDatasetService.js";
import { syncBackupsAndDatasetToDrive } from "./services/driveBackupSyncService.js";
import { streamTextSentencesToWs, splitIntoSpeechSentences } from './services/voiceStreamService.js';
import visionAccessRoutes from "./routes/visionAccessRoutes.js";
import networkDiscoveryRoutes from './routes/networkDiscoveryRoutes.js';
import knowledgeCacheRoutes from "./routes/knowledgeCacheRoutes.js";
import { asyncWebhookQueueMiddleware } from './services/queue/webhookQueueBridge.js';
import { queueRouter } from './routes/queueRoutes.js';
import { startQueueWorker } from './services/queue/queueWorker.js';
import { enqueueJob } from './services/queue/queueRepository.js';
import { resolveSensoryFrame, waitForSensoryAck } from './services/sensoryRouterService';
import { attachDeviceMeshWebSocket, registerDeviceMeshRoutes, sendToDeviceById } from './services/deviceMeshService';
import { handleWebMcpJsonRpc } from "./services/webMcpService.js";
import crypto from 'crypto';
// src/server.ts
import dotenv from 'dotenv';
dotenv.config({ override: true });

import http from 'http';
import path from 'path';
import fs from 'fs';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import observabilityRoutes from './routes/observabilityRoutes.js';
import { transcribeWithLocalWhisper } from './services/whisperLocalService.js';
import { processarExecucaoWorkflow, processarExecucaoWorkflowComCache } from './services/orchestratorService.js';

import {
  requireJwtAuth,
  requireDeviceOrJwtAuth,
  createRateLimiter,
  validateWebhookIngress,
  requireWebhookAuth,
  requireDownloadAuth,
  timingSafeEqualStr
} from './middlewares/securityMiddleware.js';

import { pool, testConnection } from './config/database.js';
import { initializeDatabaseSchema } from './models/databaseSetup.js';
import { initBrainWebSocketServer } from './services/brainSocketService.js';
import { initializeTriggerSchema, dispatchErrorTrigger } from './services/errorTriggerService.js';
import { startScheduleTriggerEngine } from './services/scheduleTriggerService.js';
import { startMemoryAndBackupScheduler } from './services/securityGovernanceService.js';
import { startAgentWatchdog } from './services/agentWatchdogService.js';

// Módulos de Biometria Vocal & Voice Match
import {
  listVoiceProfiles,
  enrollSpeakerVoice,
  deleteVoiceProfile,
  identifySpeaker
} from './services/voiceBiometricService.js';

import * as triggerRoutesMod from './routes/triggerRoutes.js';
import * as authRoutesMod from './routes/authRoutes.js';
import * as agentRoutesMod from './routes/agentRoutes.js';
import * as ragRoutesMod from './routes/ragRoutes.js';
import * as messagingRoutesMod from './routes/messagingRoutes.js';

import {
  handleWebhookIngress,
  handleLocalAudioTranscribe
} from './controllers/orchestratorController.js';
import {
  handleAgentProductionWebhook,
  handleAgentTestWebhook,
  handleGlobalWebhookTrigger
} from './controllers/agentController.js';
import {
  listMemorySessions,
  getSessionDetails,
  updateMemoryMessage,
  deleteMemoryMessage,
  clearSessionMemory
} from './controllers/memoryController.js';
import {
  handleDocumentUploadToRag,
  handleListRagDocuments,
  handleDeleteRagDocument,
  handleSshExecute,
  handleSshReadToRag
} from './controllers/documentSshController.js';
import {
  getBrainConfig,
  updateBrainConfig,
  validateLLMConnection,
  getSupportedModels,
  syncModelsFromGistAndHealAgents,
  listPromptVersions,
  manageServerPortAndEnv
} from './controllers/brainConfigController.js';
import * as connectorController from './controllers/connectorController.js';
import { spawn } from 'child_process';

const currentDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();

function resolveRouter(mod: any): express.Router {
  if (typeof mod === 'function') return mod;
  if (!mod || typeof mod !== 'object') return express.Router();

  const candidates = [
    mod.default,
    mod.default?.default,
    mod.router,
    mod.triggerRoutes,
    mod.authRoutes,
    mod.agentRoutes,
    mod.ragRoutes,
    mod.messagingRoutes,
    mod.documentSshRoutes
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'function') {
      return candidate;
    }
  }

  for (const key of Object.keys(mod)) {
    const val = mod[key];
    if (typeof val === 'function') return val;
    if (val && typeof val === 'object') {
      for (const subKey of Object.keys(val)) {
        if (typeof val[subKey] === 'function') return val[subKey];
      }
    }
  }

  return express.Router();
}

const triggerRoutes = resolveRouter(triggerRoutesMod);
const authRoutes = resolveRouter(authRoutesMod);
const agentRoutes = resolveRouter(agentRoutesMod);
const ragRoutes = resolveRouter(ragRoutesMod);
const messagingRoutes = resolveRouter(messagingRoutesMod);

const app = express();
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT || 3333);
const IS_SANDBOX_MODE = process.env.SANDBOX_MODE === 'true';

// Headers de segurança HTTP (equivalente leve ao Helmet)
app.disable('x-powered-by');
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), payment=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org; connect-src 'self' ws: wss: https://163.176.111.18 https://163.176.111.18.sslip.io; media-src 'self' data: blob:; frame-src 'self' https://www.openstreetmap.org; object-src 'none'; base-uri 'self'; frame-ancestors 'none';"
  );
  next();
});

const EXTRA_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)
);
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // App nativo Android, curl, WebView local
    if (
      EXTRA_ORIGINS.has(origin) ||
      /^https?:\/\/(localhost|127\.0\.0\.1|163\.176\.111\.18|100\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?$/i.test(origin) ||
      /^https?:\/\/163\.176\.111\.18\.sslip\.io(:\d+)?$/i.test(origin) ||
      origin === 'capacitor://localhost'
    ) {
      return cb(null, true);
    }
    return cb(new Error('Origem bloqueada pela política CORS.'));
  },
  credentials: true
}));

const heavyJson = express.json({ limit: '50mb', verify: (req: any, _res, buf) => { req.rawBody = buf; } });
const standardJson = express.json({ limit: '2mb', verify: (req: any, _res, buf) => { req.rawBody = buf; } });
app.use((req: Request, res: Response, next: NextFunction) => {
  const isHeavy = /\/(audio|voice|vision|sensory|webhook|meetings|rag\/upload|device\/gallery-upload|device\/sync-context)/i.test(req.path);
  return (isHeavy ? heavyJson : standardJson)(req, res, next);
});
registerDeviceMeshRoutes(app, typeof pool !== "undefined" ? pool : undefined);
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// 1. Módulos Principais de Rotas API

app.get('/download/jarvis-tv.apk', requireDownloadAuth, (_req, res) => res.download('/home/ubuntu/jarvis_releases/jarvis-tv.apk', 'jarvis-tv.apk'));
app.get('/download/jarvis.apk', requireDownloadAuth, (_req, res) => res.download('/home/ubuntu/jarvis_releases/jarvis.apk', 'jarvis.apk'));
app.get('/download/jarvis-watch.apk', requireDownloadAuth, (_req, res) => res.download('/home/ubuntu/jarvis_releases/jarvis-watch.apk', 'jarvis-watch.apk'));
const authRateLimiter = createRateLimiter(15, 60 * 1000);
const webhookRateLimiter = createRateLimiter(120, 60 * 1000);
const sensorRateLimiter = createRateLimiter(120, 60 * 1000);

app.use('/api/v1/network-nodes', requireJwtAuth, networkDiscoveryRoutes);
app.use('/api/v1/auth', authRateLimiter, authRoutes);

// __SYNC_AGENT_SCHEDULE_FIELDS__
app.use('/api/v1/agents', requireJwtAuth, (req: Request, res: Response, next: NextFunction) => {
  if ((req.method === 'POST' || req.method === 'PUT') && req.body && req.body.slug) {
    const b = req.body;
    const schedList = Array.isArray(b.schedules) ? b.schedules : [];
    const ativos = schedList.filter((s: any) => s && s.enabled !== false);
    const hasAny = ativos.length > 0 || Boolean(b.schedule_enabled);
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        pool.query(
          `UPDATE ai_agents SET schedule_enabled = $1, cron_expression = $2, schedule_prompt = $3, is_error_trigger = $4, schedules = $5::jsonb WHERE slug = $6;`,
          [hasAny, ativos[0]?.cron_expression || (b.schedule_enabled ? b.cron_expression : null) || null, ativos[0]?.schedule_prompt || b.schedule_prompt || null, Boolean(b.is_error_trigger), JSON.stringify(schedList), b.slug]
        ).catch(() => {});
      }
    });
  }
  next();
});
app.use('/api/v1/agents', agentRoutes);
app.use('/api/v1/rag', requireJwtAuth, ragRoutes);
app.use('/api/v1/messaging', requireJwtAuth, messagingRoutes);
app.use('/api/v1/triggers', requireJwtAuth, triggerRoutes);
app.use('/api/v1/observability', requireJwtAuth, observabilityRoutes);

// 2. Configurações Dinâmicas do Cérebro Central (JARVIS / SNC) + Sincronização GitHub Gist
app.get('/api/v1/brain-config', requireJwtAuth, getBrainConfig);
app.put('/api/v1/brain-config', requireJwtAuth, updateBrainConfig);
app.post('/api/v1/brain-config/validate', requireJwtAuth, validateLLMConnection);
app.get('/api/v1/brain-config/models', requireJwtAuth, getSupportedModels);
app.get('/api/v1/brain-config/prompt-versions', requireJwtAuth, listPromptVersions);
app.post('/api/v1/brain-config/port', requireJwtAuth, manageServerPortAndEnv);

// 3. Conectores Externos & Chaves de API das Tools
app.get('/api/v1/connectors', requireJwtAuth, connectorController.listConnectors);
app.post('/api/v1/connectors', requireJwtAuth, connectorController.saveConnectorConfig);
app.put('/api/v1/connectors', requireJwtAuth, connectorController.saveConnectorConfig);
if (typeof (connectorController as any).testExternalConnector === 'function') {
  app.post('/api/v1/connectors/test', requireJwtAuth, (connectorController as any).testExternalConnector);
}
if (typeof (connectorController as any).deleteExternalConnector === 'function') {
  app.delete('/api/v1/connectors/:key', requireJwtAuth, (connectorController as any).deleteExternalConnector);
}

// ROTAS REST TIPADAS PARA MEMÓRIA EPISÓDICA (substitui o antigo SQL cru query-db)
app.get('/api/v1/memory/episodic', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    const r = await pool.query(
      `SELECT id, titulo, categoria, conteudo, created_at, expires_at
       FROM jarvis_episodic_memory
       WHERE expires_at IS NULL OR expires_at > NOW()
       ORDER BY created_at DESC LIMIT 50;`
    );
    return res.status(200).json({ success: true, data: r.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/v1/memory/episodic', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { categoria = 'contexto_semanal', titulo, conteudo, dias = 21 } = req.body || {};
    if (!String(titulo || '').trim() || !String(conteudo || '').trim()) {
      return res.status(400).json({ success: false, error: 'Título e conteúdo são obrigatórios.' });
    }
    const safeDays = Math.min(Math.max(Number(dias) || 21, 1), 365);
    const r = await pool.query(
      `INSERT INTO jarvis_episodic_memory (categoria, titulo, conteudo, expires_at)
       VALUES ($1, $2, $3, NOW() + ($4 || ' days')::interval)
       RETURNING id, titulo, categoria, conteudo, created_at, expires_at;`,
      [String(categoria).slice(0, 60), String(titulo).trim().slice(0, 200), String(conteudo).trim(), safeDays]
    );
    return res.status(201).json({ success: true, data: r.rows[0] });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/v1/memory/episodic/:id', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }
    await pool.query('DELETE FROM jarvis_episodic_memory WHERE id = $1;', [id]);
    return res.status(200).json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Gestão de Memória por Session ID, Rollback de Prompts e Coleções Dinâmicas
app.get('/api/v1/memory/sessions', requireJwtAuth, listMemorySessions);
app.get('/api/v1/memory/sessions/:sessionId', requireJwtAuth, getSessionDetails);
app.put('/api/v1/memory/messages/:id', requireJwtAuth, updateMemoryMessage);
app.delete('/api/v1/memory/messages/:id', requireJwtAuth, deleteMemoryMessage);
app.delete('/api/v1/memory/sessions/:sessionId', requireJwtAuth, clearSessionMemory);
app.post('/api/v1/memory/promote', requireJwtAuth, async (req: Request, res: Response) => { const { ingestDocumentToRag } = await import('./services/ragService.js'); await ingestDocumentToRag(`[${req.body?.titulo || 'Permanente'}] ${req.body?.conteudo || ''}`, { category: 'permanente', source: 'painel_memoria' }); return res.json({ success: true }); });
app.delete('/api/v1/memory/conduct/:id', requireJwtAuth, async (req: Request, res: Response) => { await pool.query('DELETE FROM jarvis_conduct_lessons WHERE id = $1;', [Number(req.params.id)]); return res.json({ success: true }); });
app.post('/api/v1/memory/janitor/run', requireJwtAuth, async (_req: Request, res: Response) => res.json(await runMemoryJanitor()));
app.get('/api/v1/memory/training-stats', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    return res.json({ success: true, data: await getTrainingDatasetStats() });
  } catch (err: any) { return res.status(500).json({ success: false, error: err?.message }); }
});
app.post('/api/v1/memory/feedback', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { pairId, sessionId, rating, correctedResponse } = req.body || {};
    if (rating !== 'up' && rating !== 'down') return res.status(400).json({ success: false, error: 'rating deve ser up ou down.' });
    return res.json(await saveExplicitFeedback({ pairId, sessionId, rating, correctedResponse }));
  } catch (err: any) { return res.status(500).json({ success: false, error: err?.message }); }
});
app.get('/api/v1/memory/export-dataset', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const includeRaw = String(req.query.includeRawFiles || 'false') === 'true';
    const { buffer, fileName } = await buildTrainingDatasetZip(includeRaw);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(buffer);
  } catch (err: any) { return res.status(500).json({ success: false, error: err?.message }); }
});
app.post('/api/v1/memory/sync-drive', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const includeRaw = Boolean(req.body?.includeRawFiles);
    const out = await syncBackupsAndDatasetToDrive({ includeRawFiles: includeRaw, force: true });
    return res.status(out.success ? 200 : 500).json(out);
  } catch (err: any) { return res.status(500).json({ success: false, error: err?.message }); }
});
app.get('/api/v1/docs-ssh/vault/files', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    return res.json({ success: true, data: listKnowledgeVaultFiles() });
  } catch (err: any) { return res.status(500).json({ success: false, error: err?.message }); }
});
app.get('/api/v1/memory/conduct', requireJwtAuth, async (_req: Request, res: Response) => { const r = await pool.query('SELECT * FROM jarvis_conduct_lessons ORDER BY outcome_type, hit_count DESC LIMIT 50;').catch(() => ({ rows: [] as any[] })); return res.json({ success: true, data: r.rows }); });
app.get('/api/v1/memory/consolidation/candidates', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    const r = await pool.query(`
      SELECT LOWER(TRIM(titulo)) AS chave,
             MAX(titulo) AS titulo,
             MAX(conteudo) AS conteudo,
             GREATEST(COUNT(*)::int, MAX(COALESCE(mention_count, 1))::int) AS qtd
      FROM jarvis_episodic_memory
      WHERE created_at >= NOW() - INTERVAL '14 days'
        AND COALESCE(metadata->>'promoted', 'false') <> 'true'
        AND categoria IN ('habito', 'projeto')
      GROUP BY LOWER(TRIM(titulo))
      HAVING COUNT(*) >= 3 OR MAX(COALESCE(mention_count, 1)) >= 3
      ORDER BY qtd DESC
      LIMIT 10;
    `);
    return res.json({ success: true, data: r.rows });
  } catch (err: any) {
    return res.json({ success: true, data: [], warning: err?.message });
  }
});

app.post('/api/v1/memory/consolidation/promote', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { chave, titulo, conteudo } = req.body || {};
    if (!titulo && !conteudo) return res.status(400).json({ success: false, error: 'Título ou conteúdo obrigatório.' });
    const { ingestDocumentToRag } = await import('./services/ragService.js');
    await ingestDocumentToRag(String(conteudo || titulo), {
      title: String(titulo || 'Permanente'),
      category: 'permanente',
      source: 'consolidacao_painel'
    });
    const keyMatch = String(chave || titulo || '').trim().toLowerCase();
    if (keyMatch) {
      await pool.query(
        `UPDATE jarvis_episodic_memory
         SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"promoted":true}'::jsonb
         WHERE LOWER(TRIM(titulo)) = $1;`,
        [keyMatch]
      ).catch(() => {});
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao promover memória.' });
  }
});

app.get('/api/v1/docs-ssh/rag/files', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    const r = await pool.query(`
      SELECT COALESCE(NULLIF(metadata->>'fileName', ''), title, 'Registo Manual #' || id::text) AS doc_name,
             COALESCE(category, 'permanente') AS category,
             COALESCE(metadata->>'embedding_model', 'legado') AS embedding_model,
             COUNT(*)::int AS chunks,
             MAX(created_at) AS last_updated,
             BOOL_OR(COALESCE(metadata->>'fileName', '') <> '') AS is_file,
             MIN(id) AS sample_id,
             LEFT(MIN(content), 220) AS preview
      FROM vector_documents
      WHERE COALESCE(category, '') <> 'contatos'
      GROUP BY 1, 2, 3
      ORDER BY last_updated DESC
      LIMIT 100;
    `);
    return res.json({ success: true, data: r.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.delete('/api/v1/docs-ssh/rag/by-file', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const fileName = String(req.query.fileName || req.body?.fileName || '').trim();
    if (!fileName) return res.status(400).json({ success: false, error: 'fileName obrigatório.' });
    const del = await pool.query("DELETE FROM vector_documents WHERE metadata->>'fileName' = $1;", [fileName]);
    return res.json({ success: true, fileName, deletedChunks: del.rowCount || 0 });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.get('/api/v1/dynamic-db/collections', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT collection_name, COUNT(*) AS total_documents, MAX(created_at) AS last_updated
      FROM dynamic_collections
      GROUP BY collection_name
      ORDER BY last_updated DESC;
    `);
    return res.status(200).json({ success: true, data: result.rows });
  } catch {
    return res.status(200).json({ success: true, data: [] });
  }
});

// 5. Biometria Vocal & Treinamento Voice Match (CRUD de Vozes)
// 5.1 Listar todas as pessoas com voz gravada
app.get('/api/v1/voice-profiles', requireJwtAuth, async (_req: Request, res: Response) => {
  try {
    const profiles = await listVoiceProfiles();
    return res.status(200).json({ success: true, data: profiles });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5.2 Cadastrar ou calibrar mais uma amostra de voz
// 5.2b Importar arquivo(s) de áudio (WhatsApp .ogg/.opus/.m4a/.mp3/.wav) com limpeza e fatiamento automático 256D
app.post('/api/v1/voice-profiles/import-audio', requireJwtAuth, async (req: Request, res: Response) => {
  const { name, role = 'family', files, audioBase64, fileName } = req.body || {};
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    return res.status(400).json({ success: false, error: 'Informe o nome da pessoa antes de importar o áudio.' });
  }
  const safeRole: 'admin' | 'family' | 'guest' =
    role === 'admin' || role === 'guest' ? role : 'family';

  const itemList: Array<{ base64: string; fileName: string }> = Array.isArray(files) && files.length > 0
    ? files.map((f: any, idx: number) => ({
        base64: String(f?.audioBase64 || f?.base64 || ''),
        fileName: String(f?.fileName || f?.name || `audio_${idx + 1}.ogg`)
      }))
    : (audioBase64 ? [{ base64: String(audioBase64), fileName: String(fileName || 'whatsapp.ogg') }] : []);

  if (itemList.length === 0) {
    return res.status(400).json({ success: false, error: 'Nenhum arquivo de áudio enviado.' });
  }

  const runFfmpeg = (args: string[]) =>
    new Promise<number>((resolve) => {
      const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'ignore'] });
      const timer = setTimeout(() => { try { ff.kill('SIGKILL'); } catch {} resolve(-1); }, 20000);
      ff.on('close', (code) => { clearTimeout(timer); resolve(code ?? -1); });
      ff.on('error', () => { clearTimeout(timer); resolve(-1); });
    });

  const tmpFiles: string[] = [];
  let addedSegments = 0;
  let lastEnrolled: any = null;
  const errors: string[] = [];

  try {
    for (let idx = 0; idx < itemList.length; idx++) {
      const rawB64 = itemList[idx].base64.replace(/^data:[^;]+;base64,/i, '').trim();
      if (rawB64.length < 400) {
        errors.push(`${itemList[idx].fileName}: arquivo vazio ou muito curto.`);
        continue;
      }

      const rawExt = path.extname(itemList[idx].fileName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 8) || '.ogg';
      const stamp = `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const inFile = path.join('/tmp', `vp_imp_in_${stamp}${rawExt}`);
      const cleanWav = path.join('/tmp', `vp_imp_clean_${stamp}.wav`);
      tmpFiles.push(inFile, cleanWav);

      await fs.promises.writeFile(inFile, Buffer.from(rawB64, 'base64'));

      // Limpa ruído de fundo, normaliza volume e remove silêncios longos (saída 16kHz Mono PCM16)
      let code = await runFfmpeg([
        '-y', '-i', inFile, '-vn',
        '-af', 'highpass=f=90,lowpass=f=6800,dynaudnorm=f=150:g=11,silenceremove=start_periods=1:start_silence=0.15:start_threshold=-40dB:stop_periods=-1:stop_duration=0.45:stop_threshold=-40dB',
        '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', cleanWav
      ]);

      // Fallback sem silenceremove caso o áudio seja muito baixo/curto
      if (code !== 0 || !fs.existsSync(cleanWav) || fs.statSync(cleanWav).size < 48000) {
        code = await runFfmpeg([
          '-y', '-i', inFile, '-vn',
          '-af', 'highpass=f=90,lowpass=f=6800,dynaudnorm=f=150:g=11',
          '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', cleanWav
        ]);
      }

      if (code !== 0 || !fs.existsSync(cleanWav) || fs.statSync(cleanWav).size < 32000) {
        errors.push(`${itemList[idx].fileName}: não foi possível decodificar fala limpa.`);
        continue;
      }

      // Duração real da voz limpa (16kHz * 2 bytes = 32000 bytes/seg)
      const wavSize = fs.statSync(cleanWav).size;
      const durSec = Math.max(0, (wavSize - 44) / 32000);
      const maxSlices = itemList.length === 1 ? 5 : 3;
      const slices = durSec >= 14 ? Math.min(maxSlices, 5)
        : durSec >= 9.5 ? Math.min(maxSlices, 3)
        : durSec >= 5.5 ? 2
        : 1;

      if (slices === 1) {
        const b64 = (await fs.promises.readFile(cleanWav)).toString('base64');
        try {
          lastEnrolled = await enrollSpeakerVoice(cleanName, b64, safeRole);
          addedSegments++;
        } catch (e: any) {
          errors.push(`${itemList[idx].fileName}: ${e?.message || 'falha na extração 256D'}`);
        }
      } else {
        const sliceLen = Math.min(4.2, Math.max(2.6, durSec / slices));
        const usableSpan = Math.max(0.1, durSec - sliceLen);
        for (let k = 0; k < slices; k++) {
          const startAt = slices > 1 ? (usableSpan * k) / (slices - 1) : 0;
          const segWav = path.join('/tmp', `vp_imp_seg_${stamp}_${k}.wav`);
          tmpFiles.push(segWav);
          const scode = await runFfmpeg([
            '-y', '-ss', startAt.toFixed(2), '-t', sliceLen.toFixed(2),
            '-i', cleanWav, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', segWav
          ]);
          if (scode === 0 && fs.existsSync(segWav) && fs.statSync(segWav).size > 24000) {
            try {
              const segB64 = (await fs.promises.readFile(segWav)).toString('base64');
              lastEnrolled = await enrollSpeakerVoice(cleanName, segB64, safeRole);
              addedSegments++;
            } catch {}
          }
        }
      }
    }

    if (addedSegments === 0) {
      return res.status(400).json({
        success: false,
        error: errors[0] || 'Não foi possível extrair assinatura vocal (envie um áudio com pelo menos 2 segundos de fala limpa).'
      });
    }

    console.log(`📂 [VoiceImport] ${addedSegments} assinatura(s) 256D importada(s) para ${cleanName} (${safeRole}). Total=${lastEnrolled?.samplesCount || addedSegments}`);
    return res.status(200).json({
      success: true,
      data: {
        ...(lastEnrolled || { name: cleanName, role: safeRole }),
        importedSegments: addedSegments,
        filesProcessed: itemList.length,
        warnings: errors
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao importar áudio.' });
  } finally {
    for (const f of tmpFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
    }
  }
});

app.post('/api/v1/voice-profiles/enroll', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { name, role = 'family', audioPayload } = req.body || {};
    if (!name || !audioPayload) {
      return res.status(400).json({
        success: false,
        error: 'Nome e amostra de áudio são obrigatórios.'
      });
    }
    const enrolled = await enrollSpeakerVoice(String(name), String(audioPayload), role);
    return res.status(200).json({ success: true, data: enrolled });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5.3 Excluir perfil de voz cadastrado
app.delete('/api/v1/voice-profiles/:id', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const removed = await deleteVoiceProfile(id);
    return res.status(200).json({ success: removed });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5.4 Trava Global de Silêncio (enquanto grava áudio no painel, celular/TV ficam calados)
let globalVoiceRecordingLockUntil = 0;
let activeVoiceEnrollSession: {
  name: string;
  role: 'admin' | 'family' | 'guest';
  targetSamples: number;
  collected: number;
  expiresAt: number;
} | null = null;

app.post('/api/v1/voice-profiles/recording-lock', requireDeviceOrJwtAuth, (req: Request, res: Response) => {
  const active = req.body?.active !== false;
  if (!active) {
    globalVoiceRecordingLockUntil = 0;
  } else {
    const durMs = Math.min(60000, Math.max(5000, Number(req.body?.durationMs || 20000)));
    globalVoiceRecordingLockUntil = Date.now() + durMs;
  }
  return res.json({ success: true, lockedUntil: globalVoiceRecordingLockUntil });
});

// 5.5 Janela de Cadastro Multi-Dispositivo (permite gravar esposa/família direto no S25, TV ou PC sem distorção do Chrome)
app.get('/api/v1/voice-profiles/enroll-session', requireDeviceOrJwtAuth, (_req: Request, res: Response) => {
  if (activeVoiceEnrollSession && Date.now() > activeVoiceEnrollSession.expiresAt) {
    activeVoiceEnrollSession = null;
  }
  return res.json({ success: true, session: activeVoiceEnrollSession });
});

app.post('/api/v1/voice-profiles/enroll-session', requireJwtAuth, (req: Request, res: Response) => {
  const { action = 'start', name = '', role = 'family', targetSamples = 3, durationSec = 90 } = req.body || {};
  if (action === 'cancel' || action === 'stop') {
    activeVoiceEnrollSession = null;
    return res.json({ success: true, session: null });
  }
  const cleanName = String(name).trim();
  if (!cleanName) return res.status(400).json({ success: false, error: 'Informe o nome da pessoa.' });
  const safeRole = role === 'admin' || role === 'guest' ? role : 'family';
  activeVoiceEnrollSession = {
    name: cleanName,
    role: safeRole,
    targetSamples: Math.max(1, Math.min(6, Number(targetSamples) || 3)),
    collected: 0,
    expiresAt: Date.now() + Math.max(30, Math.min(180, Number(durationSec) || 90)) * 1000
  };
  console.log(`🎙️ [VoiceEnrollSession] Aberta para ${cleanName} (${safeRole}) por ${durationSec}s.`);
  return res.json({ success: true, session: activeVoiceEnrollSession });
});

// 6. Áudio & Voz do JARVIS
// Gravação de áudio de referência para voz

app.get('/api/v1/audio/voice-settings', requireDeviceOrJwtAuth, async (_req: Request, res: Response) => {
  const d = { voice: 'pt-BR-AntonioNeural', rate: '+8%', pitch: '-4Hz', mode: 'edge' };
  try {
    const cp = path.join(process.cwd(), 'assets', 'voices', 'voice_config.json');
    const sp = path.join(process.cwd(), 'assets', 'voices', 'jarvis_reference.wav');
    const cur = fs.existsSync(cp) ? { ...d, ...JSON.parse(fs.readFileSync(cp, 'utf8')) } : d;
    return res.status(200).json({ success: true, data: { ...cur, hasClonedSample: fs.existsSync(sp) } });
  } catch { return res.status(200).json({ success: true, data: { ...d, hasClonedSample: false } }); }
});

app.post('/api/v1/audio/voice-settings', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { voice = 'pt-BR-AntonioNeural', rate = '+8%', pitch = '-4Hz', mode = 'edge' } = req.body || {};
    const dir = path.join(process.cwd(), 'assets', 'voices');
    await fs.promises.mkdir(dir, { recursive: true });
    const payload = { voice, rate, pitch, mode };
    await fs.promises.writeFile(path.join(dir, 'voice_config.json'), JSON.stringify(payload, null, 2));
    await pool.query(
      `INSERT INTO system_configs (key, value, updated_at)
       VALUES ('jarvis_voice_settings', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();`,
      [JSON.stringify(payload)]
    ).catch(() => {});
    try {
      const cacheDir = '/tmp/jarvis_tts_cache';
      if (fs.existsSync(cacheDir)) {
        for (const fn of fs.readdirSync(cacheDir)) {
          if (fn.endsWith('.mp3')) { try { fs.unlinkSync(path.join(cacheDir, fn)); } catch {} }
        }
      }
    } catch {}
    return res.status(200).json({ success: true, data: payload });
  } catch (err: any) { return res.status(500).json({ success: false, error: err.message }); }
});

app.get('/api/v1/audio/voice-sample', requireDeviceOrJwtAuth, (_req: Request, res: Response) => {
  const samplePath = path.join(process.cwd(), 'assets', 'voices', 'jarvis_reference.wav');
  if (!fs.existsSync(samplePath)) {
    return res.status(404).json({ success: false, error: 'Nenhuma amostra gravada ainda.' });
  }
  res.setHeader('Content-Type', 'audio/wav');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.sendFile(samplePath);
});

app.post('/api/v1/audio/voice-sample', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { audioBase64 } = req.body || {};
    if (!audioBase64) return res.status(400).json({ success: false, error: 'Áudio vazio.' });
    const voicesDir = path.join(process.cwd(), 'assets', 'voices');
    await fs.promises.mkdir(voicesDir, { recursive: true });
    const samplePath = path.join(voicesDir, 'jarvis_reference.wav');
    const rawTmp = path.join(voicesDir, `raw_${Date.now()}.bin`);
    const cleanB64 = String(audioBase64).replace(/^data:audio\/[a-zA-Z0-9+;=-]+;base64,/, '').trim();
    await fs.promises.writeFile(rawTmp, Buffer.from(cleanB64, 'base64'));
    await new Promise<void>((resolve) => {
      const ff = spawn('ffmpeg', ['-y', '-i', rawTmp, '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', samplePath]);
      const t = setTimeout(() => { try { ff.kill('SIGKILL'); } catch {} resolve(); }, 8000);
      ff.on('close', (code) => {
        clearTimeout(t);
        if (code !== 0) { try { fs.copyFileSync(rawTmp, samplePath); } catch {} }
        try { fs.unlinkSync(rawTmp); } catch {}
        resolve();
      });
    });
    return res.status(200).json({
      success: true,
      hasClonedSample: true,
      sampleUrl: `/api/v1/audio/voice-sample?t=${Date.now()}`,
      message: 'Amostra de voz gravada e convertida para WAV com sucesso!'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Síntese de fala offline / TTS
app.post('/api/v1/audio/speak', requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
    try {
      const _haUrl = (process.env.HOME_ASSISTANT_URL || 'http://127.0.0.1:8123').replace(/\/$/, '');
      const _haTok = (process.env.HOME_ASSISTANT_TOKEN || '').replace(/^Bearer\s+/i, '').trim();
      const _b = req.body || {};
      if (_b.entity_id && _b.message) {
        const _alexaRes = await fetch(`${_haUrl}/api/services/notify/alexa_media`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${_haTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: String(_b.message),
            target: [String(_b.entity_id)],
            data: { type: 'tts' }
          }),
          signal: AbortSignal.timeout(8000)
        });
        if (_alexaRes.ok) {
          return res.json({ success: true, provider: 'alexa_media', entity_id: _b.entity_id, message: 'Mensagem enviada para a Alexa.' });
        }
      }
    } catch (_e) {}

  try {
    const { text, mode = 'auto', voice = '', rate = '', pitch = '' } = req.body || {};
    if (!text) return res.status(400).json({ success: false, error: 'Texto obrigatório.' });

    const cleanText = String(text)
      .replace(/```[\s\S]*?```/g, 'bloco de código na tela.')
      .replace(/\(?\*{1,4}\s*\+?\d[\d\s().-]{6,}\*{0,4}\)?/g, 'o número cadastrado')
      .replace(/\+?55\s*\(?\d{2}\)?\s*9?\d{4}[-\s]?\d{4}/g, 'o número cadastrado')
      .replace(/[*#_`~>|]+/g, ' ')
      .replace(/\b(\w+(?:\s+\w+){0,2})(?:\s+\1){1,}\b/gi, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 900);

    const ttsOut = await synthesizeWithRamTtsWorker(cleanText, {
      mode: String(mode),
      voice: String(voice),
      rate: String(rate),
      pitch: String(pitch)
    });
    if (ttsOut.success && ttsOut.audioBase64) {
      return res.status(200).json(ttsOut);
    }
    return res.status(500).json({ success: false, error: ttsOut.error || 'Falha ao sintetizar áudio.' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});


app.post('/api/v1/audio/stream-speak', requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const { text, streamId, mode = 'auto', voice = '', rate = '', pitch = '' } = req.body || {};
    if (!text) return res.status(400).json({ success: false, error: 'Texto obrigatório.' });
    const out = await streamTextSentencesToWs(String(text), streamId || `vs_${Date.now()}`, { mode, voice, rate, pitch });
    return res.status(200).json({ success: true, ...out });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro no streaming de voz.' });
  }
});

app.get('/api/v1/dynamic-db/collections/:name', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      'SELECT * FROM dynamic_collections WHERE collection_name = $1 ORDER BY id DESC LIMIT 100;',
      [req.params.name]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/v1/prompts/versions/:slug', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      'SELECT * FROM prompt_versions WHERE target_slug = $1 ORDER BY id DESC LIMIT 20;',
      [req.params.slug]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch {
    return res.status(200).json({ success: true, data: [] });
  }
});

// 6.1 Preferências de Modos & Áudio (Sincronização App Android + Web)
const DEFAULT_USER_PREFS = {
  listen_screen_off: true,
  sensors_master_enabled: true,
  ...UNIVERSAL_WEARABLE_DEFAULTS,
  sensors_inject_llm_context: false,
  sensors_zero_token_queries: true,
  sensors_watch_biometrics: true,
  sensors_health_connect_ring: false,
  sensors_glasses_audio_imu: false,
  sensors_phone_environment: true,
  sensors_sync_interval_min: 15,
  sensors_person_name: 'Matheus',
  sensors_water_goal_ml: 2500,
  sensors_steps_goal: 8000,
    sensors_calories_goal: 500,
  bio_hr_enabled: true,
  bio_hr_mode: 'live_24h',
  bio_activity_enabled: true,
  bio_activity_mode: 'workout_only',
  bio_sleep_enabled: true,
  bio_sleep_mode: 'auto_night',
  bio_extra_enabled: true,
  bio_extra_mode: 'auto_night',
  bio_ecg_enabled: true,
  bio_ecg_mode: 'manual_only',
    bio_history_retention_days: 730,
  bio_storage_profile: 'high_res',
  bio_intraday_retention_days: 30,
  bio_bpm_delta_threshold: 5,
  bio_heartbeat_min: 15,
  bio_daily_point_cap: 360,
  listen_only_unlocked: false,
  listen_only_app_open: false,
  push_to_talk_only: false,
  silent_text_only: false,
  chime_enabled: true,
  edge_glow_enabled: true,
  wake_screen_on_call: true,
  privacy_lock_camera: false,
  continuous_chat_seconds: 15,
  mic_sensitivity: 'balanced'
};

let _cachedGroqKey = '';
let _cachedGroqKeyAt = 0;

async function getGroqApiKeyCached(): Promise<string> {
  const envKey = (process.env.GROQ_API_KEY || '').trim();
  if (envKey) return envKey;
  if (_cachedGroqKey && (Date.now() - _cachedGroqKeyAt) < 300000) return _cachedGroqKey;
  const findGsk = (obj: any): string => {
    if (!obj) return '';
    if (typeof obj === 'string') {
      const s = decryptSecret(obj.trim());
      return /^gsk_[A-Za-z0-9_]{20,}$/.test(s) ? s : '';
    }
    if (Array.isArray(obj)) {
      for (const item of obj) { const f = findGsk(item); if (f) return f; }
      return '';
    }
    if (typeof obj === 'object') {
      for (const v of Object.values(obj)) { const f = findGsk(v); if (f) return f; }
    }
    return '';
  };
  try {
    const rSys = await pool.query("SELECT value FROM system_configs WHERE key IN ('brain_llm_config', 'llm_config', 'api_keys');");
    for (const row of (rSys.rows || [])) {
      const found = findGsk(row.value);
      if (found) { _cachedGroqKey = found; _cachedGroqKeyAt = Date.now(); return _cachedGroqKey; }
    }
    const rConn = await pool.query("SELECT config FROM external_connectors WHERE LOWER(provider_key) LIKE '%groq%';").catch(() => ({ rows: [] as any[] }));
    for (const row of (rConn.rows || [])) {
      const found = findGsk(row.config);
      if (found) { _cachedGroqKey = found; _cachedGroqKeyAt = Date.now(); return _cachedGroqKey; }
    }
  } catch {}
  return '';
}

const TS_WAKE_FIX_RE = /\b(jar\s*vis|jair\s*viz|iarvis|yarvis|djarvis|jarbas|jarves|jaives|javes|darvis|charvis|carvis|garvis|jaires|jairbis|jarlb[iy]s?|jaips|gerbis)\b/gi;
const TS_HALLUCINATION_RE = /^(o que [eé] o problema\??|o que [eé] isso\??|[eé],?\s*[eé]\.?|ah,?\s*ah\!?|n[aã]o [eé]\??|obrigad[oa]\.?|legendas.*|amara\.org.*|inscreva-se.*|tchau\.?|sil[eê]ncio\.?|you\.?|thank you\.?|bye\.?|am[eé]m\.?|t[aá]\.?|[.\s!?,-]+)$/i;

function postCleanTranscript(raw: string): string {
  const txt = String(raw || '').trim();
  if (!txt) return '';
  const words = txt.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length > 6 && new Set(words).size <= 2) return '';
  if (TS_HALLUCINATION_RE.test(txt)) return '';
  return txt.replace(TS_WAKE_FIX_RE, 'Jarvis').trim();
}

const _lastReplyByDevice = new Map<string, { text: string; at: number }>();

function isLikelyAcousticEcho(devKey: string, heardText: string): boolean {
  const last = _lastReplyByDevice.get(devKey);
  if (!last || (Date.now() - last.at) > 25000) return false;
  const clean = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ');
  const hWords = clean(heardText).split(/\s+/).filter((w) => w.length >= 3);
  if (hWords.length < 2) return false;
  const rSet = new Set(clean(last.text).split(/\s+/).filter((w) => w.length >= 3));
  let hits = 0;
  for (const w of hWords) if (rSet.has(w)) hits++;
  return (hits / hWords.length) >= 0.45;
}

async function transcribeFastWithGroqOrLocal(audioBase64: string): Promise<{ text: string; engine: string }> {
  const groqKey = await getGroqApiKeyCached();
  if (groqKey && process.env.GROQ_WHISPER_ENABLED === 'true') {
    try {
      const cleanB64 = audioBase64.replace(/^data:audio\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
      const buf = Buffer.from(cleanB64, 'base64');
      if (buf.length > 800) {
        const isWav = buf.length >= 4 && buf.toString('utf8', 0, 4) === 'RIFF';
        const isM4a = buf.length >= 8 && buf.toString('utf8', 4, 8) === 'ftyp';
        const mime = isWav ? 'audio/wav' : (isM4a ? 'audio/mp4' : 'audio/webm');
        const fname = isWav ? 'turn.wav' : (isM4a ? 'turn.m4a' : 'turn.webm');
        const form = new FormData();
        form.append('file', new Blob([buf], { type: mime }), fname);
        form.append('model', 'whisper-large-v3-turbo');
        form.append('language', 'pt');
        form.append('temperature', '0');
        form.append('prompt', 'Jarvis, Oi Jarvis, Matheus, Estéfana, Yarin, acender luz, apagar luz, ar-condicionado, quarto do casal, sala, WhatsApp.');
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5000);
        const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${groqKey}` },
          body: form,
          signal: ctrl.signal
        });
        clearTimeout(t);
        if (!r.ok) {
          const errTxt = await r.text().catch(() => '');
          console.warn(`⚠️ [GroqWhisper] HTTP ${r.status}: ${errTxt.slice(0, 140)}`);
        } else {
          const j: any = await r.json();
          const txt = postCleanTranscript(String(j?.text || ''));
          if (txt) return { text: txt, engine: 'groq-whisper-large-v3-turbo' };
        }
      }
    } catch {}
  }
  const whisperModel = process.env.WHISPER_MODEL_SIZE || 'base';
  const trJson = await transcribeWithLocalWhisper(audioBase64, whisperModel);
  if (!trJson?.text && trJson?.error) console.warn('⚠️ [VoiceTurn/Whisper]:', trJson.error);
  return { text: postCleanTranscript(String(trJson?.text || '')), engine: trJson?.engine || 'faster-whisper-local' };
}

app.post('/api/v1/voice/turn', requireDeviceOrJwtAuth, async (req, res) => {
  try {
    const { audioBase64, requireWakeWord, identityToken, sessionId, deviceId, deviceToken, deviceName, deviceType, modelInfo } = req.body || {};
    if (!audioBase64) return res.status(400).json({ success: false, error: 'audioBase64 ausente' });
    if (Date.now() < globalVoiceRecordingLockUntil) {
      return res.json({ success: true, woke: false, ignored: true, reason: 'panel_recording_lock', transcript: '', reply: '' });
    }

    const authDev = (req as any).device;
    const originDevice = authDev ? {
      deviceId: authDev.device_id,
      customName: authDev.custom_name,
      deviceType: authDev.device_type || deviceType || 'phone',
      platform: authDev.platform || 'android',
      modelInfo: authDev.model_info || modelInfo || '',
      ownerProfile: authDev.owner_profile || identityToken || 'Matheus-Admin',
      isPrimary: Boolean(authDev.is_primary),
      verified: true,
      sourceChannel: 'android_voice_service'
    } : {
      deviceId: String(deviceId || 'unknown_voice_device'),
      customName: String(deviceName || deviceId || 'Dispositivo de Voz'),
      deviceType: String(deviceType || 'phone'),
      platform: 'android',
      modelInfo: String(modelInfo || ''),
      ownerProfile: String(identityToken || 'Matheus-Admin'),
      isPrimary: Boolean((req as any).user?.role === 'admin'),
      verified: Boolean((req as any).user),
      sourceChannel: 'voice_turn'
    };

    const isAdminDev = Boolean(originDevice.verified && (originDevice.isPrimary || (req as any).user?.role === 'admin' || /^matheus[-_\s]?admin$/i.test(String(originDevice.ownerProfile || '').trim())));
    const hasGroq = Boolean(await getGroqApiKeyCached());
    if (requireWakeWord !== false && !hasGroq && isOllamaBusy()) {
      return res.json({ success: true, woke: false, skippedBusy: true, transcript: '', reply: '', originDevice });
    }

    const rawWavBuf = Buffer.from(String(audioBase64).replace(/^data:audio\/[a-zA-Z0-9+.-]+;base64,/, ''), 'base64');
    const isRawWav = rawWavBuf.length >= 4 && rawWavBuf.toString('utf8', 0, 4) === 'RIFF';
    if (rawWavBuf.length < (isRawWav ? 6000 : 1200)) return res.json({ success: true, woke: false, transcript: '', reply: '', originDevice });

    // Se a janela de cadastro multi-dispositivo estiver aberta, grava direto no perfil da pessoa (sem distorção de navegador)
    if (activeVoiceEnrollSession && Date.now() < activeVoiceEnrollSession.expiresAt) {
      const sess = activeVoiceEnrollSession;
      try {
        const enrolled = await enrollSpeakerVoice(sess.name, String(audioBase64), sess.role);
        sess.collected += 1;
        const done = sess.collected >= sess.targetSamples;
        const msg = done
          ? `Cadastro de voz concluído para ${sess.name}! ${enrolled.samplesCount} amostras gravadas com sucesso.`
          : `Amostra ${sess.collected} de ${sess.targetSamples} gravada para ${sess.name}. Pode falar mais uma frase normal.`;
        if (done) activeVoiceEnrollSession = null;
        else sess.expiresAt = Date.now() + 75000;
        const ttsOut = await synthesizeWithRamTtsWorker(msg).catch(() => null);
        return res.json({
          success: true,
          woke: true,
          enrolled: true,
          transcript: `[Cadastro ${sess.name} ${sess.collected}/${sess.targetSamples}]`,
          reply: msg,
          audioBase64: ttsOut?.audioBase64 || '',
          originDevice
        });
      } catch (enErr: any) {
        const retryMsg = `Fala muito curta para ${sess.name}. Fale uma frase completa de 3 segundos.`;
        const ttsOut = await synthesizeWithRamTtsWorker(retryMsg).catch(() => null);
        return res.json({ success: true, woke: true, transcript: '', reply: retryMsg, audioBase64: ttsOut?.audioBase64 || '', originDevice });
      }
    } else if (activeVoiceEnrollSession) {
      activeVoiceEnrollSession = null;
    }

    const tr = await transcribeFastWithGroqOrLocal(String(audioBase64));
    const transcript = tr.text;
    const normCheck = transcript.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const quickWake = /\b(jarvis|javis|jarves|jaives|javes|iarvis|yarvis|djarvis|jarbas|carvis|garvis|jar\s*vis|ja\s*vis)\b/.test(normCheck);

    let bio: any = null;
    if (transcript && (requireWakeWord === false || quickWake)) {
      bio = await Promise.race([
        runCpuBoundTask('bio', () => identifySpeaker(String(audioBase64), {
          trustedAdminChannel: isAdminDev,
          hasWakeWord: quickWake
        })).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 2500))
      ]);
    }

    console.log(`[VoiceTurn | ${originDevice.customName} (${originDevice.deviceType}) | ${tr.engine}] Ouviu: "${transcript}" (Bio: ${bio ? `${bio.name}:${bio.confidence}` : 'fast-skip'})`);

    const echoKey = originDevice.deviceId || sessionId || 'global';
    if (transcript && isLikelyAcousticEcho(echoKey, transcript)) {
      console.log(`🔇 [VoiceTurn | ${originDevice.customName}] Eco acústico descartado.`);
      return res.status(200).json({ success: true, ignored: true, reason: 'acoustic_echo', originDevice });
    }

    if (!transcript) return res.json({ success: true, woke: false, transcript: '', reply: '', originDevice });

    if (requireWakeWord !== false && !quickWake) {
      return res.json({ success: true, woke: false, transcript, reply: '', originDevice });
    }

    const cleanPrompt = transcript
      .replace(/^(oi|olá|ola|ei|e|hey|ok|fala|e\s*a[ií])?[,\s.-]*(jarvis|j[aá]vis|jarves|jaives|javes|iarvis|yarvis|djarvis|jarbas|carvis|garvis|j\.a\.r\.v\.i\.s\.?)\s*[,\s:!?-]*/i, '')
      .trim();
    if (!cleanPrompt) {
      return res.json({ success: true, woke: true, transcript, reply: '', originDevice });
    }

    if (bio && bio.lockEnabled && bio.hasRegisteredProfiles && !bio.identified) {
      console.log(`🛡️ [VoiceTurn | ${originDevice.customName}] Voz não cadastrada bloqueada (score=${bio.confidence}, pitch=${bio.pitchHz || 0}Hz): "${transcript}"`);
      return res.json({ success: true, woke: false, ignored: true, reason: 'voice_lock_unregistered', transcript, reply: '', originDevice });
    }

    // Comando de voz exclusivo do Admin para abrir cadastro multi-dispositivo de familiares
    const enrollCmdMatch = cleanPrompt.match(/(?:ativar\s+)?(?:cadastrar|gravar|treinar|registrar)\s+(?:a\s+)?voz\s+(?:d[aoe]|para|de)\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,30})/i);
    if (enrollCmdMatch && (bio?.role === 'admin' || (!bio?.hasRegisteredProfiles && isAdminDev))) {
      const rawTarget = enrollCmdMatch[1].trim();
      const targetName = rawTarget.charAt(0).toUpperCase() + rawTarget.slice(1).toLowerCase();
      activeVoiceEnrollSession = {
        name: targetName,
        role: 'family',
        targetSamples: 3,
        collected: 0,
        expiresAt: Date.now() + 90000
      };
      const msg = `Modo cadastro de voz ativado por 90 segundos para ${targetName}. Peça para falar 3 frases normais neste aparelho ou na TV.`;
      const ttsOut = await synthesizeWithRamTtsWorker(msg).catch(() => null);
      return res.json({ success: true, woke: true, transcript, reply: msg, audioBase64: ttsOut?.audioBase64 || '', originDevice });
    }

    const resolvedIdentity =
      bio && bio.identified
        ? (bio.role === 'admin' ? `${bio.name}-Admin` : bio.name)
        : (bio && bio.hasRegisteredProfiles ? 'Convidado' : (originDevice.ownerProfile || identityToken || 'Matheus-Admin'));

    const ingJson: any = await processarExecucaoWorkflowComCache(
      resolvedIdentity,
      cleanPrompt,
      sessionId || 'sess_main_admin',
      {
        type: 'voice_or_text',
        inputSource: 'android_voice_service',
        deviceId: originDevice.deviceId,
        deviceToken: deviceToken || '',
        originDevice,
        speakerName: bio?.identified ? bio.name : undefined,
        prompt: cleanPrompt,
        textPrompt: cleanPrompt
      }
    );

    const reply = String(ingJson?.data?.response || ingJson?.response || 'Pronto.').trim();
    if (reply) _lastReplyByDevice.set(echoKey, { text: reply, at: Date.now() });

    const wantChunkedAudio = Boolean(req.body?.chunkedAudio);
    let replyAudioB64 = '';
    let remainingChunks: string[] = [];

    if (reply) {
      try {
        const chunks = splitIntoSpeechSentences(reply);
        if (wantChunkedAudio && chunks.length > 1) {
          const firstOut = await synthesizeWithRamTtsWorker(chunks[0]);
          if (firstOut?.success && firstOut?.audioBase64) {
            replyAudioB64 = String(firstOut.audioBase64);
          }
          remainingChunks = chunks.slice(1);
          // Pre-aquece o cache na VM em background para os proximos chunks chegarem instantaneamente no celular
          void (async () => {
            for (const c of remainingChunks) {
              await synthesizeWithRamTtsWorker(c).catch(() => {});
            }
          })();
        } else if (chunks.length > 1) {
          const bufs: Buffer[] = [];
          for (let ci = 0; ci < chunks.length; ci++) {
            const out = await synthesizeWithRamTtsWorker(chunks[ci]).catch(() => ({ success: false, audioBase64: '' }));
            if (out?.success && out?.audioBase64) {
              let b = Buffer.from(String(out.audioBase64), 'base64');
              if (ci > 0 && b.length > 10 && b.toString('ascii', 0, 3) === 'ID3') {
                const sz = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
                if (10 + sz < b.length) b = b.subarray(10 + sz);
              }
              bufs.push(b);
            }
          }
          if (bufs.length > 0) replyAudioB64 = Buffer.concat(bufs).toString('base64');
        } else {
          const ttsOut = await synthesizeWithRamTtsWorker(chunks[0] || reply);
          if (ttsOut?.success && ttsOut?.audioBase64) {
            replyAudioB64 = String(ttsOut.audioBase64);
          }
        }
      } catch (ttsErr: any) {
        console.warn('[VoiceTurn] Falha no TTS em RAM:', ttsErr?.message || ttsErr);
      }
    }

    console.log(`[VoiceTurn | ${originDevice.customName}] Respondendo (${reply.length} chars | chunk0=${replyAudioB64.length} b64 | extraChunks=${remainingChunks.length}): "${reply.slice(0, 120)}"`);
    return res.json({ success: true, woke: true, transcript, reply, audioBase64: replyAudioB64, remainingChunks, originDevice });
  } catch (e: any) {
    console.error('[VoiceTurn] Erro:', e?.message || e);
    return res.status(500).json({ success: false, error: e?.message || 'Erro interno' });
  }
});



// --- HUB DE BIO-TELEMETRIA & SENSORES (0 TOKENS | REAPROVEITA dynamic_collections) ---
function sanitizeBioText(v: any, maxLen = 120): string {
  return String(v || '').replace(/[\r\n\[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
function capMapSize<K, V>(m: Map<K, V>, max = 500) {
  while (m.size > max) {
    const firstKey = m.keys().next().value;
    if (firstKey === undefined) break;
    m.delete(firstKey);
  }
}
const latestWearableCache = new Map<string, any>();

function getLocalDateKeyBR(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Campo_Grande' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function readLocalSensorPrefs(): any {
  try {
    const assetsPrefsPath = path.join(process.cwd(), 'assets', 'user_preferences.json');
    const prefsPath = fs.existsSync(assetsPrefsPath) ? assetsPrefsPath : path.join(process.cwd(), 'user_preferences.json');
    if (fs.existsSync(prefsPath)) {
      return { ...DEFAULT_USER_PREFS, ...JSON.parse(fs.readFileSync(prefsPath, 'utf-8')) };
    }
  } catch {}
  return { ...DEFAULT_USER_PREFS };
}

async function listAllWearableRecords(): Promise<any[]> {
  try {
    const r = await pool.query(
      `SELECT event_id, document_data FROM dynamic_collections
       WHERE collection_name = 'wearable_sensors'
       ORDER BY created_at DESC LIMIT 40;`
    );
    if (r.rows.length > 0) {
      return r.rows.map((row: any) => ({ ...(row.document_data || {}), eventKey: row.event_id }));
    }
  } catch {}
  return Array.from(latestWearableCache.entries()).map(([eventKey, val]) => ({ ...val, eventKey }));
}

async function upsertWearableRecord(eventKey: string, entry: any): Promise<void> {
  try {
    if (entry && entry.metrics && entry.sourceType !== 'manual_daily') {
      let prev = latestWearableCache.get(eventKey);
      if (!prev) {
        const r = await pool.query(
          `SELECT document_data FROM dynamic_collections WHERE collection_name = 'wearable_sensors' AND event_id = $1 LIMIT 1;`,
          [eventKey]
        ).catch(() => ({ rows: [] as any[] }));
        if (r.rows[0]?.document_data) prev = r.rows[0].document_data;
      }
      if (prev?.metrics) {
        const pm = prev.metrics;
        const nm = entry.metrics;
        const prevMs = new Date(pm.bpm_measured_at || prev.recordedAt || 0).getTime();
        const fresh6h = Number.isFinite(prevMs) && (Date.now() - prevMs) <= 6 * 60 * 60 * 1000;
        if (nm.heart_rate_bpm != null) {
          nm.bpm_measured_at = entry.recordedAt || new Date().toISOString();
        } else if (pm.heart_rate_bpm != null && fresh6h) {
          nm.heart_rate_bpm = pm.heart_rate_bpm;
          nm.bpm_measured_at = pm.bpm_measured_at || prev.recordedAt;
        }
        const sameDay = String(prev.recordedAt || '').slice(0, 10) === String(entry.recordedAt || '').slice(0, 10);
        if (sameDay && Number(pm.steps_today || 0) > Number(nm.steps_today || 0)) {
          nm.steps_today = pm.steps_today;
        }
        for (const k of ['resting_hr_bpm', 'spo2_pct', 'hrv_ms', 'skin_temp_c', 'blood_pressure_sys', 'blood_pressure_dia', 'sleep_hours', 'sleep_quality']) {
          if (nm[k] == null && pm[k] != null && fresh6h) nm[k] = pm[k];
        }
      } else if (entry.metrics.heart_rate_bpm != null) {
        entry.metrics.bpm_measured_at = entry.recordedAt || new Date().toISOString();
      }
    }
  } catch {}

  latestWearableCache.set(eventKey, entry);
  capMapSize(latestWearableCache, 500);
  await pool.query(
    `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
     VALUES ('wearable_sensors', $1, $2::jsonb, $3, 'SYNCED')
     ON CONFLICT (event_id) DO UPDATE
     SET document_data = EXCLUDED.document_data,
         webhook_source = EXCLUDED.webhook_source,
         created_at = NOW();`,
    [eventKey, JSON.stringify(entry), entry.sourceType || 'other']
  ).catch(() => {});
}

async function buildPeopleBioSummary(): Promise<any[]> {
  const prefs = readLocalSensorPrefs();
  const defaultPerson = String(prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';
  const waterGoal = Number(prefs.sensors_water_goal_ml || 2500);
  const stepsGoal = Number(prefs.sensors_steps_goal || 8000);
  const caloriesGoal = Number(prefs.sensors_calories_goal || 500);
  const today = getLocalDateKeyBR();

  const records = await listAllWearableRecords();
  const byPerson = new Map<string, any>();

  const ensurePerson = (name: string) => {
    const key = name.toLowerCase();
    if (!byPerson.has(key)) {
      byPerson.set(key, {
        personName: name,
        updatedAt: null,
        goals: { water_ml: waterGoal, steps: stepsGoal, calories_kcal: caloriesGoal },
        vitals: {
          heart_rate_bpm: null,
          resting_hr_bpm: null,
          spo2_pct: null,
          stress_level: null,
          steps_today: 0,
          calories_kcal: 0,
          active_minutes: 0,
          distance_km: 0,
          activity_type: 'Repouso',
          sleep_hours: null,
          sleep_quality: null,
          water_ml: 0,
          battery_pct: null,
          charging: false,
          light_lux: null
        },
        devices: []
      });
    }
    return byPerson.get(key);
  };

  ensurePerson(defaultPerson);

  for (const rec of records) {
    const pName = String(rec.personName || defaultPerson).trim() || defaultPerson;
    const p = ensurePerson(pName);
    const m = rec.metrics || {};

    if (!p.updatedAt || (rec.recordedAt && rec.recordedAt > p.updatedAt)) {
      p.updatedAt = rec.recordedAt || p.updatedAt;
    }

    if (rec.sourceType !== 'manual_daily') {
      p.devices.push({
        eventKey: rec.eventKey,
        deviceId: rec.deviceId,
        deviceName: rec.deviceName || rec.deviceId,
        sourceType: rec.sourceType || 'other',
        recordedAt: rec.recordedAt,
        metrics: m
      });
    }

    if (m.heart_rate_bpm != null && p.vitals.heart_rate_bpm == null) p.vitals.heart_rate_bpm = Number(m.heart_rate_bpm);
    if (m.resting_hr_bpm != null && p.vitals.resting_hr_bpm == null) p.vitals.resting_hr_bpm = Number(m.resting_hr_bpm);
    if (m.spo2_pct != null && p.vitals.spo2_pct == null) p.vitals.spo2_pct = Number(m.spo2_pct);
    if (m.stress_level != null && p.vitals.stress_level == null) p.vitals.stress_level = m.stress_level;

    const stepsVal = Number(m.steps_today ?? m.steps_since_boot ?? 0);
    if (stepsVal > p.vitals.steps_today) p.vitals.steps_today = stepsVal;

    const kcalVal = Number(m.calories_kcal ?? 0);
    if (kcalVal > p.vitals.calories_kcal) p.vitals.calories_kcal = kcalVal;

    const activeVal = Number(m.active_minutes ?? 0);
    if (activeVal > p.vitals.active_minutes) p.vitals.active_minutes = activeVal;

    const distVal = Number(m.distance_km ?? 0);
    if (distVal > p.vitals.distance_km) p.vitals.distance_km = distVal;

    if (m.activity_type && p.vitals.activity_type === 'Repouso') p.vitals.activity_type = String(m.activity_type);
    if (m.sleep_hours != null && p.vitals.sleep_hours == null) p.vitals.sleep_hours = Number(m.sleep_hours);
    if (m.sleep_quality && !p.vitals.sleep_quality) p.vitals.sleep_quality = String(m.sleep_quality);

    if (m.water_ml != null) {
      if (!m.dateKey || m.dateKey === today) {
        p.vitals.water_ml = Math.max(p.vitals.water_ml, Number(m.water_ml));
      }
    }
    if (m.battery_pct != null && p.vitals.battery_pct == null) {
      p.vitals.battery_pct = Number(m.battery_pct);
      p.vitals.charging = Boolean(m.charging);
    }
    if (m.light_lux != null && p.vitals.light_lux == null) p.vitals.light_lux = Number(m.light_lux);
      if (m.blood_pressure_sys != null && p.vitals.blood_pressure_sys == null) p.vitals.blood_pressure_sys = Number(m.blood_pressure_sys);
      if (m.blood_pressure_dia != null && p.vitals.blood_pressure_dia == null) p.vitals.blood_pressure_dia = Number(m.blood_pressure_dia);
      if (m.temperature_c != null && p.vitals.temperature_c == null) p.vitals.temperature_c = Number(m.temperature_c);
      if (m.respiratory_rate != null && p.vitals.respiratory_rate == null) p.vitals.respiratory_rate = Number(m.respiratory_rate);
      if (m.glucose_mg_dl != null && p.vitals.glucose_mg_dl == null) p.vitals.glucose_mg_dl = Number(m.glucose_mg_dl);
      if (m.weight_kg != null && p.vitals.weight_kg == null) p.vitals.weight_kg = Number(m.weight_kg);
  }

  // Estima gasto calórico e distância a partir dos passos caso o dispositivo não envie direto
  for (const p of byPerson.values()) {
    if (p.vitals.calories_kcal <= 0 && p.vitals.steps_today > 0) {
      p.vitals.calories_kcal = Math.round(p.vitals.steps_today * 0.042);
    }
    if (p.vitals.distance_km <= 0 && p.vitals.steps_today > 0) {
      p.vitals.distance_km = Math.round(p.vitals.steps_today * 0.00075 * 100) / 100;
    }
    if (p.vitals.active_minutes <= 0 && p.vitals.steps_today > 0) {
      p.vitals.active_minutes = Math.round(p.vitals.steps_today / 95);
    }
  }

  for (const p of byPerson.values()) {
    enrichUniversalVitalsFromRecords(p, records.filter((r) => String(r.personName || defaultPerson).toLowerCase() === p.personName.toLowerCase()));
  }
  return Array.from(byPerson.values());
}

function formatCompactBioLine(person: any): string {
  const v = person.vitals || {};
  const g = person.goals || {};
  const parts: string[] = [];
  if (v.heart_rate_bpm != null) parts.push(`BPM ${v.heart_rate_bpm}`);
  if (v.spo2_pct != null) parts.push(`SpO2 ${v.spo2_pct}%`);
  if (v.hrv_ms != null) parts.push(`HRV ${v.hrv_ms}ms`);
  if (v.readiness_score != null) parts.push(`Prontidão ${v.readiness_score}/100`);
  if (v.blood_pressure_sys != null && v.blood_pressure_dia != null) parts.push(`PA ${v.blood_pressure_sys}/${v.blood_pressure_dia} mmHg`);
  if (v.temperature_c != null) parts.push(`Temp ${v.temperature_c}°C`);
  if (v.respiratory_rate != null) parts.push(`FR ${v.respiratory_rate} irpm`);
  if (v.glucose_mg_dl != null) parts.push(`Glicemia ${v.glucose_mg_dl} mg/dL`);
  if (v.weight_kg != null) parts.push(`Peso ${v.weight_kg} kg`);
  parts.push(`Atividade ${v.activity_type || 'Repouso'}`);
  parts.push(`Passos ${v.steps_today || 0}/${g.steps || 8000}`);
  parts.push(`Gasto ${v.calories_kcal || 0} kcal`);
  if (v.active_minutes > 0) parts.push(`${v.active_minutes} min ativos`);
  if (v.sleep_hours != null) parts.push(`Sono ${v.sleep_hours}h${v.sleep_quality ? ' (' + v.sleep_quality + ')' : ''}`);
  parts.push(`Água ${v.water_ml || 0}/${g.water_ml || 2500} ml`);
  if (v.battery_pct != null) parts.push(`Bat ${v.battery_pct}%`);
  return `${person.personName}: ${parts.join(' | ')}`;
}



// ==================== MOTOR ALTA RESOLUÇÃO (PERFIL C: 30D INTRADIÁRIO + 2 ANOS HORÁRIO/ANOMALIAS) ====================
const lastIntradaySavedMap = new Map<string, { ts: number; bpm: number | null; spo2: number | null; activity: string; dayKey: string; countToday: number }>();
const anomalyStreakMap = new Map<string, { type: string; count: number; lastAlertTs: number }>();

function getLocalHourBR(date = new Date()): string {
  try {
    const h = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Campo_Grande',
      hour: '2-digit',
      hour12: false
    }).format(date).padStart(2, '0');
    return h === '24' ? '00' : h;
  } catch {
    return String(date.getHours()).padStart(2, '0');
  }
}

async function recordHighResIntradayAndAnomalies(entry: any): Promise<{ intradaySaved: boolean; anomalyRecorded: string | null }> {
  const result = { intradaySaved: false, anomalyRecorded: null as string | null };
  try {
    if (!entry || entry.sourceType === 'manual_daily') return result;
    const prefs = readLocalSensorPrefs();
    const m = entry.metrics || {};

    // Higiene: ignora leitura óptica fora do pulso ou artefatos impossíveis
    if (m.on_wrist === false) return result;
    const rawBpm = m.heart_rate_bpm != null ? Number(m.heart_rate_bpm) : null;
    const bpm = (rawBpm != null && rawBpm > 30 && rawBpm < 230) ? rawBpm : null;
    const spo2 = (m.spo2_pct != null && Number(m.spo2_pct) >= 70 && Number(m.spo2_pct) <= 100) ? Number(m.spo2_pct) : null;
    const actType = sanitizeBioText(m.activity_type || 'Repouso', 60) || 'Repouso';
    const isWorkout = Boolean(m.workout_active) || /treino|academia|corrida|muscula|ciclismo|esporte/i.test(actType);
    const isManual = String(m.trigger_reason || '') === 'manual_check';

    const personName = String(entry.personName || prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';
    const slug = personName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const today = getLocalDateKeyBR();
    const nowIso = entry.recordedAt || new Date().toISOString();
    const nowMs = new Date(nowIso).getTime();

    // A) Detector determinístico de anomalias (2 leituras seguidas fora da faixa segura -> 2 anos)
    let detectedType: string | null = null;
    let detectedDesc = '';
    if (!isWorkout && /repouso/i.test(actType) && bpm != null) {
      if (bpm > 105) { detectedType = 'tachycardia_rest'; detectedDesc = `BPM alto em repouso (${bpm} BPM)`; }
      else if (bpm < 45) { detectedType = 'bradycardia_rest'; detectedDesc = `BPM baixo em repouso (${bpm} BPM)`; }
    }
    if (!detectedType && spo2 != null && spo2 < 93) {
      detectedType = 'low_spo2';
      detectedDesc = `Oxigenação reduzida (SpO2 ${spo2}%)`;
    }

    const prevStreak = anomalyStreakMap.get(slug) || { type: '', count: 0, lastAlertTs: 0 };
    if (detectedType) {
      const nextCount = prevStreak.type === detectedType ? prevStreak.count + 1 : 1;
      const cooldownOk = (nowMs - prevStreak.lastAlertTs) >= 30 * 60 * 1000;
      if (nextCount >= 2 && cooldownOk) {
        const anomalyKey = `bio_anomaly:${slug}:${nowMs}`;
        const anomalyEntry = {
          eventKey: anomalyKey,
          personName,
          type: detectedType,
          description: detectedDesc,
          bpm,
          spo2,
          activity_type: actType,
          deviceName: entry.deviceName || entry.deviceId,
          recordedAt: nowIso
        };
        await pool.query(
          `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
           VALUES ('bio_anomalies', $1, $2::jsonb, $3, 'ALERT')
           ON CONFLICT (event_id) DO NOTHING;`,
          [anomalyKey, JSON.stringify(anomalyEntry), slug]
        ).catch(() => {});
        anomalyStreakMap.set(slug, { type: detectedType, count: nextCount, lastAlertTs: nowMs });
        result.anomalyRecorded = detectedDesc;
      } else {
        anomalyStreakMap.set(slug, { type: detectedType, count: nextCount, lastAlertTs: prevStreak.lastAlertTs });
      }
    } else if (prevStreak.count > 0) {
      anomalyStreakMap.set(slug, { type: '', count: 0, lastAlertTs: prevStreak.lastAlertTs });
    }

    // B) Filtro fino intradiário (Alta Resolução: delta >= 5 bpm ou 15 min; em treino: >= 3 bpm ou 2 min; teto 360/dia)
    const bpmDeltaMin = isWorkout ? 3 : Math.max(2, Number(prefs.bio_bpm_delta_threshold || 5));
    const heartbeatMs = (isWorkout ? 2 : Math.max(5, Number(prefs.bio_heartbeat_min || 15))) * 60 * 1000;
    const dailyCap = Math.max(60, Number(prefs.bio_daily_point_cap || 360));

    const prev = lastIntradaySavedMap.get(slug);
    const sameDay = prev && prev.dayKey === today;
    const countToday = sameDay ? prev.countToday : 0;

    const bpmChanged = bpm != null && (!prev || prev.bpm == null || Math.abs(bpm - prev.bpm) >= bpmDeltaMin);
    const spo2Changed = spo2 != null && (!prev || prev.spo2 == null || Math.abs(spo2 - prev.spo2) >= 2);
    const actChanged = !prev || prev.activity !== actType;
    const heartbeatDue = !prev || (nowMs - prev.ts) >= heartbeatMs;
    const withinCap = countToday < dailyCap;

    const shouldSave = isManual || Boolean(result.anomalyRecorded) || (withinCap && (bpmChanged || spo2Changed || actChanged || heartbeatDue));
    if (shouldSave && (bpm != null || spo2 != null || m.steps_today != null)) {
      const pointKey = `bio_pt:${slug}:${nowMs}`;
      const pointDoc = {
        dateKey: today,
        hour: getLocalHourBR(new Date(nowMs)),
        recordedAt: nowIso,
        personName,
        sourceType: entry.sourceType,
        deviceName: entry.deviceName || entry.deviceId,
        bpm,
        spo2,
        steps_today: m.steps_today != null ? Number(m.steps_today) : null,
        calories_kcal: m.calories_kcal != null ? Number(m.calories_kcal) : null,
        activity_type: actType,
        trigger: result.anomalyRecorded ? 'anomaly' : (isManual ? 'manual_check' : (isWorkout ? 'workout_hires' : 'delta_hires'))
      };
      await pool.query(
        `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
         VALUES ('bio_intraday_points', $1, $2::jsonb, $3, 'POINT')
         ON CONFLICT (event_id) DO NOTHING;`,
        [pointKey, JSON.stringify(pointDoc), slug]
      ).catch(() => {});
      lastIntradaySavedMap.set(slug, { ts: nowMs, bpm, spo2, activity: actType, dayKey: today, countToday: countToday + 1 });
      capMapSize(lastIntradaySavedMap, 500);
      result.intradaySaved = true;
    }
  } catch {}
  return result;
}

// Consolida 1 registro por dia + sessões de academia/treino (nunca polui vector_documents nem jarvis_chat_memory)
async function updateDailyBioArchive(entry: any): Promise<void> {
  try {
    const personName = String(entry.personName || 'Matheus').trim() || 'Matheus';
    const slug = personName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const today = getLocalDateKeyBR();
    const dayKey = `bio_daily:${slug}:${today}`;
    const m = entry.metrics || {};
    const nowIso = entry.recordedAt || new Date().toISOString();
    const nowMs = new Date(nowIso).getTime();

    const prevRes = await pool.query(
      `SELECT document_data FROM dynamic_collections WHERE collection_name = 'bio_daily_history' AND event_id = $1 LIMIT 1;`,
      [dayKey]
    ).catch(() => ({ rows: [] as any[] }));

    const d: any = prevRes.rows[0]?.document_data || {
      dateKey: today,
      personName,
      bpm_min: null,
      bpm_max: null,
      resting_bpm_sum: 0,
      resting_bpm_count: 0,
      resting_bpm_avg: null,
      steps_today: 0,
      calories_kcal: 0,
      sleep_hours: null,
      water_ml: 0,
      active_workout: null,
      workouts: [],
      last_event_type: 'sync',
      updatedAt: nowIso
    };

    const bpm = m.heart_rate_bpm != null ? Number(m.heart_rate_bpm) : null;
    const actType = sanitizeBioText(m.activity_type || 'Repouso', 60) || 'Repouso';
    const isWorkoutNow = Boolean(m.workout_active)
      || /treino|academia|corrida|muscula|ciclismo|esporte/i.test(actType)
      || (bpm != null && bpm >= 115 && Number(m.steps_today ?? 0) >= d.steps_today);

    if (bpm != null && bpm > 30 && bpm < 230 && m.on_wrist !== false) {
      d.bpm_min = d.bpm_min == null ? bpm : Math.min(d.bpm_min, bpm);
      d.bpm_max = d.bpm_max == null ? bpm : Math.max(d.bpm_max, bpm);
      const hrSlot = getLocalHourBR(new Date(nowMs));
      d.hourly_bpm = d.hourly_bpm || {};
      const hb = d.hourly_bpm[hrSlot] || { sum: 0, count: 0, avg: bpm, min: bpm, max: bpm };
      hb.sum += bpm;
      hb.count += 1;
      hb.avg = Math.round(hb.sum / hb.count);
      hb.min = Math.min(hb.min, bpm);
      hb.max = Math.max(hb.max, bpm);
      d.hourly_bpm[hrSlot] = hb;
      if (!isWorkoutNow && /repouso/i.test(actType)) {
        d.resting_bpm_sum = Number(d.resting_bpm_sum || 0) + bpm;
        d.resting_bpm_count = Number(d.resting_bpm_count || 0) + 1;
        d.resting_bpm_avg = Math.round(d.resting_bpm_sum / d.resting_bpm_count);
      }
    }

    const stepsVal = Number(m.steps_today ?? 0);
    if (stepsVal > d.steps_today) d.steps_today = stepsVal;
    const kcalVal = Number(m.calories_kcal ?? 0);
    if (kcalVal > d.calories_kcal) d.calories_kcal = kcalVal;
    if (m.sleep_hours != null) d.sleep_hours = Number(m.sleep_hours);
    if (m.water_ml != null) d.water_ml = Math.max(Number(d.water_ml || 0), Number(m.water_ml));

    // Gerencia sessão contínua de academia/treino (comprime em 1 resumo ao encerrar)
    if (isWorkoutNow) {
      if (!d.active_workout) {
        d.active_workout = {
          type: actType === 'Repouso' ? 'Treino / Academia' : actType,
          startedAt: nowIso,
          lastSeenAt: nowIso,
          bpmSum: bpm || 0,
          bpmCount: bpm ? 1 : 0,
          bpmMax: bpm || 0,
          startSteps: d.steps_today,
          startKcal: d.calories_kcal
        };
      } else {
        d.active_workout.lastSeenAt = nowIso;
        if (actType !== 'Repouso') d.active_workout.type = actType;
        if (bpm != null) {
          d.active_workout.bpmSum += bpm;
          d.active_workout.bpmCount += 1;
          d.active_workout.bpmMax = Math.max(d.active_workout.bpmMax || 0, bpm);
        }
      }
    } else if (d.active_workout) {
      const idleMs = nowMs - new Date(d.active_workout.lastSeenAt || d.active_workout.startedAt).getTime();
      if (m.workout_active === false || idleMs >= 5 * 60 * 1000) {
        const durMin = Math.max(1, Math.round((nowMs - new Date(d.active_workout.startedAt).getTime()) / 60000));
        d.workouts = Array.isArray(d.workouts) ? d.workouts : [];
        d.workouts.push({
          type: d.active_workout.type,
          startedAt: d.active_workout.startedAt,
          endedAt: nowIso,
          duration_min: durMin,
          bpm_avg: d.active_workout.bpmCount > 0 ? Math.round(d.active_workout.bpmSum / d.active_workout.bpmCount) : null,
          bpm_max: d.active_workout.bpmMax || null,
          kcal_delta: Math.max(0, d.calories_kcal - (d.active_workout.startKcal || 0)),
          steps_delta: Math.max(0, d.steps_today - (d.active_workout.startSteps || 0))
        });
        d.active_workout = null;
      }
    }

    d.last_event_type = m.trigger_reason || (isWorkoutNow ? 'workout_live' : 'sync');
    d.updatedAt = nowIso;
    purgeOldBioHistory().catch(() => {});

    await pool.query(
      `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
       VALUES ('bio_daily_history', $1, $2::jsonb, $3, 'CONSOLIDATED')
       ON CONFLICT (event_id) DO UPDATE
       SET document_data = EXCLUDED.document_data,
           created_at = NOW();`,
      [dayKey, JSON.stringify(d), slug]
    ).catch(() => {});
  } catch {}
}

async function getBioDailyHistory(personName: string, days = 7): Promise<any[]> {
  try {
    const slug = (personName || 'Matheus').toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const r = await pool.query(
      `SELECT document_data FROM dynamic_collections
       WHERE collection_name = 'bio_daily_history' AND webhook_source = $1
       ORDER BY event_id DESC LIMIT $2;`,
      [slug, Math.min(730, Math.max(1, days))]
    );
    return r.rows.map((x: any) => x.document_data);
  } catch {
    return [];
  }
}

app.post('/api/v1/sensors/ingest', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const pauseState = getWearablePauseState(prefs);
    const { deviceId, deviceName, sourceType = 'other', personName, metrics } = req.body || {};
    if (pauseState.paused && pauseState.mode === 'pause_all' && !String(sourceType).startsWith('manual')) {
      return res.json({ success: true, paused: true, until: pauseState.untilIso });
    }
    if (!deviceId || !metrics) {
      return res.status(400).json({ success: false, error: 'deviceId e metrics são obrigatórios.' });
    }
    const cleanMetrics = { ...metrics };
    const stepsRef = Number(cleanMetrics.steps_today ?? cleanMetrics.steps_since_boot ?? 0);
    if (cleanMetrics.calories_kcal == null && stepsRef > 0) {
      cleanMetrics.calories_kcal = Math.round(stepsRef * 0.042);
    }
    if (cleanMetrics.distance_km == null && stepsRef > 0) {
      cleanMetrics.distance_km = Math.round(stepsRef * 0.00075 * 100) / 100;
    }
    const entry = {
      deviceId: String(deviceId),
      deviceName: String(deviceName || deviceId),
      sourceType: String(sourceType),
      personName: String(personName || prefs.sensors_person_name || 'Matheus').trim() || 'Matheus',
      metrics: cleanMetrics,
      recordedAt: new Date().toISOString()
    };
    const eventKey = `sensor:${entry.sourceType}:${entry.deviceId}`;
    await upsertWearableRecord(eventKey, entry);
    await updateDailyBioArchive(entry);
    const hiResMeta = await recordHighResIntradayAndAnomalies(entry);
    if (hiResMeta?.anomalyRecorded && prefs.wearable_mod_clinical_guardian && !pauseState.paused) {
      import('./services/proactiveChatService.js').then(({ deliverToJarvisChat }) => {
        deliverToJarvisChat(`⚠️ Guardião Clínico (${entry.personName}): ${hiResMeta.anomalyRecorded} detectado em ${entry.deviceName}.`, {
          title: 'Guardião Clínico JARVIS',
          source: 'clinical_guardian',
          sessionId: 'sess_main_admin'
        }).catch(() => {});
      }).catch(() => {});
    }
    return res.json({ success: true, data: { ...entry, eventKey, ...hiResMeta } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao gravar sensor.' });
  }
});

app.get('/api/v1/sensors/latest', sensorRateLimiter, requireDeviceOrJwtAuth, async (_req: Request, res: Response) => {
  try {
    const data = await listAllWearableRecords();
    return res.json({ success: true, data: data.filter((d) => d.sourceType !== 'manual_daily') });
  } catch {
    return res.json({ success: true, data: [] });
  }
});



let lastBioPurgeMs = 0;
async function purgeOldBioHistory(): Promise<void> {
  const now = Date.now();
  if (now - lastBioPurgeMs < 12 * 60 * 60 * 1000) return;
  lastBioPurgeMs = now;
  const prefs = readLocalSensorPrefs();
  const days = Math.min(730, Math.max(30, Number(prefs?.bio_history_retention_days || 730)));
  const intradayDays = Math.min(90, Math.max(7, Number(prefs?.bio_intraday_retention_days || 30)));
  await pool.query(
    `DELETE FROM dynamic_collections
     WHERE collection_name = 'bio_intraday_points'
       AND created_at < NOW() - ($1 || ' days')::interval;`,
    [intradayDays]
  ).catch(() => {});
  await pool.query(
    `DELETE FROM dynamic_collections
     WHERE collection_name IN ('bio_daily_history', 'bio_ecg_records', 'bio_anomalies')
       AND created_at < NOW() - ($1 || ' days')::interval;`,
    [days]
  ).catch(() => {});
}

function summarizeMonthlyTrend(rows: any[]): string {
  const byMonth = new Map<string, any>();
  for (const r of rows) {
    const ym = String(r.dateKey || '').slice(0, 7);
    if (!ym) continue;
    const b = byMonth.get(ym) || { days: 0, restSum: 0, restCnt: 0, steps: 0, kcal: 0, sleepSum: 0, sleepCnt: 0, waterSum: 0, workouts: 0 };
    b.days += 1;
    if (r.resting_bpm_avg != null) { b.restSum += Number(r.resting_bpm_avg); b.restCnt += 1; }
    b.steps += Number(r.steps_today || 0);
    b.kcal += Number(r.calories_kcal || 0);
    if (r.sleep_hours != null) { b.sleepSum += Number(r.sleep_hours); b.sleepCnt += 1; }
    b.waterSum += Number(r.water_ml || 0);
    b.workouts += Array.isArray(r.workouts) ? r.workouts.length : 0;
    byMonth.set(ym, b);
  }
  return Array.from(byMonth.entries()).slice(0, 24).map(([ym, b]) =>
    `${ym}(${b.days}d): repouso=${b.restCnt ? Math.round(b.restSum / b.restCnt) : '-'}bpm, passos_med=${Math.round(b.steps / b.days)}, sono_med=${b.sleepCnt ? (b.sleepSum / b.sleepCnt).toFixed(1) : '-'}h, agua_med=${Math.round(b.waterSum / b.days)}ml, treinos=${b.workouts}`
  ).join('; ');
}

app.post('/api/v1/sensors/ecg', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const personName = String(req.body?.personName || prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';
    const slug = personName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const classification = sanitizeBioText(req.body?.classification || 'Ritmo Sinusal', 80) || 'Ritmo Sinusal';
    const avgBpm = req.body?.avgBpm != null ? Number(req.body.avgBpm) : null;
    const symptoms = sanitizeBioText(req.body?.symptoms || '', 180);
    const source = String(req.body?.source || 'Samsung Health Monitor').trim();
    const recordedAt = req.body?.recordedAt || new Date().toISOString();
    const eventKey = `bio_ecg:${slug}:${Date.now()}`;

    const entry = { eventKey, personName, classification, avgBpm, symptoms, source, recordedAt };
    await pool.query(
      `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
       VALUES ('bio_ecg_records', $1, $2::jsonb, $3, 'RECORDED')
       ON CONFLICT (event_id) DO UPDATE SET document_data = EXCLUDED.document_data, created_at = NOW();`,
      [eventKey, JSON.stringify(entry), slug]
    );
    await purgeOldBioHistory();
    return res.json({ success: true, data: entry });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao salvar ECG.' });
  }
});

app.get('/api/v1/sensors/ecg', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const person = String(req.query.person || prefs.sensors_person_name || 'Matheus');
    const slug = person.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const r = await pool.query(
      `SELECT document_data FROM dynamic_collections
       WHERE collection_name = 'bio_ecg_records' AND webhook_source = $1
       ORDER BY created_at DESC LIMIT 100;`,
      [slug]
    );
    return res.json({ success: true, data: r.rows.map((x: any) => x.document_data) });
  } catch {
    return res.json({ success: true, data: [] });
  }
});


app.get('/api/v1/sensors/intraday', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const person = String(req.query.person || prefs.sensors_person_name || 'Matheus');
    const slug = person.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const hours = Math.min(720, Math.max(1, Number(req.query.hours || 24)));
    const r = await pool.query(
      `SELECT document_data FROM dynamic_collections
       WHERE collection_name = 'bio_intraday_points'
         AND webhook_source = $1
         AND created_at >= NOW() - ($2 || ' hours')::interval
       ORDER BY created_at ASC LIMIT 2000;`,
      [slug, hours]
    );
    return res.json({ success: true, profile: 'high_res', hours, total: r.rows.length, data: r.rows.map((x: any) => x.document_data) });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao consultar pontos intradiários.' });
  }
});

app.get('/api/v1/sensors/anomalies', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const person = String(req.query.person || prefs.sensors_person_name || 'Matheus');
    const slug = person.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const days = Math.min(730, Math.max(1, Number(req.query.days || 30)));
    const r = await pool.query(
      `SELECT document_data FROM dynamic_collections
       WHERE collection_name = 'bio_anomalies'
         AND webhook_source = $1
         AND created_at >= NOW() - ($2 || ' days')::interval
       ORDER BY created_at DESC LIMIT 100;`,
      [slug, days]
    );
    return res.json({ success: true, days, total: r.rows.length, data: r.rows.map((x: any) => x.document_data) });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao consultar anomalias.' });
  }
});

app.get('/api/v1/sensors/history', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const person = String(req.query.person || prefs.sensors_person_name || 'Matheus');
    const days = Number(req.query.days || 7);
    const data = await getBioDailyHistory(person, days);
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao ler histórico biométrico.' });
  }
});

app.get('/api/v1/sensors/summary', sensorRateLimiter, requireDeviceOrJwtAuth, async (_req: Request, res: Response) => {
  try {
    const people = await buildPeopleBioSummary();
    return res.json({ success: true, data: people });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao consolidar bio-monitor.' });
  }
});

// ==================== FUNÇÃO DEFINIDA: ENTRADA MANUAL DE SINAIS VITAIS + CHECAGEM ATIVA NO RELÓGIO ====================
async function saveManualVitalsToDb(raw: any): Promise<{ entry: any; savedFields: string[]; summary: any[] }> {
  const prefs = readLocalSensorPrefs();
  const personName = String(raw?.personName || prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';
  const slug = personName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
  const today = getLocalDateKeyBR();
  const nowIso = new Date().toISOString();

  const metrics: any = { dateKey: today, trigger_reason: 'manual_check', on_wrist: true };
  const savedFields: string[] = [];

  const numOrNull = (v: any) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };

  const bpm = numOrNull(raw?.heart_rate_bpm ?? raw?.heartRateBpm ?? raw?.bpm);
  if (bpm != null && bpm >= 25 && bpm <= 240) { metrics.heart_rate_bpm = Math.round(bpm); savedFields.push(`BPM ${metrics.heart_rate_bpm}`); }

  const spo2 = numOrNull(raw?.spo2_pct ?? raw?.spo2Pct ?? raw?.spo2);
  if (spo2 != null && spo2 >= 50 && spo2 <= 100) { metrics.spo2_pct = Math.round(spo2); savedFields.push(`SpO2 ${metrics.spo2_pct}%`); }

  let sys = numOrNull(raw?.blood_pressure_sys ?? raw?.bloodPressureSys ?? raw?.pas);
  let dia = numOrNull(raw?.blood_pressure_dia ?? raw?.bloodPressureDia ?? raw?.pad);
  if (sys != null && dia != null) {
    if (sys < 30 && dia < 20) { sys = Math.round(sys * 10); dia = Math.round(dia * 10); }
    if (sys >= 50 && sys <= 280 && dia >= 30 && dia <= 180) {
      metrics.blood_pressure_sys = Math.round(sys);
      metrics.blood_pressure_dia = Math.round(dia);
      savedFields.push(`PA ${metrics.blood_pressure_sys}/${metrics.blood_pressure_dia} mmHg`);
    }
  }

  const temp = numOrNull(raw?.temperature_c ?? raw?.temperatureC ?? raw?.temp);
  if (temp != null && temp >= 32 && temp <= 43) { metrics.temperature_c = Math.round(temp * 10) / 10; savedFields.push(`Temp ${metrics.temperature_c}°C`); }

  const fr = numOrNull(raw?.respiratory_rate ?? raw?.respiratoryRate ?? raw?.fr);
  if (fr != null && fr >= 5 && fr <= 60) { metrics.respiratory_rate = Math.round(fr); savedFields.push(`FR ${metrics.respiratory_rate} irpm`); }

  const glu = numOrNull(raw?.glucose_mg_dl ?? raw?.glucoseMgDl ?? raw?.glicemia);
  if (glu != null && glu >= 25 && glu <= 600) { metrics.glucose_mg_dl = Math.round(glu); savedFields.push(`Glicemia ${metrics.glucose_mg_dl} mg/dL`); }

  const wt = numOrNull(raw?.weight_kg ?? raw?.weightKg ?? raw?.peso);
  if (wt != null && wt >= 15 && wt <= 300) { metrics.weight_kg = Math.round(wt * 10) / 10; savedFields.push(`Peso ${metrics.weight_kg} kg`); }

  const steps = numOrNull(raw?.steps_today ?? raw?.stepsToday);
  if (steps != null && steps >= 0) { metrics.steps_today = Math.round(steps); savedFields.push(`Passos ${metrics.steps_today}`); }

  const sleep = numOrNull(raw?.sleep_hours ?? raw?.sleepHours);
  if (sleep != null && sleep > 0 && sleep <= 24) {
    metrics.sleep_hours = Math.round(sleep * 10) / 10;
    metrics.sleep_quality = raw?.sleepQuality || (sleep >= 7 ? 'Bom' : sleep >= 5.5 ? 'Moderado' : 'Curto');
    savedFields.push(`Sono ${metrics.sleep_hours}h`);
  }

  const waterAdd = numOrNull(raw?.addWaterMl);
  const waterSet = numOrNull(raw?.water_ml ?? raw?.setWaterMl);
  if (waterAdd != null || waterSet != null) {
    const allPrev = await listAllWearableRecords();
    const prevMan = allPrev.find((r) => r.eventKey === `sensor:manual_vitals:${slug}` || r.eventKey === `sensor:manual_daily:${slug}`);
    const prevWater = prevMan?.metrics?.dateKey === today ? Number(prevMan.metrics.water_ml || 0) : 0;
    metrics.water_ml = waterSet != null ? Math.max(0, Math.round(waterSet)) : Math.max(0, prevWater + Math.round(waterAdd || 0));
    savedFields.push(`Água ${metrics.water_ml} ml`);
  }

  if (raw?.notes) metrics.notes = sanitizeBioText(raw.notes, 200);

  if (savedFields.length === 0) {
    throw new Error('Informe ao menos um sinal vital válido (BPM, PA, SpO2, Temperatura, FR, Glicemia ou Peso).');
  }

  const eventKey = `sensor:manual_vitals:${slug}`;
  const entry = {
    deviceId: `manual_${slug}`,
    deviceName: `Entrada Manual (${personName})`,
    sourceType: 'manual_vitals',
    personName,
    metrics,
    recordedAt: nowIso
  };

  await upsertWearableRecord(eventKey, entry);
  await updateDailyBioArchive(entry);
  await recordHighResIntradayAndAnomalies(entry);

  // Grava log auditável da medição manual no histórico de 2 anos
  const logKey = `bio_manual:${slug}:${Date.now()}`;
  await pool.query(
    `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
     VALUES ('bio_manual_vitals', $1, $2::jsonb, $3, 'RECORDED')
     ON CONFLICT (event_id) DO NOTHING;`,
    [logKey, JSON.stringify({ ...entry, logKey }), slug]
  ).catch(() => {});

  const summary = await buildPeopleBioSummary();
  return { entry, savedFields, summary };
}

async function triggerLiveWatchVitalsCheck(targetHint = 'watch', timeoutMs = 18000): Promise<{ ok: boolean; live: boolean; message: string; summary: any[] }> {
  const reqId = `bio_chk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const sent = sendToDeviceById(targetHint, { type: 'UI_CONTROL', requestId: reqId, action: 'check_vitals' });
  if (!sent) {
    const summary = await buildPeopleBioSummary();
    return {
      ok: false,
      live: false,
      message: 'O relógio está offline na malha agora; exibindo o último registro salvo no banco.',
      summary
    };
  }
  const ack = await waitForSensoryAck(reqId, timeoutMs);
  const summary = await buildPeopleBioSummary();
  if (!ack) {
    return {
      ok: false,
      live: false,
      message: 'Pedido enviado ao relógio, mas a medição óptica não respondeu a tempo. Último registro carregado.',
      summary
    };
  }
  const cleanAck = ack.replace(/^(?:ACK|ERR):/i, '').trim();
  return {
    ok: !/^ERR:/i.test(ack),
    live: !/^ERR:/i.test(ack),
    message: cleanAck || 'Checagem ao vivo concluída no relógio.',
    summary
  };
}

app.post('/api/v1/sensors/manual-vitals', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const out = await saveManualVitalsToDb(req.body || {});
    return res.json({ success: true, ...out });
  } catch (err: any) {
    return res.status(400).json({ success: false, error: err?.message || 'Erro ao gravar sinais vitais manuais.' });
  }
});

app.post('/api/v1/sensors/sync-health-connect', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const action = req.body?.openPermissions ? 'open_health_connect' : 'sync_health_connect';
    const target = String(req.body?.deviceId || 'phone');
    const reqId = `hc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const sent = sendToDeviceById(target, { type: 'UI_CONTROL', requestId: reqId, action });
    if (!sent) {
      return res.status(200).json({ success: false, message: 'Celular offline na malha /ws agora. Abra o JARVIS no celular e tente novamente.' });
    }
    const ack = await waitForSensoryAck(reqId, 16000);
    const summary = await buildPeopleBioSummary();
    const clean = (ack || 'Comando enviado ao celular.').replace(/^(?:ACK|ERR):/i, '').trim();
    return res.json({ success: !/^ERR:/i.test(ack || ''), message: clean, summary });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao acionar Health Connect.' });
  }
});

app.post('/api/v1/sensors/check-watch', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const target = String(req.body?.deviceId || 'watch');
    const out = await triggerLiveWatchVitalsCheck(target, 18000);
    return res.json({ success: true, ...out });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao checar sinais no relógio.' });
  }
});

app.post('/api/v1/sensors/daily-log', sensorRateLimiter, requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const prefs = readLocalSensorPrefs();
    const personName = String(req.body?.personName || prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';
    const today = getLocalDateKeyBR();
    const slug = personName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
    const eventKey = `sensor:manual_daily:${slug}`;

    const all = await listAllWearableRecords();
    const existing = all.find((r) => r.eventKey === eventKey);
    const prevMetrics = (existing?.metrics?.dateKey === today) ? existing.metrics : { dateKey: today, water_ml: 0 };

    const nextMetrics: any = { ...prevMetrics, dateKey: today };
    if (req.body?.addWaterMl != null) {
      nextMetrics.water_ml = Math.max(0, Number(nextMetrics.water_ml || 0) + Number(req.body.addWaterMl));
    }
    if (req.body?.setWaterMl != null) {
      nextMetrics.water_ml = Math.max(0, Number(req.body.setWaterMl));
    }
    if (req.body?.sleepHours != null) {
      nextMetrics.sleep_hours = Number(req.body.sleepHours);
      nextMetrics.sleep_quality = req.body?.sleepQuality || (nextMetrics.sleep_hours >= 7 ? 'Bom' : nextMetrics.sleep_hours >= 5.5 ? 'Moderado' : 'Curto');
    }
    if (req.body?.activityType) nextMetrics.activity_type = String(req.body.activityType);
    if (req.body?.caloriesKcal != null) nextMetrics.calories_kcal = Number(req.body.caloriesKcal);

    const entry = {
      deviceId: `daily_${slug}`,
      deviceName: `Registro Diário (${personName})`,
      sourceType: 'manual_daily',
      personName,
      metrics: nextMetrics,
      recordedAt: new Date().toISOString()
    };
    await upsertWearableRecord(eventKey, entry);
    await updateDailyBioArchive(entry);
    const people = await buildPeopleBioSummary();
    return res.json({ success: true, data: entry, summary: people });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao registrar hábito diário.' });
  }
});

app.delete('/api/v1/sensors/:eventKey', sensorRateLimiter, requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const key = decodeURIComponent(String(req.params.eventKey || ''));
    latestWearableCache.delete(key);
    await pool.query(
      `DELETE FROM dynamic_collections WHERE collection_name = 'wearable_sensors' AND (event_id = $1 OR document_data->>'deviceId' = $1);`,
      [key]
    ).catch(() => {});
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao remover dispositivo.' });
  }
});

// Middleware 0-Tokens + Injeção Cirúrgica de Saúde no Ingress (sem tocar no orchestratorService)
// __SEC_P0_INGRESS_GUARD__
app.use('/api/v1/webhook/ingress', (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'POST') return next();
  if ((req as any).__ingressGuardPassed) return next();
  return webhookRateLimiter(req, res, () => {
    requireDeviceOrJwtAuth(req, res, () => {
      (req as any).__ingressGuardPassed = true;
      next();
    });
  });
});

app.use('/api/v1/webhook/ingress', async (req: Request, res: Response, next) => {
  try {
    if (req.method !== 'POST') return next();
    const prefs = readLocalSensorPrefs();
    if (!prefs?.sensors_master_enabled) return next();

    const rawPrompt = String(
      req.body?.sensorData?.textPrompt || req.body?.prompt || req.body?.textPrompt || req.body?.text || ''
    ).trim();
    if (!rawPrompt || rawPrompt.startsWith('**VAD') || rawPrompt.startsWith('**WAKE')) return next();

    const norm = rawPrompt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const t0 = Date.now();
    const defaultPerson = String(prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';

    // 1) Registro rápido de água por voz/chat (0 tokens)
    const waterMatch = norm.match(/(?:bebi|tomei|ingeri|registra|anota|adiciona|soma).{0,25}?(\d+(?:[.,]\d+)?)\s*(ml|litro|litros|l|copo|copos)\b.{0,20}?\bagua\b/)
      || norm.match(/\bagua\b.{0,20}?(\d+(?:[.,]\d+)?)\s*(ml|litro|litros|l|copo|copos)\b/);
    if (waterMatch && prefs.sensors_zero_token_queries !== false) {
      let qty = parseFloat(waterMatch[1].replace(',', '.'));
      const unit = waterMatch[2];
      let addMl = unit.startsWith('l') ? Math.round(qty * 1000) : unit.startsWith('copo') ? Math.round(qty * 250) : Math.round(qty);
      if (addMl > 0 && addMl <= 5000) {
        const today = getLocalDateKeyBR();
        const slug = defaultPerson.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
        const eventKey = `sensor:manual_daily:${slug}`;
        const all = await listAllWearableRecords();
        const existing = all.find((r) => r.eventKey === eventKey);
        const prev = (existing?.metrics?.dateKey === today) ? existing.metrics : { dateKey: today, water_ml: 0 };
        const totalMl = Number(prev.water_ml || 0) + addMl;
        await upsertWearableRecord(eventKey, {
          deviceId: `daily_${slug}`,
          deviceName: `Registro Diário (${defaultPerson})`,
          sourceType: 'manual_daily',
          personName: defaultPerson,
          metrics: { ...prev, dateKey: today, water_ml: totalMl },
          recordedAt: new Date().toISOString()
        });
        const goal = Number(prefs.sensors_water_goal_ml || 2500);
        const pct = Math.min(100, Math.round((totalMl / goal) * 100));
        return res.json({
          success: true,
          agent: 'JARVIS Bio-Monitor (0 Tokens)',
          agentId: 'jarvis_core',
          nodeType: 'code',
          triggeredSuccess: true,
          memoryStored: false,
          executionTimeMs: Date.now() - t0,
          response: `Registrado +${addMl} ml de água para ${defaultPerson}. Total de hoje: ${totalMl} ml de ${goal} ml (${pct}% da meta).`
        });
      }
    }

    // 2) Registro rápido de sono por voz/chat (0 tokens)
    const sleepMatch = norm.match(/(?:dormi|sono de|registra.{0,12}sono).{0,15}?(\d+(?:[.,]\d+)?)\s*(h|hora|horas)\b/);
    if (sleepMatch && prefs.sensors_zero_token_queries !== false) {
      const hrs = parseFloat(sleepMatch[1].replace(',', '.'));
      if (hrs > 0 && hrs <= 18) {
        const today = getLocalDateKeyBR();
        const slug = defaultPerson.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
        const eventKey = `sensor:manual_daily:${slug}`;
        const all = await listAllWearableRecords();
        const existing = all.find((r) => r.eventKey === eventKey);
        const prev = (existing?.metrics?.dateKey === today) ? existing.metrics : { dateKey: today, water_ml: 0 };
        const quality = hrs >= 7 ? 'Bom' : hrs >= 5.5 ? 'Moderado' : 'Curto';
        await upsertWearableRecord(eventKey, {
          deviceId: `daily_${slug}`,
          deviceName: `Registro Diário (${defaultPerson})`,
          sourceType: 'manual_daily',
          personName: defaultPerson,
          metrics: { ...prev, dateKey: today, sleep_hours: hrs, sleep_quality: quality },
          recordedAt: new Date().toISOString()
        });
        return res.json({
          success: true,
          agent: 'JARVIS Bio-Monitor (0 Tokens)',
          agentId: 'jarvis_core',
          nodeType: 'code',
          triggeredSuccess: true,
          memoryStored: false,
          executionTimeMs: Date.now() - t0,
          response: `Sono de ${hrs}h (${quality}) registrado para ${defaultPerson} no Bio-Monitor.`
        });
      }
    }

    
    // 2.5) Registro rápido de ECG por voz/chat (0 tokens — retenção de 2 anos)
    const ecgLogMatch = norm.match(/\b(?:fiz|realizei|registra|salva|anota).{0,25}?\b(?:ecg|eletrocardiograma|eletro)\b/);
    if (ecgLogMatch && prefs.sensors_zero_token_queries !== false) {
      const bpmM = norm.match(/(\d{2,3})\s*(?:bpm|batimentos)/);
      const avgBpm = bpmM ? Number(bpmM[1]) : null;
      const cls = /fibrilacao|fa\b|arritmia/.test(norm) ? 'Possível Fibrilação Atrial / Arritmia'
        : /inconclusiv/.test(norm) ? 'Inconclusivo'
        : /alto|taquicardia/.test(norm) ? 'Frequência Cardíaca Alta'
        : /baixo|bradicardia/.test(norm) ? 'Frequência Cardíaca Baixa'
        : 'Ritmo Sinusal';
      const slug = defaultPerson.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
      const eventKey = `bio_ecg:${slug}:${Date.now()}`;
      const ecgEntry = { eventKey, personName: defaultPerson, classification: cls, avgBpm, source: 'Registro Voz/Samsung Health Monitor', symptoms: rawPrompt, recordedAt: new Date().toISOString() };
      await pool.query(
        `INSERT INTO dynamic_collections (collection_name, event_id, document_data, webhook_source, execution_status)
         VALUES ('bio_ecg_records', $1, $2::jsonb, $3, 'RECORDED');`,
        [eventKey, JSON.stringify(ecgEntry), slug]
      ).catch(() => {});
      return res.json({
        success: true,
        agent: 'JARVIS Bio-Monitor (0 Tokens)',
        agentId: 'jarvis_core',
        nodeType: 'code',
        triggeredSuccess: true,
        memoryStored: false,
        executionTimeMs: Date.now() - t0,
        response: `ECG registrado para ${defaultPerson} no histórico de 2 anos: ${cls}${avgBpm ? ` (${avgBpm} BPM)` : ''}.`
      });
    }

    const isHealthTopic = /\b(batimento|batimentos|bpm|frequencia cardiaca|passos|caloria|calorias|gasto calorico|atividade fisica|exercicio|sono|repouso|agua|hidratacao|spo2|oxigenacao|biometria|bio monitor|sinais vitais|bateria do relogio|ecg|eletrocardiograma|eletro|estresse|temperatura da pele|hrv)\b/.test(norm);
    const wantsAiAnalysis = /\b(analis|avali|relatorio|dica|recomend|melhorar|diagnost|resumo completo|como esta meu|como ta meu|como tem sido|como esta sendo|sugest)\b/.test(norm);

    // 3) Consulta simples direta do banco (0 tokens)
    if (isHealthTopic && !wantsAiAnalysis && prefs.sensors_zero_token_queries !== false) {
      const people = await buildPeopleBioSummary();
      const target = people.find((x) => norm.includes(x.personName.toLowerCase())) || people[0];
      if (target) {
        const v = target.vitals;
        const g = target.goals;
        const lines: string[] = [];
        if (v.heart_rate_bpm != null) lines.push(`batimentos em ${v.heart_rate_bpm} BPM`);
        if (v.spo2_pct != null) lines.push(`oxigenação em ${v.spo2_pct}%`);
        lines.push(`${v.steps_today} passos hoje (gasto estimado de ${v.calories_kcal} kcal, status: ${v.activity_type})`);
        if (v.sleep_hours != null) lines.push(`sono de ${v.sleep_hours}h (${v.sleep_quality || 'registrado'})`);
        lines.push(`hidratação em ${v.water_ml} ml de ${g.water_ml} ml`);
        if (v.battery_pct != null) lines.push(`bateria do vestível em ${v.battery_pct}%`);
        return res.json({
          success: true,
          agent: 'JARVIS Bio-Monitor (0 Tokens)',
          agentId: 'jarvis_core',
          nodeType: 'code',
          triggeredSuccess: true,
          memoryStored: false,
          executionTimeMs: Date.now() - t0,
          response: `Resumo atual de ${target.personName}: ${lines.join('; ')}.`
        });
      }
    }

    // 4) Injeção cirúrgica para análise da IA (~45 tokens — só quando pedido ou chave IA ativa)
    if ((isHealthTopic && wantsAiAnalysis) || prefs.sensors_inject_llm_context) {
      const people = await buildPeopleBioSummary();
      if (people.length > 0) {
        const compact = people.map(formatCompactBioLine).join(' || ');
        const wantsLongTerm = /\b(mes|meses|ano|anos|semestre|trimestre|historico|evolucao|tendencia|ecg|eletro)\b/.test(norm);
        const histDays = wantsLongTerm ? Number(prefs.bio_history_retention_days || 730) : 7;
        const hist7 = await getBioDailyHistory(people[0].personName, histDays);
        const ecgSlug = (people[0].personName || 'Matheus').toLowerCase().replace(/[^a-z0-9]/g, '_') || 'principal';
        const ecgRows = await pool.query(
          `SELECT document_data FROM dynamic_collections WHERE collection_name = 'bio_ecg_records' AND webhook_source = $1 ORDER BY created_at DESC LIMIT 5;`,
          [ecgSlug]
        ).then((r: any) => r.rows.map((x: any) => x.document_data)).catch(() => []);
        const ecgLine = ecgRows.length ? ' | [ULTIMOS_ECG]: ' + ecgRows.map((e: any) => `${String(e.recordedAt||'').slice(0,10)} ${e.classification}${e.avgBpm ? '('+e.avgBpm+'bpm)' : ''}`).join('; ') : '';
        const todayHist = hist7.find((h: any) => h.dateKey === getLocalDateKeyBR()) || hist7[0];
        const hourlyStr = todayHist?.hourly_bpm
          ? ' | [CURVA_HORARIA_HOJE]: ' + Object.keys(todayHist.hourly_bpm).sort().map((hr) => `${hr}h=${todayHist.hourly_bpm[hr].avg}bpm(${todayHist.hourly_bpm[hr].min}-${todayHist.hourly_bpm[hr].max})`).join(', ')
          : '';
        const anomRows = await pool.query(
          `SELECT document_data FROM dynamic_collections WHERE collection_name = 'bio_anomalies' AND webhook_source = $1 AND created_at >= NOW() - INTERVAL '30 days' ORDER BY created_at DESC LIMIT 5;`,
          [ecgSlug]
        ).then((r: any) => r.rows.map((x: any) => x.document_data)).catch(() => []);
        const anomStr = anomRows.length ? ' | [ANOMALIAS_30D]: ' + anomRows.map((a: any) => `${String(a.recordedAt||'').slice(0,16).replace('T',' ')} ${a.description}`).join('; ') : '';
        const extraBioMeta = ecgLine + hourlyStr + anomStr;
        const histLine = hist7.length > 14 ? (' | [TENDENCIA_MENSAL_2ANOS]: ' + summarizeMonthlyTrend(hist7) + extraBioMeta) : hist7.length > 0
          ? ' | [HISTORICO_7D]: ' + hist7.map((h: any) =>
              `${h.dateKey}: repouso=${h.resting_bpm_avg ?? '-'}bpm, max=${h.bpm_max ?? '-'}bpm, passos=${h.steps_today || 0}, kcal=${h.calories_kcal || 0}, sono=${h.sleep_hours ?? '-'}h, agua=${h.water_ml || 0}ml, treinos=${(h.workouts || []).length}${h.active_workout ? '(TREINANDO_AGORA)' : ''}`
            ).join('; ')
          : extraBioMeta;
        const tag = `\n\n[BIO_TELEMETRIA_REAL]: ${compact}${histLine}`;
        if (req.body?.sensorData && typeof req.body.sensorData === 'object' && req.body.sensorData.textPrompt) {
          req.body.sensorData.textPrompt += tag;
        } else if (typeof req.body?.prompt === 'string') {
          req.body.prompt += tag;
        } else if (typeof req.body?.textPrompt === 'string') {
          req.body.textPrompt += tag;
        }
      }
    }
  } catch {}
  return next();
});

app.get('/api/v1/preferences', requireDeviceOrJwtAuth, async (_req: Request, res: Response) => {
  try {
    const prefPath = path.join(process.cwd(), 'assets', 'user_preferences.json');
    const saved = fs.existsSync(prefPath) ? JSON.parse(fs.readFileSync(prefPath, 'utf8')) : {};
    return res.status(200).json({ success: true, data: { ...DEFAULT_USER_PREFS, ...saved } });
  } catch {
    return res.status(200).json({ success: true, data: DEFAULT_USER_PREFS });
  }
});

const saveUserPrefsHandler = async (req: Request, res: Response) => {
  try {
    const incoming = (req.body && typeof req.body.data === 'object') ? req.body.data : (req.body || {});
    const prefPath = path.join(process.cwd(), 'assets', 'user_preferences.json');
    await fs.promises.mkdir(path.dirname(prefPath), { recursive: true });
    const current = fs.existsSync(prefPath) ? JSON.parse(fs.readFileSync(prefPath, 'utf8')) : {};
    const merged = { ...DEFAULT_USER_PREFS, ...current, ...incoming };
    await fs.promises.writeFile(prefPath, JSON.stringify(merged, null, 2));
    return res.status(200).json({ success: true, data: merged });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

app.post('/api/v1/preferences', requireJwtAuth, saveUserPrefsHandler);
app.put('/api/v1/preferences', requireJwtAuth, saveUserPrefsHandler);

// 7. Document Loader (RAG) & Terminal SSH
app.post('/api/v1/docs-ssh/rag/upload', requireJwtAuth, handleDocumentUploadToRag);
app.get('/api/v1/docs-ssh/rag/documents', requireJwtAuth, handleListRagDocuments);
app.delete('/api/v1/docs-ssh/rag/documents/:id', requireJwtAuth, handleDeleteRagDocument);
app.post('/api/v1/docs-ssh/ssh/execute', requireJwtAuth, handleSshExecute);
app.post('/api/v1/docs-ssh/ssh/read-to-rag', requireJwtAuth, handleSshReadToRag);

// 8. Webhooks de Entrada (Orquestrador Central, Áudio Whisper, Agentes Diretos e Webhook Global 1:N)

(globalThis as any).__jarvisSensoryStatus = (globalThis as any).__jarvisSensoryStatus || {
  active: false,
  modality: 'camera',
  deviceId: 'galaxy_s25',
  deviceLabel: 'Galaxy S25',
  identifiedName: 'Aguardando leitura...',
  isFamiliar: false,
  updatedAt: 0
};
app.get('/api/v1/sensory/status', requireDeviceOrJwtAuth, (_req, res) => {
  res.json({ success: true, ...(globalThis as any).__jarvisSensoryStatus });
});

app.post('/api/v1/sensory/frame', requireDeviceOrJwtAuth, (req, res) => {
  const { requestId, imageBase64, blockedSensitive, blockedReason } = req.body || {};
  const ok = requestId ? resolveSensoryFrame(String(requestId), imageBase64 || null, Boolean(blockedSensitive), blockedReason || null) : false;
  res.json({ success: ok });
});

app.use('/api/v1/webhook/ingress', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.method !== 'POST') return next();
    const sd = req.body?.sensorData || {};
    const audioB64 = String(sd.audioBase64 || req.body?.audioBase64 || '');
    if (audioB64.length < 1200) return next();

    // Se janela de cadastro multi-dispositivo estiver ativa, grava a amostra vinda do PC
    if (activeVoiceEnrollSession && Date.now() < activeVoiceEnrollSession.expiresAt) {
      const sess = activeVoiceEnrollSession;
      try {
        const enrolled = await enrollSpeakerVoice(sess.name, audioB64, sess.role);
        sess.collected += 1;
        const done = sess.collected >= sess.targetSamples;
        const msg = done
          ? `Cadastro de voz no PC concluído para ${sess.name} (${enrolled.samplesCount} amostras).`
          : `Amostra ${sess.collected} de ${sess.targetSamples} gravada no PC para ${sess.name}. Fale mais uma frase.`;
        if (done) activeVoiceEnrollSession = null;
        else sess.expiresAt = Date.now() + 75000;
        return res.json({ success: true, agent: 'JARVIS Biometria', response: msg, keepAwake: !done });
      } catch {
        return res.json({ success: true, agent: 'JARVIS Biometria', response: `Fala curta no PC para ${sess.name}. Repita uma frase de 3 segundos.`, keepAwake: true });
      }
    }

    const bio = await Promise.race([
      runCpuBoundTask('bio', () => identifySpeaker(audioB64, { hasWakeWord: true })).catch(() => null),
      new Promise<any>((r) => setTimeout(() => r(null), 2200))
    ]);

    if (bio) {
      console.log(`🖥️ [WebPC Bio] Locutor: ${bio.name} (score=${bio.confidence}, learn=${Boolean(bio.continuousLearned)})`);
      if (bio.identified) {
        req.body.identityToken = bio.role === 'admin' ? `${bio.name}-Admin` : bio.name;
        if (req.body.sensorData && typeof req.body.sensorData === 'object') {
          req.body.sensorData.speakerName = bio.name;
          req.body.sensorData.speakerConfidence = bio.confidence;
        }
      } else if (bio.lockEnabled && bio.hasRegisteredProfiles) {
        console.log(`🛡️ [WebPC Bio] Voz não cadastrada bloqueada no navegador (score=${bio.confidence}).`);
        return res.json({ success: true, silentIgnore: true, ignored: true, reason: 'voice_lock_unregistered' });
      }
    }
  } catch {}
  return next();
});

app.post('/api/v1/webhook/ingress', (req: Request, res: Response, next: NextFunction) => ((req as any).__ingressGuardPassed ? next() : webhookRateLimiter(req, res, () => requireDeviceOrJwtAuth(req, res, next))), validateWebhookIngress, handleWebhookIngress);

const waWebhookSeenIds = new Map<string, number>();
setInterval(() => {
  const now = Date.now();
  for (const [k, exp] of waWebhookSeenIds.entries()) if (now > exp) waWebhookSeenIds.delete(k);
}, 5 * 60 * 1000).unref();

app.post('/api/v1/webhook/whatsapp', webhookRateLimiter, async (req: Request, res: Response) => {
  try {
    let expectedKey = (process.env.EVOLUTION_API_KEY || '').trim();
    if (!expectedKey) {
      const r = await pool.query("SELECT config FROM external_connectors WHERE LOWER(provider_key) = 'whatsapp' LIMIT 1;").catch(() => ({ rows: [] as any[] }));
      const cfg = r.rows[0]?.config || {};
      expectedKey = String(cfg.api_key || cfg.auth_token || '').trim();
    }
    const providedKey = String(req.headers['apikey'] || req.headers['x-api-key'] || req.body?.apikey || '').trim();
    if (!expectedKey || !providedKey || !timingSafeEqualStr(providedKey, expectedKey)) {
      return res.status(401).json({ success: false, error: 'Chave Evolution API inválida.' });
    }

    const eventName = String(req.body?.event || '').toLowerCase();
    if (eventName && eventName !== 'messages.upsert' && eventName !== 'messages_upsert') {
      return res.status(200).json({ success: true, ignored: true, reason: 'event_ignored' });
    }

    const data = req.body?.data || {};
    const key = data.key || {};
    const remoteJid = String(key.remoteJid || '');
    if (key.fromMe === true || !remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') {
      return res.status(200).json({ success: true, ignored: true });
    }

    const msgId = String(key.id || '');
    if (msgId) {
      if (waWebhookSeenIds.has(msgId)) return res.status(200).json({ success: true, deduplicated: true });
      waWebhookSeenIds.set(msgId, Date.now() + 5 * 60 * 1000);
    }

    const msgObj = data.message || {};
    const text = String(
      msgObj.conversation ||
      msgObj.extendedTextMessage?.text ||
      msgObj.imageMessage?.caption ||
      ''
    ).trim();
    if (!text) return res.status(200).json({ success: true, ignored: true, reason: 'empty_text' });

    const senderNumber = remoteJid.split('@')[0].replace(/\D/g, '');
    // __WHATSAPP_ANTI_LOOP_GUARD__
    if (remoteJid.endsWith('@lid')) {
      return res.status(200).json({ success: true, ignored: true, reason: 'lid_ignored' });
    }
    const allowedWaEnv = String(process.env.ALLOWED_WHATSAPP_NUMBERS || process.env.ADMIN_WHATSAPP_SELF || '')
      .split(',')
      .map((n) => n.replace(/\D/g, '').slice(-8))
      .filter(Boolean);
    const senderLast8 = senderNumber.slice(-8);
    if (!senderLast8 || !allowedWaEnv.includes(senderLast8)) {
      return res.status(200).json({ success: true, ignored: true, reason: 'sender_not_whitelisted' });
    }
    if (!/\bjarvis\b/i.test(text)) {
      return res.status(200).json({ success: true, ignored: true, reason: 'missing_wake_word' });
    }
    if (!(globalThis as any).__waSenderCooldown) (globalThis as any).__waSenderCooldown = new Map<string, number>();
    const waCoolMap: Map<string, number> = (globalThis as any).__waSenderCooldown;
    const lastWaAt = waCoolMap.get(senderLast8) || 0;
    if (Date.now() - lastWaAt < 15000) {
      return res.status(200).json({ success: true, ignored: true, reason: 'sender_cooldown_anti_loop' });
    }
    waCoolMap.set(senderLast8, Date.now());
    const pushName = String(data.pushName || senderNumber || 'WhatsApp').trim();
    res.status(200).json({ success: true, accepted: true });

    (async () => {
      try {
        const out: any = await processarExecucaoWorkflow(pushName, text, `wa_${senderNumber}`, {
          type: 'whatsapp_webhook',
          inputSource: 'evolution_api',
          senderNumber,
          prompt: text,
          textPrompt: text
        });
        const reply = String(out?.data?.response || out?.response || '').trim();
        if (reply && senderNumber) {
          const { executeExternalConnector } = await import('./services/integrationService.js');
          await executeExternalConnector({
            providerKey: 'whatsapp',
            action: 'send_message',
            payload: { number: senderNumber, text: reply }
          });
        }
      } catch (err: any) {
        console.error('[Webhook WhatsApp] Falha no processamento:', err?.message || err);
      }
    })();
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro interno' });
  }
});

app.post('/api/v1/audio/transcribe', requireDeviceOrJwtAuth, handleLocalAudioTranscribe);
app.all('/api/v1/webhook/agents/:slug', webhookRateLimiter, requireWebhookAuth, asyncWebhookQueueMiddleware, handleAgentProductionWebhook);
app.all('/api/v1/webhook-test/agents/:slug', webhookRateLimiter, requireWebhookAuth, asyncWebhookQueueMiddleware, handleAgentTestWebhook);
app.all('/api/v1/webhook/global/:key', webhookRateLimiter, requireWebhookAuth, asyncWebhookQueueMiddleware, handleGlobalWebhookTrigger);
app.all('/api/v1/webhook-test/global/:key', webhookRateLimiter, requireWebhookAuth, asyncWebhookQueueMiddleware, handleGlobalWebhookTrigger);

// 9. Health Check
app.post(["/api/v1/webmcp", "/api/v1/webmcp/mcp"], requireJwtAuth, handleWebMcpJsonRpc);

app.use("/api/v1", knowledgeCacheRoutes);


// Co-Piloto de Rotina: Reuniões/Consultas (Whisper Local Longo) + Rotinas Compostas
app.post('/api/v1/meetings/transcribe', requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const { audioBase64, titulo, ext } = req.body || {};
    const out = await transcribeLongMeetingAudio(String(audioBase64 || ''), String(titulo || 'Reunião / Consulta'), String(ext || 'm4a'));
    return res.status(out.success ? 200 : 400).json(out);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao transcrever reunião' });
  }
});

app.get('/api/v1/meetings', requireDeviceOrJwtAuth, async (_req: Request, res: Response) => {
  try {
    const r = await pool.query('SELECT id, titulo, duracao_segundos, resumo_executivo, decisoes, prazos, notion_url, created_at FROM reunioes_atas ORDER BY id DESC LIMIT 30;');
    return res.json({ success: true, data: r.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.get('/api/v1/routines', requireDeviceOrJwtAuth, async (_req: Request, res: Response) => {
  try {
    const r = await pool.query('SELECT * FROM jarvis_routines ORDER BY id ASC;');
    return res.json({ success: true, data: r.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
});

app.get('/health', (_req: Request, res: Response) => {
  return res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    sandboxMode: IS_SANDBOX_MODE,
    environment: process.env.NODE_ENV || 'development'
  });
});

app.use('/api/v1/queue', requireJwtAuth, queueRouter);
app.use("/api/v1/vision", requireDeviceOrJwtAuth, visionAccessRoutes);
app.post('/api/v1/queue/enqueue', requireJwtAuth, async (req, res) => {
  try {
    const { jobType, payload, priority, delaySeconds } = req.body || {};
    if (!jobType) return res.status(400).json({ success: false, error: 'jobType obrigatorio' });
    const job = await enqueueJob(jobType, payload || {}, { priority, delaySeconds });
    return res.status(202).json({ success: true, job });
  } catch (e: any) { return res.status(500).json({ success: false, error: e.message }); }
});

// 10. Roteamento de Telas
const staticCandidates = [
  path.resolve(currentDir, '../dist'),
  path.resolve(currentDir, '../../dist'),
  path.resolve(process.cwd(), 'dist'),
  path.resolve(process.cwd(), 'public')
];
const clientDistPath = staticCandidates.find((dir) => fs.existsSync(dir)) || staticCandidates[0];

if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));

  app.get(['/settings', '/settings.html'], (_req: Request, res: Response) => {
    const settingsFile = path.join(clientDistPath, 'settings.html');
    if (fs.existsSync(settingsFile)) {
      return res.sendFile(settingsFile);
    }
    return res.sendFile(path.join(clientDistPath, 'index.html'));
  });

  app.get('*', (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/health')) {
      return next();
    }
    const indexFile = path.join(clientDistPath, 'index.html');
    if (fs.existsSync(indexFile)) {
      return res.sendFile(indexFile);
    }
    return next();
  });
}

// 11. Interceptor Global de Erros
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  console.error('💥 [Global Error Interceptor]:', err.message);
  if (typeof dispatchErrorTrigger === 'function') {
    dispatchErrorTrigger({
      sourceNode: 'Global Error Interceptor (Express)',
      sourceSlug: 'express_server',
      errorMessage: err.message || 'Erro interno não tratado.',
      stackTrace: err.stack,
      inputPayload: req.body,
      severity: 'high'
    }).catch(() => null);
  }
  return res.status(500).json({
    success: false,
    error: err.message || 'Falha interna no servidor.'
  });
});

if (!IS_SANDBOX_MODE) {
  syncModelsFromGistAndHealAgents().catch(() => {});
  setInterval(() => {
    syncModelsFromGistAndHealAgents().catch(() => {});
  }, 5 * 60 * 1000);
}

const server = http.createServer(app);
initBrainWebSocketServer(server);

startQueueWorker().catch(console.error);

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`🚀 Servidor backend e WebSocket Neural rodando na porta ${PORT} (Sandbox: ${IS_SANDBOX_MODE})`);
  try {
    await testConnection();
    if (!IS_SANDBOX_MODE) {
      await initializeDatabaseSchema();
      await initializeTriggerSchema();
      startScheduleTriggerEngine();
      startAgentWatchdog();
      startMemoryAndBackupScheduler();
      startMemoryJanitorScheduler();
      warmUpTtsWorker();
    }
  } catch (err: any) {
    console.error('❌ Falha na inicialização do banco/esquema:', err.message);
  }
});
