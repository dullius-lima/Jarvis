import { announcePerimeterOnAlexa, getVisionAutomationConfig, saveVisionAutomationConfig, triggerEmptyHouseDeterrence } from '../services/vision/alexaVisionBridge.js';
import fs from 'fs';
import path from 'path';
import { Router, Request, Response } from 'express';
import { pool } from '../config/database.js';
import {
  ensureVisionAccessTables,
  ingestVisionDetection,
  ProfileCategory,
  upsertLearnedProfileAndVehicle
} from '../services/vision/accessTriageService.js';
import {
  confirmQueuedVisionEntity,
  ensureVisionLearningQueue,
  processPerimeterFrame
} from '../services/vision/visionProfilerService.js';
import {
  mineRoutinesFromAccessEvents,
  startRoutineLearnerScheduler
} from '../services/vision/routineLearnerService.js';

const router = Router();
startRoutineLearnerScheduler();

const DAY_NAMES_PT = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado'
];

// 1. Triagem rápida determinística (0 tokens para conhecidos)
router.get('/automation-config', async (_req: Request, res: Response) => {
  try {
    const cfg = await getVisionAutomationConfig();
    return res.status(200).json({ success: true, config: cfg });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao carregar config' });
  }
});

router.post('/automation-config', async (req: Request, res: Response) => {
  try {
    const saved = await saveVisionAutomationConfig(req.body || {});
    return res.status(200).json({ success: true, config: saved });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao salvar config' });
  }
});

router.post('/test-porteiro', async (req: Request, res: Response) => {
  try {
    const out = await announcePerimeterOnAlexa({
      cameraId: String(req.body?.camera_id || 'cam2'),
      isKnown: req.body?.isKnown !== false,
      category: String(req.body?.category || 'visitante'),
      label: req.body?.label || 'Teste do Porteiro Vocal',
      plate: req.body?.plate || null,
      vehicleType: req.body?.vehicleType || null,
      forceTest: true
    });
    return res.status(200).json({ success: true, data: out });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro no teste do porteiro' });
  }
});

router.post('/test-deterrence', async (req: Request, res: Response) => {
  try {
    const out = await triggerEmptyHouseDeterrence({
      cameraId: String(req.body?.camera_id || 'cam2'),
      vehicleType: req.body?.vehicle_type || null,
      plate: req.body?.plate || null,
      forceTest: req.body?.forceTest !== false
    });
    return res.status(200).json({ success: true, data: out });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro no teste de dissuasão' });
  }
});

router.post('/ingest-event', async (req: Request, res: Response) => {
  try {
    const { camera_id } = req.body || {};
    if (!camera_id) {
      return res.status(400).json({ success: false, error: 'camera_id é obrigatório.' });
    }
    const outcome = await ingestVisionDetection(req.body);
    return res.status(200).json(outcome);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro na triagem visual' });
  }
});

// 2. Pipeline completo: Triagem 0-token -> se novo, extrai dossiê LLM + guarda 189d + alerta WhatsApp
router.post('/analyze-and-learn', async (req: Request, res: Response) => {
  try {
    const { camera_id } = req.body || {};
    if (!camera_id) {
      return res.status(400).json({ success: false, error: 'camera_id é obrigatório.' });
    }
    const outcome = await processPerimeterFrame(req.body);
    return res.status(200).json(outcome);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro na perícia multimodal' });
  }
});

// 3. Confirmação/batismo estruturado de perfil pendente
router.post('/confirm-learning', async (req: Request, res: Response) => {
  try {
    const { name, category } = req.body || {};
    if (!name || !category) {
      return res.status(400).json({ success: false, error: 'name e category são obrigatórios.' });
    }
    const result = await confirmQueuedVisionEntity(req.body);
    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao confirmar aprendizagem' });
  }
});

// 4. Confirmação por frase natural do WhatsApp (ex: "Salvar como Dona Maria, diarista")
router.post('/whatsapp-reply', async (req: Request, res: Response) => {
  try {
    const rawText = String(req.body?.text || req.body?.message || '').trim();
    if (!rawText) {
      return res.status(400).json({ success: false, error: 'text é obrigatório.' });
    }

    const lower = rawText.toLowerCase();
    let category: ProfileCategory = 'visitante';
    if (/residente|morador/.test(lower)) category = 'residente';
    else if (/familiar|esposa|m[aã]e|pai|filh[oa]|irm[aã]o|irm[aã]|fam[ií]lia/.test(lower)) category = 'familiar';
    else if (/funcion[aá]ri[oa]|diarista|jardineir[oa]|piscineir[oa]|prestador|t[eé]cnic[oa]/.test(lower)) category = 'funcionario';
    else if (/entregador|mercado livre|shopee|ifood|correios|motoboy/.test(lower)) category = 'entregador';

    const cleaned = rawText
      .replace(/^(salvar\s+como|esse\s+[eé]\s+|essa\s+[eé]\s+|cadastrar\s+como|pode\s+salvar\s+como)\s*/i, '')
      .trim();

    const parts = cleaned.split(/[,-]/).map((s) => s.trim()).filter(Boolean);
    const name = parts[0] || cleaned;
    const roleDetail = parts.slice(1).join(' - ') || category;

    const result = await confirmQueuedVisionEntity({
      queue_id: req.body?.queue_id ? Number(req.body.queue_id) : undefined,
      name,
      category,
      role_detail: roleDetail
    });

    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao processar resposta natural' });
  }
});

