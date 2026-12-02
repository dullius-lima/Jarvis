import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pool } from '../../config/database.js';
import {
  ingestVisionDetection,
  normalizePlate,
  ProfileCategory,
  upsertLearnedProfileAndVehicle,
  VisionDetectionInput
} from './accessTriageService.js';

export interface MultimodalDossier {
  person: {
    detected: boolean;
    estimated_profile: ProfileCategory;
    gender_age_estimate: string;
    physical_traits: string;
    clothing_description: string;
    uniform_or_badge: string;
    accessories: string[];
    confidence: number;
  };
  vehicle: {
    detected: boolean;
    plate_read: string | null;
    vehicle_type: string;
    brand_model_estimate: string;
    color: string;
    distinctive_marks: string;
  };
  summary_pt: string;
}

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'data', 'vision_snapshots');
let queueReady = false;

export async function ensureVisionLearningQueue(): Promise<void> {
  if (queueReady) return;
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vision_learning_queue (
      id SERIAL PRIMARY KEY,
      event_id BIGINT NULL,
      camera_id VARCHAR(80) NOT NULL,
      profile_id INTEGER REFERENCES entity_profiles(id) ON DELETE SET NULL,
      vehicle_id INTEGER REFERENCES vehicle_registry(id) ON DELETE SET NULL,
      inferred_category VARCHAR(40) NOT NULL DEFAULT 'desconhecido',
      plate_read VARCHAR(16) DEFAULT NULL,
      dossier JSONB NOT NULL DEFAULT '{}'::jsonb,
      summary_text TEXT NOT NULL DEFAULT '',
      snapshot_path TEXT DEFAULT '',
      status VARCHAR(30) NOT NULL DEFAULT 'pending_confirmation',
      confirmed_name VARCHAR(150) DEFAULT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      resolved_at TIMESTAMP WITH TIME ZONE DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_vision_queue_status ON vision_learning_queue(status, created_at DESC);
  `);
  queueReady = true;
}

function saveSnapshotFromDataUrl(dataUrl: string | null): string {
  if (!dataUrl) return '';
  try {
    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
    const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 1500) return '';
    const fileName = `snap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.jpg`;
    const fullPath = path.join(SNAPSHOT_DIR, fileName);
    fs.writeFileSync(fullPath, buf);
    return fullPath;
  } catch {
    return '';
  }
}

function loadImageAsDataUrl(imageBase64?: string, snapshotPath?: string): string | null {
  if (imageBase64 && imageBase64.trim().length > 50) {
    return imageBase64.startsWith('data:')
      ? imageBase64
      : `data:image/jpeg;base64,${imageBase64.replace(/^data:image\/\w+;base64,/, '')}`;
  }
  if (snapshotPath && fs.existsSync(snapshotPath)) {
    const buf = fs.readFileSync(snapshotPath);
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  }
  return null;
}

async function resolveVisionApiKey(): Promise<string> {
  if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim()) {
    return process.env.GROQ_API_KEY.trim();
  }
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const m = fs.readFileSync(envPath, 'utf8').match(/^GROQ_API_KEY=(.+)$/m);
      if (m && m[1].trim()) return m[1].trim().replace(/^["']|["']$/g, '');
    }
  } catch {}
  try {
    const cfgRes = await pool.query(`SELECT api_key FROM jarvis_config WHERE api_key IS NOT NULL AND api_key <> '' LIMIT 1;`);
    if (cfgRes.rows[0]?.api_key) return String(cfgRes.rows[0].api_key).trim();
  } catch {}
  try {
    const agRes = await pool.query(`SELECT api_key FROM ai_agents WHERE provider = 'groq' AND api_key IS NOT NULL AND api_key <> '' LIMIT 1;`);
    if (agRes.rows[0]?.api_key) return String(agRes.rows[0].api_key).trim();
  } catch {}
  return '';
}

async function callVisionModelForDossier(
  dataUrl: string | null,
  hints: { plate?: string | null; vehicle_type?: string | null; vehicle_color?: string | null; vehicle_model?: string | null; camera_id: string }
): Promise<MultimodalDossier> {
  const fallbackDossier: MultimodalDossier = {
    person: {
      detected: false,
      estimated_profile: 'visitante',
      gender_age_estimate: 'Sem pessoa nítida',
      physical_traits: '',
      clothing_description: 'Não detalhada',
      uniform_or_badge: '',
      accessories: [],
      confidence: 0.4
    },
    vehicle: {
      detected: Boolean(hints.plate || hints.vehicle_model || hints.vehicle_type),
      plate_read: normalizePlate(hints.plate),
      vehicle_type: hints.vehicle_type || 'carro',
      brand_model_estimate: hints.vehicle_model || 'Não identificado',
      color: hints.vehicle_color || 'Não identificada',
      distinctive_marks: ''
    },
    summary_pt: `Captura na câmara ${hints.camera_id}. Abra a foto para classificar.`
  };

  const groqKey = await resolveVisionApiKey();
  if (!dataUrl || !groqKey) {
    return fallbackDossier;
  }

  const systemPrompt = `Você é o Perito Visual do JARVIS (segurança residencial).
Observe a imagem da câmera e descreva com precisão cirúrgica TODAS as características visíveis (cores, roupas, traços físicos, acessórios, tipo/marca/cor de veículo e placa).
NUNCA responda "Não identificado" se houver pessoa ou veículo visível na foto: descreva o que você realmente enxerga (ex: "Homem de pele parda, cabelo curto preto, camiseta vermelha, bermuda jeans azul e chinelo" ou "Hatch prata estacionado na garagem").

Classificação de perfil:
- "entregador": capacete, bag térmica, colete refletivo, pacote/caixa nas mãos, moto com baú ou furgão comercial.
- "funcionario": escada, ferramentas, uniforme técnico/limpeza/jardinagem/obra.
- "visitante": roupa casual comum sem carga nem uniforme técnico.
- "desconhecido": apenas veículo sem pessoa visível ou imagem muito distante.

Responda APENAS em JSON válido (sem markdown):
{
  "person": {
    "detected": true,
    "estimated_profile": "entregador" | "funcionario" | "visitante" | "desconhecido",
    "gender_age_estimate": "ex: Homem adulto (~35 anos) ou Sem pessoa visível",
    "physical_traits": "ex: Pele clara, cabelo curto escuro, barba curta, porte médio",
    "clothing_description": "ex: Camiseta preta estampada, calça jeans escura, tênis branco",
    "uniform_or_badge": "ex: Nenhum ou Uniforme azul",
    "accessories": ["boné", "mochila"],
    "confidence": 0.90
  },
  "vehicle": {
    "detected": true,
    "plate_read": "ABC1D23 ou null",
    "vehicle_type": "carro" | "moto" | "van" | "caminhonete" | "nenhum",
    "brand_model_estimate": "ex: Volkswagen Gol / Honda CG 160",
    "color": "ex: Prata",
    "distinctive_marks": "ex: Película escura, sem baú"
  },
  "summary_pt": "Descrição detalhada em 2 frases com cores, roupas e ação."
}`;

  try {
    const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqKey}`
      },
      body: JSON.stringify({
        model: process.env.VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct',
        temperature: 0.15,
        max_tokens: 750,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Câmara: ${hints.camera_id}. Deteção local: tipo_veiculo=${hints.vehicle_type || 'nenhum'}, placa=${hints.plate || 'não lida'}. Descreva em detalhes quem ou o que aparece dentro da área monitorada.`
              },
              { type: 'image_url', image_url: { url: dataUrl } }
            ]
          }
        ]
      }),
      signal: AbortSignal.timeout(18000)
    });

    const json: any = await resp.json();
    const rawContent: string = json?.choices?.[0]?.message?.content || '';
    const match = rawContent.match(/\{[\s\S]*\}/);
    if (!match) return fallbackDossier;

    const parsed = JSON.parse(match[0]);
    const finalPlate = normalizePlate(parsed?.vehicle?.plate_read) || normalizePlate(hints.plate);

    return {
      person: {
        detected: Boolean(parsed?.person?.detected),
        estimated_profile: parsed?.person?.estimated_profile || (parsed?.person?.detected ? 'visitante' : 'desconhecido'),
        gender_age_estimate: String(parsed?.person?.gender_age_estimate || 'Sem pessoa visível'),
        physical_traits: String(parsed?.person?.physical_traits || ''),
        clothing_description: String(parsed?.person?.clothing_description || 'Não detalhada'),
        uniform_or_badge: String(parsed?.person?.uniform_or_badge || ''),
        accessories: Array.isArray(parsed?.person?.accessories) ? parsed.person.accessories : [],
        confidence: Number(parsed?.person?.confidence || 0.8)
      },
      vehicle: {
        detected: Boolean(parsed?.vehicle?.detected || finalPlate),
        plate_read: finalPlate,
        vehicle_type: String(parsed?.vehicle?.vehicle_type || hints.vehicle_type || 'nenhum'),
        brand_model_estimate: String(parsed?.vehicle?.brand_model_estimate || hints.vehicle_model || 'Não identificado'),
        color: String(parsed?.vehicle?.color || hints.vehicle_color || 'Não identificada'),
        distinctive_marks: String(parsed?.vehicle?.distinctive_marks || '')
      },
      summary_pt: String(parsed?.summary_pt || fallbackDossier.summary_pt)
    };
  } catch {
    return fallbackDossier;
  }
}

async function notifyOwnerWhatsApp(messageText: string, imageBase64?: string) {
  try {
    const adminPhone = process.env.ADMIN_WHATSAPP_NUMBER || process.env.OWNER_WHATSAPP || '';
    if (!adminPhone) return { sent: false };
    const baseUrl = (process.env.SERVER_BASE_URL || 'http://127.0.0.1:3333').replace(/\/+$/, '');
    await fetch(`${baseUrl}/api/v1/whatsapp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        number: adminPhone,
        text: messageText,
        mediaBase64: imageBase64 || undefined
      })
    }).catch(() => {});
    return { sent: true };
  } catch {
    return { sent: false };
  }
}

