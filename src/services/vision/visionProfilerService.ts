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
    const sysRes = await pool.query(
      `SELECT value FROM system_configs WHERE key IN ('brain_llm_config', 'brain_config', 'brain_llm') ORDER BY updated_at DESC LIMIT 1;`
    );
    if (sysRes.rows[0]?.value) {
      const parsed = typeof sysRes.rows[0].value === 'string'
        ? JSON.parse(sysRes.rows[0].value)
        : sysRes.rows[0].value;
      const k = parsed?.saved_keys?.groq || parsed?.api_key || parsed?.apiKey || parsed?.groqApiKey;
      if (k && String(k).trim()) return String(k).trim();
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

function blendDescriptors(oldDesc: any, newDesc: any): number[] {
  if (!Array.isArray(newDesc) || newDesc.length === 0) {
    return Array.isArray(oldDesc) ? oldDesc : [];
  }
  if (!Array.isArray(oldDesc) || oldDesc.length !== newDesc.length) {
    return newDesc;
  }
  const blended = oldDesc.map((v: number, i: number) => Number(v) * 0.7 + Number(newDesc[i]) * 0.3);
  const norm = Math.sqrt(blended.reduce((acc, x) => acc + x * x, 0)) || 1;
  return blended.map((x) => Number((x / norm).toFixed(5)));
}

async function callVisionModelForDossier(
  fullDataUrl: string | null,
  cropDataUrl: string | null,
  hints: {
    plate?: string | null;
    vehicle_type?: string | null;
    vehicle_color?: string | null;
    vehicle_model?: string | null;
    person_detected?: boolean;
    camera_id: string;
  }
): Promise<MultimodalDossier> {
  const fallbackDossier: MultimodalDossier = {
    person: {
      detected: Boolean(hints.person_detected),
      estimated_profile: hints.person_detected ? 'visitante' : 'desconhecido',
      gender_age_estimate: hints.person_detected ? 'Pessoa detectada no perímetro' : 'Sem pessoa nítida',
      physical_traits: '',
      clothing_description: 'Não detalhada',
      uniform_or_badge: '',
      accessories: [],
      confidence: 0.5
    },
    vehicle: {
      detected: Boolean(hints.plate || hints.vehicle_model || hints.vehicle_type),
      plate_read: normalizePlate(hints.plate),
      vehicle_type: hints.vehicle_type || 'nenhum',
      brand_model_estimate: hints.vehicle_model || 'Não identificado',
      color: hints.vehicle_color || 'Não identificada',
      distinctive_marks: ''
    },
    summary_pt: `Captura na câmara ${hints.camera_id}. Abra a foto para classificar.`
  };

  const groqKey = await resolveVisionApiKey();
  const primaryImg = fullDataUrl || cropDataUrl;
  if (!primaryImg || !groqKey) {
    return fallbackDossier;
  }

  const systemPrompt = `Você é o Perito Visual Sênior do JARVIS (segurança residencial).
Você receberá a imagem da câmera (e, quando disponível, uma segunda imagem com RECORTE AMPLIADO do alvo detectado).
Use o RECORTE AMPLIADO para examinar detalhes finos (rosto, cabelo, cor/tipo de roupa, capacete, modelo/cor da moto ou carro, placa) e a CENA COMPLETA para entender a ação (ex.: pessoa saindo pela porta do carro, pessoa chegando de moto no portão, entregador na calçada).

REGRAS ESTRITAS:
1. Se o detector local sinalizou pessoa ou se houver qualquer pessoa visível (mesmo saindo do carro, de costas ou atrás das grades), marque "person.detected": true e descreva tudo o que vê!
2. NUNCA responda "Não identificado" se houver pessoa ou veículo visível.
3. Classifique "estimated_profile" como:
   - "entregador": capacete com bag/mochila térmica, colete refletivo, caixa/pacote nas mãos, moto com baú ou furgão comercial.
   - "funcionario": escada, ferramentas, uniforme técnico/limpeza/jardinagem/obra.
   - "visitante": roupa casual comum, moradores/familiares chegando de carro/moto ou a pé.
   - "desconhecido": apenas veículo sem nenhuma pessoa visível.

Responda APENAS em JSON válido (sem markdown):
{
  "person": {
    "detected": true,
    "estimated_profile": "entregador" | "funcionario" | "visitante" | "desconhecido",
    "gender_age_estimate": "ex: Mulher adulta (~30 anos) ou Homem de capacete",
    "physical_traits": "ex: Cabelo castanho preso, pele clara, porte médio",
    "clothing_description": "ex: Blusa branca, calça jeans azul, tênis",
    "uniform_or_badge": "ex: Nenhum ou Capacete preto fechado",
    "accessories": ["bolsa", "capacete"],
    "confidence": 0.92
  },
  "vehicle": {
    "detected": true,
    "plate_read": "ABC1D23 ou null",
    "vehicle_type": "carro" | "moto" | "van" | "caminhonete" | "nenhum",
    "brand_model_estimate": "ex: Honda CG 160 / Hatch cinza escuro",
    "color": "ex: Cinza escuro",
    "distinctive_marks": "ex: Saindo da garagem / Parada em frente ao portão"
  },
  "summary_pt": "Descrição objetiva em 2 frases detalhando quem é, o que veste, qual veículo e qual ação estava fazendo."
}`;

  const userContent: any[] = [
    {
      type: 'text',
      text: `Câmara: ${hints.camera_id}. Alerta local: pessoa_detectada=${Boolean(hints.person_detected)}, tipo_veiculo=${hints.vehicle_type || 'nenhum'}, placa=${hints.plate || 'não lida'}. Analise a cena completa e o recorte ampliado.`
    },
    { type: 'image_url', image_url: { url: primaryImg } }
  ];

  if (cropDataUrl && fullDataUrl && cropDataUrl !== fullDataUrl) {
    userContent.push({ type: 'image_url', image_url: { url: cropDataUrl } });
  }

  try {
    const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqKey}`
      },
      body: JSON.stringify({
        model: process.env.VISION_MODEL || 'disabled-vision',
        temperature: 0.12,
        max_tokens: 800,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent }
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
    const personDetected = Boolean(parsed?.person?.detected || hints.person_detected);

    return {
      person: {
        detected: personDetected,
        estimated_profile: parsed?.person?.estimated_profile || (personDetected ? 'visitante' : 'desconhecido'),
        gender_age_estimate: String(parsed?.person?.gender_age_estimate || (personDetected ? 'Pessoa no perímetro' : 'Sem pessoa visível')),
        physical_traits: String(parsed?.person?.physical_traits || ''),
        clothing_description: String(parsed?.person?.clothing_description || 'Não detalhada'),
        uniform_or_badge: String(parsed?.person?.uniform_or_badge || ''),
        accessories: Array.isArray(parsed?.person?.accessories) ? parsed.person.accessories : [],
        confidence: Number(parsed?.person?.confidence || 0.85)
      },
      vehicle: {
        detected: Boolean(parsed?.vehicle?.detected || finalPlate || hints.vehicle_type),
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
  input: VisionDetectionInput & {
    image_base64?: string;
    crop_base64?: string;
    person_detected?: boolean;
    notify_whatsapp?: boolean;
    visual_descriptor?: number[];
    matched_profile_id?: number | null;
    matched_profile_name?: string | null;
    matched_profile_category?: ProfileCategory | null;
  }
) {
  await ensureVisionLearningQueue();

  // Caminho A (0 Tokens): Perfil familiar/residente já reconhecido localmente pelo PerimeterGuard
  if (input.matched_profile_id && input.matched_profile_name) {
    const cat: ProfileCategory = input.matched_profile_category || 'familiar';
    await pool.query(
      `INSERT INTO access_events (camera_id, profile_id, detected_category, confidence, notes)
       VALUES ($1, $2, $3, $4, $5);`,
      [
        input.camera_id,
        input.matched_profile_id,
        cat,
        Number(input.confidence || 0.9),
        `Reconhecido automaticamente (0 tokens): ${input.matched_profile_name}`
      ]
    ).catch(() => {});

    // Refina suavemente o vetor visual do perfil reconhecido
    if (Array.isArray(input.visual_descriptor) && input.visual_descriptor.length > 0) {
      const pRow = await pool.query(`SELECT visual_traits FROM entity_profiles WHERE id = $1 LIMIT 1;`, [input.matched_profile_id]).catch(() => ({ rows: [] as any[] }));
      const traits = pRow.rows[0]?.visual_traits || {};
      traits.descriptor = blendDescriptors(traits.descriptor, input.visual_descriptor);
      await pool.query(`UPDATE entity_profiles SET visual_traits = $1, updated_at = NOW() WHERE id = $2;`, [JSON.stringify(traits), input.matched_profile_id]).catch(() => {});
    }

    return {
      success: true,
      decision: 'SILENT_LOG_ONLY',
      llm_triggered: false,
      tokens_used: 0,
      matched_profile: input.matched_profile_name
    };
  }

  const triage = await ingestVisionDetection(input);
  if (triage.decision === 'SILENT_LOG_ONLY') {
    return triage;
  }

  const fullDataUrl = loadImageAsDataUrl(
    input.image_base64,
    input.person_crop_path || input.vehicle_crop_path || input.snapshot_path
  );
  const cropDataUrl = loadImageAsDataUrl(input.crop_base64);

  const savedSnapPath = saveSnapshotFromDataUrl(cropDataUrl || fullDataUrl) || input.snapshot_path || '';

  const dossier = await callVisionModelForDossier(fullDataUrl, cropDataUrl, {
    plate: input.plate,
    vehicle_type: input.vehicle_type,
    vehicle_color: input.vehicle_color,
    vehicle_model: input.vehicle_model,
    person_detected: input.person_detected,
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

  const dupRes = await pool.query(
    `SELECT * FROM vision_learning_queue
     WHERE status = 'pending_confirmation'
       AND camera_id = $1
       AND inferred_category = $2
       AND COALESCE(plate_read, '') = COALESCE($3, '')
       AND created_at >= NOW() - INTERVAL '2 minutes'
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
      accessories: dossier.person.accessories,
      descriptor: Array.isArray(input.visual_descriptor) ? input.visual_descriptor : []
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
    await notifyOwnerWhatsApp(alertText, cropDataUrl || input.image_base64);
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

  // Recupera o descriptor visual capturado originalmente no profile temporário (se existir)
  let capturedDescriptor: number[] = [];
  if (item.profile_id) {
    const oldProf = await pool.query(`SELECT visual_traits FROM entity_profiles WHERE id = $1 LIMIT 1;`, [item.profile_id]).catch(() => ({ rows: [] as any[] }));
    if (Array.isArray(oldProf.rows[0]?.visual_traits?.descriptor)) {
      capturedDescriptor = oldProf.rows[0].visual_traits.descriptor;
    }
  }

  // Se já existir perfil permanente com esse mesmo nome, mescla os descritores visuais!
  const existingNamed = await pool.query(
    `SELECT id, visual_traits FROM entity_profiles WHERE LOWER(name) = LOWER($1) AND is_permanent = true LIMIT 1;`,
    [input.name.trim()]
  ).catch(() => ({ rows: [] as any[] }));

  const finalDescriptor = existingNamed.rows[0]?.visual_traits?.descriptor
    ? blendDescriptors(existingNamed.rows[0].visual_traits.descriptor, capturedDescriptor)
    : capturedDescriptor;

  const updated = await upsertLearnedProfileAndVehicle({
    name: input.name,
    category: input.category,
    role_detail: input.role_detail || dossier?.person?.clothing_description || '',
    company_or_relation: input.company_or_relation || '',
    visual_traits: {
      ...(dossier?.person || {}),
      descriptor: finalDescriptor
    },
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