// 5. Fila de desconhecidos aguardando classificação
router.get('/pending', async (_req: Request, res: Response) => {
  try {
    await ensureVisionLearningQueue();
    const qRes = await pool.query(
      `SELECT * FROM vision_learning_queue WHERE status = 'pending_confirmation' ORDER BY id DESC LIMIT 50;`
    );
    return res.status(200).json({ success: true, total: qRes.rows.length, pending: qRes.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao consultar fila' });
  }
});

// 6. Cadastro/Promoção direta de Perfil e Veículo
router.post('/profiles/upsert', async (req: Request, res: Response) => {
  try {
    const { category } = req.body || {};
    if (!category) {
      return res.status(400).json({ success: false, error: 'category é obrigatório.' });
    }
    const result = await upsertLearnedProfileAndVehicle(req.body);
    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao salvar perfil/veículo' });
  }
});

// 7. Consulta rápida do histórico de chegadas/passagens
router.get('/events', async (req: Request, res: Response) => {
  try {
    await ensureVisionAccessTables();
    const limit = Math.min(Number(req.query.limit || 30), 200);
    const category = req.query.category ? String(req.query.category) : null;

    const query = category
      ? `SELECT e.*, p.name AS profile_name, p.role_detail, v.brand_model, v.color AS vehicle_color, v.vehicle_type
         FROM access_events e
         LEFT JOIN entity_profiles p ON p.id = e.profile_id
         LEFT JOIN vehicle_registry v ON v.id = e.vehicle_id
         WHERE e.detected_category = $1
         ORDER BY e.created_at DESC LIMIT $2;`
      : `SELECT e.*, p.name AS profile_name, p.role_detail, v.brand_model, v.color AS vehicle_color, v.vehicle_type
         FROM access_events e
         LEFT JOIN entity_profiles p ON p.id = e.profile_id
         LEFT JOIN vehicle_registry v ON v.id = e.vehicle_id
         ORDER BY e.created_at DESC LIMIT $1;`;

    const result = await pool.query(query, category ? [category, limit] : [limit]);
    return res.status(200).json({ success: true, total: result.rows.length, events: result.rows });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao listar eventos' });
  }
});

// 8. Lista perfis e veículos cadastrados
router.get('/profiles', async (_req: Request, res: Response) => {
  try {
    await ensureVisionAccessTables();
    const [profilesRes, vehiclesRes] = await Promise.all([
      pool.query(
        `SELECT id, entity_key, name, category, role_detail, company_or_relation, visual_traits, is_permanent, visit_count, last_seen_at, expires_at
         FROM entity_profiles ORDER BY last_seen_at DESC LIMIT 100;`
      ),
      pool.query(
        `SELECT v.*, p.name AS owner_name
         FROM vehicle_registry v
         LEFT JOIN entity_profiles p ON p.id = v.owner_profile_id
         ORDER BY v.last_seen_at DESC LIMIT 100;`
      )
    ]);
    return res.status(200).json({
      success: true,
      profiles: profilesRes.rows,
      vehicles: vehiclesRes.rows
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao listar perfis' });
  }
});

// 9. Listar rotinas aprendidas automaticamente
router.get('/routines', async (_req: Request, res: Response) => {
  try {
    await ensureVisionAccessTables();
    const rRes = await pool.query(
      `SELECT * FROM learned_routines WHERE is_active = true ORDER BY day_of_week ASC, window_start ASC;`
    );
    const enriched = rRes.rows.map((r: any) => ({
      ...r,
      day_name: DAY_NAMES_PT[Number(r.day_of_week)] || String(r.day_of_week)
    }));
    return res.status(200).json({ success: true, total: enriched.length, routines: enriched });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao listar rotinas' });
  }
});

// 10. Executar mineração de rotinas agora (0 tokens)
router.post('/routines/mine', async (req: Request, res: Response) => {
  try {
    const result = await mineRoutinesFromAccessEvents({
      lookbackDays: req.body?.lookbackDays ? Number(req.body.lookbackDays) : 35,
      minSamples: req.body?.minSamples ? Number(req.body.minSamples) : 2
    });
    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erro ao minerar rotinas' });
  }
});

export default router;