export async function processPerimeterFrame(
  input: VisionDetectionInput & { image_base64?: string; notify_whatsapp?: boolean }
) {
  await ensureVisionLearningQueue();

  const triage = await ingestVisionDetection(input);
  if (triage.decision === 'SILENT_LOG_ONLY') {
    return triage;
  }

  // Disparo instantâneo (0 tokens): se desconhecido e casa vazia, acende luz da varanda e toca som na Alexa da cozinha agora
  triggerEmptyHouseDeterrence({
    cameraId: input.camera_id,
    vehicleType: input.vehicle_type || null,
    plate: input.plate || null
  }).catch(() => {});

  const dataUrl = loadImageAsDataUrl(
    input.image_base64,
    input.person_crop_path || input.vehicle_crop_path || input.snapshot_path
  );
  const savedSnapPath = saveSnapshotFromDataUrl(dataUrl) || input.snapshot_path || '';

  const dossier = await callVisionModelForDossier(dataUrl, {
    plate: input.plate,
    vehicle_type: input.vehicle_type,
    vehicle_color: input.vehicle_color,
    vehicle_model: input.vehicle_model,
    camera_id: input.camera_id
  });

  const resolvedPlate = dossier.vehicle.plate_read || normalizePlate(input.plate);
  const category: ProfileCategory = dossier.person.detected
    ? (dossier.person.estimated_profile || 'visitante')
    : 'desconhecido';

  const personDetail = [
    dossier.person.gender_age_estimate,
    dossier.person.physical_traits,
    dossier.person.clothing_description
  ]
    .filter((x) => x && x !== 'Sem pessoa visível' && x !== 'Não detalhada')
    .join(' • ');

  const timeStr = new Date().toLocaleTimeString('pt-BR', {
    timeZone: 'America/Campo_Grande',
    hour: '2-digit',
    minute: '2-digit'
  });

  const alertText =
    `👁️ *JARVIS Perímetro (${input.camera_id} • ${timeStr})*\n` +
    `• *Perfil:* ${category.toUpperCase()}\n` +
    (dossier.person.detected
      ? `• *Pessoa:* ${personDetail || dossier.person.clothing_description}` +
        (dossier.person.accessories.length ? ` (${dossier.person.accessories.join(', ')})` : '') +
        `\n`
      : `• *Pessoa:* Nenhuma pessoa nítida no quadro\n`) +
    (dossier.vehicle.detected && dossier.vehicle.vehicle_type !== 'nenhum'
      ? `• *Veículo:* ${dossier.vehicle.brand_model_estimate} (${dossier.vehicle.color}) | Placa: *${resolvedPlate || 'não legível'}*\n`
      : '') +
    `• *Análise:* ${dossier.summary_pt}`;

  // Deduplicação: se já existe item pendente na mesma câmara nos últimos 5 minutos, atualiza em vez de duplicar
  const dupRes = await pool.query(
    `SELECT * FROM vision_learning_queue
     WHERE status = 'pending_confirmation'
       AND camera_id = $1
       AND inferred_category = $2
       AND COALESCE(plate_read, '') = COALESCE($3, '')
       AND created_at >= NOW() - INTERVAL '5 minutes'
     ORDER BY id DESC LIMIT 1;`,
    [input.camera_id, category, resolvedPlate || '']
  );

  if (dupRes.rows.length > 0) {
    const existing = dupRes.rows[0];
    if (existing.snapshot_path && savedSnapPath && existing.snapshot_path !== savedSnapPath) {
      fs.unlink(existing.snapshot_path, () => {});
    }
    const upd = await pool.query(
      `UPDATE vision_learning_queue
       SET dossier = $1,
           summary_text = $2,
           snapshot_path = COALESCE(NULLIF($3, ''), snapshot_path),
           created_at = NOW()
       WHERE id = $4
       RETURNING *;`,
      [JSON.stringify(dossier), alertText, savedSnapPath, existing.id]
    );
    return {
      success: true,
      decision: 'DEDUPLICATED_UPDATED',
      queue_id: upd.rows[0].id,
      dossier
    };
  }

  const tempLabel = resolvedPlate
    ? `${category.toUpperCase()}_${resolvedPlate}`
    : `${category.toUpperCase()}_${new Date().toISOString().slice(0, 10)}_${Math.floor(100 + Math.random() * 900)}`;

  const saved = await upsertLearnedProfileAndVehicle({
    name: tempLabel,
    category,
    role_detail: personDetail || dossier.summary_pt,
    company_or_relation: dossier.person.uniform_or_badge || 'Registro automático 189d',
    visual_traits: {
      gender_age: dossier.person.gender_age_estimate,
      physical_traits: dossier.person.physical_traits,
      clothing: dossier.person.clothing_description,
      uniform: dossier.person.uniform_or_badge,
      accessories: dossier.person.accessories
    },
    face_embedding: input.face_embedding,
    snapshot_path: savedSnapPath,
    is_permanent: false,
    plate: resolvedPlate || undefined,
    vehicle_type: dossier.vehicle.vehicle_type,
    brand_model: dossier.vehicle.brand_model_estimate,
    color: dossier.vehicle.color,
    distinctive_marks: dossier.vehicle.distinctive_marks
  });

  const queueRes = await pool.query(
    `INSERT INTO vision_learning_queue
      (event_id, camera_id, profile_id, vehicle_id, inferred_category, plate_read, dossier, summary_text, snapshot_path, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending_confirmation')
     RETURNING *;`,
    [
      triage.staging_payload?.event_id || null,
      input.camera_id,
      saved.profile?.id || null,
      saved.vehicle?.id || null,
      category,
      resolvedPlate,
      JSON.stringify(dossier),
      alertText,
      savedSnapPath
    ]
  );

  if (input.notify_whatsapp !== false) {
    await notifyOwnerWhatsApp(alertText, input.image_base64);
  }

  return {
    success: true,
    decision: 'LEARNED_AND_QUEUED',
    llm_triggered: true,
    retention_policy_days: 189,
    queue_id: queueRes.rows[0].id,
    dossier,
    profile: saved.profile,
    vehicle: saved.vehicle
  };
}

