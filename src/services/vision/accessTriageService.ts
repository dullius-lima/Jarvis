import { pool } from '../../config/database.js';

export type ProfileCategory =
  | 'residente'
  | 'familiar'
  | 'funcionario'
  | 'entregador'
  | 'visitante'
  | 'desconhecido';

export interface VisionDetectionInput {
  camera_id: string;
  event_type?: 'arrival' | 'departure' | 'passage';
  face_embedding?: number[];
  profile_id?: number;
  plate?: string;
  vehicle_type?: string;
  vehicle_color?: string;
  vehicle_model?: string;
  snapshot_path?: string;
  person_crop_path?: string;
  vehicle_crop_path?: string;
  confidence?: number;
  metadata?: Record<string, any>;
}

let tablesReady = false;

export function normalizePlate(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return cleaned.length >= 6 && cleaned.length <= 8 ? cleaned : null;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function ensureVisionAccessTables(): Promise<void> {
  if (tablesReady) return;
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS entity_profiles (
        id SERIAL PRIMARY KEY,
        entity_key VARCHAR(120) UNIQUE NOT NULL,
        name VARCHAR(150) NOT NULL,
        category VARCHAR(40) NOT NULL DEFAULT 'desconhecido',
        role_detail VARCHAR(150) DEFAULT '',
        company_or_relation VARCHAR(150) DEFAULT '',
        visual_traits JSONB DEFAULT '{}'::jsonb,
        face_embedding JSONB DEFAULT NULL,
        snapshot_path TEXT DEFAULT '',
        is_permanent BOOLEAN DEFAULT false,
        visit_count INTEGER DEFAULT 1,
        last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '189 days'),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS vehicle_registry (
        id SERIAL PRIMARY KEY,
        plate VARCHAR(16) UNIQUE NOT NULL,
        vehicle_type VARCHAR(40) DEFAULT 'carro',
        brand_model VARCHAR(120) DEFAULT 'Desconhecido',
        color VARCHAR(50) DEFAULT 'Desconhecida',
        distinctive_marks TEXT DEFAULT '',
        owner_profile_id INTEGER REFERENCES entity_profiles(id) ON DELETE SET NULL,
        inferred_category VARCHAR(40) DEFAULT 'desconhecido',
        snapshot_path TEXT DEFAULT '',
        is_permanent BOOLEAN DEFAULT false,
        visit_count INTEGER DEFAULT 1,
        last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '189 days'),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS access_events (
        id BIGSERIAL PRIMARY KEY,
        camera_id VARCHAR(80) NOT NULL,
        event_type VARCHAR(30) DEFAULT 'arrival',
        is_known BOOLEAN NOT NULL DEFAULT false,
        decision VARCHAR(40) NOT NULL,
        profile_id INTEGER REFERENCES entity_profiles(id) ON DELETE SET NULL,
        vehicle_id INTEGER REFERENCES vehicle_registry(id) ON DELETE SET NULL,
        detected_category VARCHAR(40) DEFAULT 'desconhecido',
        plate_read VARCHAR(16) DEFAULT NULL,
        biometric_confidence NUMERIC(5, 4) DEFAULT 0,
        schedule_status VARCHAR(30) DEFAULT 'unscheduled',
        snapshot_path TEXT DEFAULT '',
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS learned_routines (
        id SERIAL PRIMARY KEY,
        routine_key VARCHAR(160) UNIQUE NOT NULL,
        profile_id INTEGER REFERENCES entity_profiles(id) ON DELETE CASCADE,
        vehicle_id INTEGER REFERENCES vehicle_registry(id) ON DELETE CASCADE,
        entity_label VARCHAR(150) NOT NULL,
        category VARCHAR(40) NOT NULL,
        day_of_week INTEGER NOT NULL,
        window_start TIME NOT NULL,
        window_end TIME NOT NULL,
        sample_count INTEGER DEFAULT 1,
        confidence NUMERIC(4, 2) DEFAULT 0.75,
        suggested_ha_actions JSONB DEFAULT '[]'::jsonb,
        is_active BOOLEAN DEFAULT true,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_vehicle_plate ON vehicle_registry(plate);
      CREATE INDEX IF NOT EXISTS idx_access_events_created ON access_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_access_events_profile ON access_events(profile_id);
      CREATE INDEX IF NOT EXISTS idx_learned_routines_dow ON learned_routines(day_of_week, is_active);
    `);
    tablesReady = true;
  } finally {
    client.release();
  }
}

async function emitVisualPulse(neurotransmitter: string, metadata: Record<string, any>) {
  try {
    const mod: any = await import('../brainSocketService.js');
    if (typeof mod.emitBrainLinkEvent === 'function') {
      mod.emitBrainLinkEvent({
        axon_id: 'axon_perimeter_vision',
        source_dendrite: 'camera_perimeter',
        target_dendrite: 'memory_cortex',
        direction: 'FORWARD',
        intensity: 0.75,
        neurotransmitter_type: neurotransmitter,
        metadata
      });
    }
  } catch {
    // WebSocket opcional em modo headless
  }
}

async function checkScheduleConformity(
  profileId: number | null,
  vehicleId: number | null,
  category: string
): Promise<{ status: 'expected' | 'out_of_schedule' | 'no_routine'; routine?: any }> {
  if (!profileId && !vehicleId) return { status: 'no_routine' };

  const now = new Date();
  const dow = now.getDay();
  const res = await pool.query(
    `SELECT * FROM learned_routines
     WHERE is_active = true
       AND (profile_id = $1 OR vehicle_id = $2)
     ORDER BY sample_count DESC;`,
    [profileId, vehicleId]
  );

  if (res.rows.length === 0) return { status: 'no_routine' };

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const matching = res.rows.find((r: any) => {
    if (Number(r.day_of_week) !== dow) return false;
    const [sh, sm] = String(r.window_start).split(':').map(Number);
    const [eh, em] = String(r.window_end).split(':').map(Number);
    const startMin = sh * 60 + sm - 45;
    const endMin = eh * 60 + em + 45;
    return currentMinutes >= startMin && currentMinutes <= endMin;
  });

  if (matching) {
    return { status: 'expected', routine: matching };
  }

  // Prestadores/funcionários fora da janela aprendida geram alerta de desvio
  if (category === 'funcionario' || category === 'entregador') {
    return { status: 'out_of_schedule', routine: res.rows[0] };
  }

  return { status: 'no_routine' };
}

export async function ingestVisionDetection(input: VisionDetectionInput) {
  await ensureVisionAccessTables();

  const normalizedPlate = normalizePlate(input.plate);
  let matchedVehicle: any = null;
  let matchedProfile: any = null;
  let bestBiometricScore = Number(input.confidence || 0);

  // 1. Busca determinística por placa (0 tokens)
  if (normalizedPlate) {
    const vRes = await pool.query(
      `SELECT v.*, p.id AS linked_profile_id, p.name AS linked_profile_name, p.category AS linked_category
       FROM vehicle_registry v
       LEFT JOIN entity_profiles p ON p.id = v.owner_profile_id
       WHERE v.plate = $1
         AND (v.expires_at IS NULL OR v.expires_at > NOW())
       LIMIT 1;`,
      [normalizedPlate]
    );
    if (vRes.rows.length > 0) {
      matchedVehicle = vRes.rows[0];
      if (matchedVehicle.linked_profile_id) {
        const pRes = await pool.query(`SELECT * FROM entity_profiles WHERE id = $1 LIMIT 1;`, [
          matchedVehicle.linked_profile_id
        ]);
        matchedProfile = pRes.rows[0] || null;
      }
    }
  }

  // 2. Busca determinística por ID ou vetor facial 512D (0 tokens)
  if (!matchedProfile && input.profile_id) {
    const pRes = await pool.query(`SELECT * FROM entity_profiles WHERE id = $1 LIMIT 1;`, [
      input.profile_id
    ]);
    matchedProfile = pRes.rows[0] || null;
  }

  if (!matchedProfile && Array.isArray(input.face_embedding) && input.face_embedding.length >= 64) {
    const candidates = await pool.query(
      `SELECT * FROM entity_profiles
       WHERE face_embedding IS NOT NULL
         AND (expires_at IS NULL OR expires_at > NOW());`
    );
    let topScore = 0;
    let topCandidate: any = null;
    for (const row of candidates.rows) {
      const storedVec = Array.isArray(row.face_embedding) ? row.face_embedding : [];
      const score = cosineSimilarity(input.face_embedding, storedVec);
      if (score > topScore) {
        topScore = score;
        topCandidate = row;
      }
    }
    if (topCandidate && topScore >= 0.65) {
      matchedProfile = topCandidate;
      bestBiometricScore = Number(topScore.toFixed(4));
    }
  }

  // CAMINHO A: ENTIDADE CONHECIDA -> APENAS REGISTRO SILENCIOSO (0 TOKENS, SEM ACORDAR JARVIS)
  if (matchedProfile || matchedVehicle) {
    const resolvedCategory: string =
      matchedProfile?.category || matchedVehicle?.inferred_category || 'visitante';

    if (matchedProfile) {
      await pool.query(
        `UPDATE entity_profiles
         SET visit_count = visit_count + 1,
             last_seen_at = NOW(),
             updated_at = NOW()
         WHERE id = $1;`,
        [matchedProfile.id]
      );
    }

    if (matchedVehicle) {
      await pool.query(
        `UPDATE vehicle_registry
         SET visit_count = visit_count + 1,
             last_seen_at = NOW(),
             updated_at = NOW()
         WHERE id = $1;`,
        [matchedVehicle.id]
      );
    }

    const scheduleCheck = await checkScheduleConformity(
      matchedProfile?.id || null,
      matchedVehicle?.id || null,
      resolvedCategory
    );

    const eventRes = await pool.query(
      `INSERT INTO access_events
        (camera_id, event_type, is_known, decision, profile_id, vehicle_id, detected_category, plate_read, biometric_confidence, schedule_status, snapshot_path, metadata)
       VALUES ($1, $2, true, 'SILENT_LOG_ONLY', $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *;`,
      [
        input.camera_id,
        input.event_type || 'arrival',
        matchedProfile?.id || null,
        matchedVehicle?.id || null,
        resolvedCategory,
        normalizedPlate,
        bestBiometricScore,
        scheduleCheck.status,
        input.snapshot_path || '',
        JSON.stringify(input.metadata || {})
      ]
    );

    const wakeJarvisForAnomaly = scheduleCheck.status === 'out_of_schedule';
    await emitVisualPulse(wakeJarvisForAnomaly ? 'CORTISOL' : 'SEROTONINA', {
      decision: 'SILENT_LOG_ONLY',
      camera_id: input.camera_id,
      profile: matchedProfile?.name || null,
      plate: normalizedPlate,
      schedule_status: scheduleCheck.status
    });

    return {
      success: true,
      decision: 'SILENT_LOG_ONLY',
      llm_triggered: wakeJarvisForAnomaly,
      tokens_used: 0,
      schedule_status: scheduleCheck.status,
      profile: matchedProfile
        ? {
            id: matchedProfile.id,
            name: matchedProfile.name,
            category: matchedProfile.category,
            role_detail: matchedProfile.role_detail,
            visit_count: matchedProfile.visit_count + 1
          }
        : null,
      vehicle: matchedVehicle
        ? {
            id: matchedVehicle.id,
            plate: matchedVehicle.plate,
            vehicle_type: matchedVehicle.vehicle_type,
            brand_model: matchedVehicle.brand_model,
            color: matchedVehicle.color
          }
        : null,
      event: eventRes.rows[0]
    };
  }

  // CAMINHO B: PESSOA OU VEÍCULO NOVO -> ACIONA APRENDIZAGEM ATIVA (VISÃO + CLASSIFICAÇÃO)
  const eventRes = await pool.query(
    `INSERT INTO access_events
      (camera_id, event_type, is_known, decision, detected_category, plate_read, biometric_confidence, schedule_status, snapshot_path, metadata)
     VALUES ($1, $2, false, 'TRIGGER_ACTIVE_LEARNING', 'desconhecido', $3, $4, 'unknown_entity', $5, $6)
     RETURNING *;`,
    [
      input.camera_id,
      input.event_type || 'arrival',
      normalizedPlate,
      bestBiometricScore,
      input.snapshot_path || '',
      JSON.stringify({
        ...(input.metadata || {}),
        person_crop_path: input.person_crop_path || null,
        vehicle_crop_path: input.vehicle_crop_path || null,
        has_face_embedding: Array.isArray(input.face_embedding) && input.face_embedding.length > 0
      })
    ]
  );

  await emitVisualPulse('ADRENALINA', {
    decision: 'TRIGGER_ACTIVE_LEARNING',
    camera_id: input.camera_id,
    plate: normalizedPlate
  });

  return {
    success: true,
    decision: 'TRIGGER_ACTIVE_LEARNING',
    llm_triggered: true,
    reason: 'NEW_PERSON_OR_VEHICLE_NOT_IN_DB',
    retention_policy_days: 189,
    staging_payload: {
      event_id: eventRes.rows[0].id,
      camera_id: input.camera_id,
      plate: normalizedPlate,
      vehicle_type: input.vehicle_type || null,
      vehicle_color: input.vehicle_color || null,
      vehicle_model: input.vehicle_model || null,
      snapshot_path: input.snapshot_path || null,
      person_crop_path: input.person_crop_path || null,
      vehicle_crop_path: input.vehicle_crop_path || null,
      face_embedding: input.face_embedding || null
    }
  };
}

export async function upsertLearnedProfileAndVehicle(input: {
  name?: string;
  category: ProfileCategory;
  role_detail?: string;
  company_or_relation?: string;
  visual_traits?: Record<string, any>;
  face_embedding?: number[];
  snapshot_path?: string;
  is_permanent?: boolean;
  plate?: string;
  vehicle_type?: string;
  brand_model?: string;
  color?: string;
  distinctive_marks?: string;
}) {
  await ensureVisionAccessTables();

  const permanent =
    input.is_permanent !== undefined
      ? Boolean(input.is_permanent)
      : ['residente', 'familiar', 'funcionario'].includes(input.category);

  const normalizedPlate = normalizePlate(input.plate);
  const baseName =
    (input.name && input.name.trim()) ||
    (normalizedPlate ? `Perfil_${normalizedPlate}` : `Visitante_${Date.now()}`);

  const entityKey = baseName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');

  const profileRes = await pool.query(
    `INSERT INTO entity_profiles
      (entity_key, name, category, role_detail, company_or_relation, visual_traits, face_embedding, snapshot_path, is_permanent, expires_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9 THEN NULL ELSE NOW() + INTERVAL '189 days' END, NOW())
     ON CONFLICT (entity_key) DO UPDATE SET
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       role_detail = COALESCE(NULLIF(EXCLUDED.role_detail, ''), entity_profiles.role_detail),
       company_or_relation = COALESCE(NULLIF(EXCLUDED.company_or_relation, ''), entity_profiles.company_or_relation),
       visual_traits = entity_profiles.visual_traits || EXCLUDED.visual_traits,
       face_embedding = COALESCE(EXCLUDED.face_embedding, entity_profiles.face_embedding),
       snapshot_path = COALESCE(NULLIF(EXCLUDED.snapshot_path, ''), entity_profiles.snapshot_path),
       is_permanent = EXCLUDED.is_permanent,
       expires_at = CASE WHEN EXCLUDED.is_permanent THEN NULL ELSE NOW() + INTERVAL '189 days' END,
       updated_at = NOW()
     RETURNING *;`,
    [
      entityKey,
      baseName,
      input.category,
      input.role_detail || '',
      input.company_or_relation || '',
      JSON.stringify(input.visual_traits || {}),
      input.face_embedding ? JSON.stringify(input.face_embedding) : null,
      input.snapshot_path || '',
      permanent
    ]
  );

  const savedProfile = profileRes.rows[0];
  let savedVehicle: any = null;

  if (normalizedPlate) {
    const vehicleRes = await pool.query(
      `INSERT INTO vehicle_registry
        (plate, vehicle_type, brand_model, color, distinctive_marks, owner_profile_id, inferred_category, snapshot_path, is_permanent, expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9 THEN NULL ELSE NOW() + INTERVAL '189 days' END, NOW())
       ON CONFLICT (plate) DO UPDATE SET
         vehicle_type = COALESCE(NULLIF(EXCLUDED.vehicle_type, ''), vehicle_registry.vehicle_type),
         brand_model = COALESCE(NULLIF(EXCLUDED.brand_model, ''), vehicle_registry.brand_model),
         color = COALESCE(NULLIF(EXCLUDED.color, ''), vehicle_registry.color),
         distinctive_marks = COALESCE(NULLIF(EXCLUDED.distinctive_marks, ''), vehicle_registry.distinctive_marks),
         owner_profile_id = EXCLUDED.owner_profile_id,
         inferred_category = EXCLUDED.inferred_category,
         is_permanent = EXCLUDED.is_permanent,
         expires_at = CASE WHEN EXCLUDED.is_permanent THEN NULL ELSE NOW() + INTERVAL '189 days' END,
         updated_at = NOW()
       RETURNING *;`,
      [
        normalizedPlate,
        input.vehicle_type || 'carro',
        input.brand_model || 'Não identificado',
        input.color || 'Não identificada',
        input.distinctive_marks || '',
        savedProfile.id,
        input.category,
        input.snapshot_path || '',
        permanent
      ]
    );
    savedVehicle = vehicleRes.rows[0];

    // Espelha vínculo no Grafo de Conhecimento Relacional (se a tabela existir)
    await pool
      .query(
        `INSERT INTO knowledge_nodes (entity_key, label, entity_type, properties)
         VALUES ($1, $2, 'pessoa', $3)
         ON CONFLICT (entity_key) DO UPDATE SET properties = knowledge_nodes.properties || EXCLUDED.properties;`,
        [
          entityKey,
          baseName,
          JSON.stringify({ perfil: input.category, funcao: input.role_detail || '' })
        ]
      )
      .catch(() => {});

    const plateKey = `veiculo_${normalizedPlate.toLowerCase()}`;
    await pool
      .query(
        `INSERT INTO knowledge_nodes (entity_key, label, entity_type, properties)
         VALUES ($1, $2, 'veiculo', $3)
         ON CONFLICT (entity_key) DO UPDATE SET properties = knowledge_nodes.properties || EXCLUDED.properties;`,
        [
          plateKey,
          `${input.brand_model || 'Veículo'} (${normalizedPlate})`,
          JSON.stringify({
            placa: normalizedPlate,
            tipo: input.vehicle_type || 'carro',
            cor: input.color || ''
          })
        ]
      )
      .catch(() => {});

    await pool
      .query(
        `INSERT INTO knowledge_edges (source_key, relation, target_key, weight)
         VALUES ($1, 'utiliza_veiculo', $2, 1.0)
         ON CONFLICT DO NOTHING;`,
        [entityKey, plateKey]
      )
      .catch(() => {});
  }

  return {
    success: true,
    profile: savedProfile,
    vehicle: savedVehicle
  };
}