export async function confirmQueuedVisionEntity(input: {
  queue_id?: number;
  name: string;
  category: ProfileCategory;
  role_detail?: string;
  company_or_relation?: string;
  is_permanent?: boolean;
}) {
  await ensureVisionLearningQueue();

  const qRes = input.queue_id
    ? await pool.query(`SELECT * FROM vision_learning_queue WHERE id = $1 LIMIT 1;`, [input.queue_id])
    : await pool.query(
        `SELECT * FROM vision_learning_queue WHERE status = 'pending_confirmation' ORDER BY id DESC LIMIT 1;`
      );

  if (qRes.rows.length === 0) {
    return { success: false, error: 'Nenhum registro pendente na fila de aprendizagem visual.' };
  }

  const item = qRes.rows[0];
  const dossier: MultimodalDossier = item.dossier || ({} as any);

  const updated = await upsertLearnedProfileAndVehicle({
    name: input.name,
    category: input.category,
    role_detail: input.role_detail || dossier?.person?.clothing_description || '',
    company_or_relation: input.company_or_relation || '',
    visual_traits: dossier?.person || {},
    snapshot_path: item.snapshot_path || '',
    is_permanent: input.is_permanent,
    plate: item.plate_read || undefined,
    vehicle_type: dossier?.vehicle?.vehicle_type,
    brand_model: dossier?.vehicle?.brand_model_estimate,
    color: dossier?.vehicle?.color,
    distinctive_marks: dossier?.vehicle?.distinctive_marks
  });

  await pool.query(
    `UPDATE vision_learning_queue
     SET status = 'confirmed',
         confirmed_name = $1,
         profile_id = $2,
         vehicle_id = $3,
         resolved_at = NOW()
     WHERE id = $4;`,
    [input.name, updated.profile?.id || null, updated.vehicle?.id || null, item.id]
  );

  return {
    success: true,
    queue_id: item.id,
    profile: updated.profile,
    vehicle: updated.vehicle
  };
}
