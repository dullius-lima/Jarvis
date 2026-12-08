import { vectorizeKnowledgeNode } from '../knowledgeGraphService.js';
import { pool } from '../../config/database.js';
import { ensureVisionAccessTables } from './accessTriageService.js';

const DAY_NAMES_PT = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado'
];

function getLocalDateParts(dateInput: Date | string) {
  const d = new Date(dateInput);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Campo_Grande',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(d);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const dowMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6
  };

  const dow = dowMap[map.weekday] ?? d.getDay();
  const hour = Number(map.hour || 0) % 24;
  const minute = Number(map.minute || 0);
  return { dow, totalMinutes: hour * 60 + minute };
}

function minutesToTimeStr(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}:00`;
}

export async function purgeExpiredVisionRecords(): Promise<{ vehiclesDeleted: number; profilesDeleted: number }> {
  await ensureVisionAccessTables();
  const vRes = await pool
    .query(
      `DELETE FROM vehicle_registry
       WHERE is_permanent = false AND expires_at IS NOT NULL AND expires_at <= NOW();`
    )
    .catch(() => ({ rowCount: 0 }));

  const pRes = await pool
    .query(
      `DELETE FROM entity_profiles
       WHERE is_permanent = false AND expires_at IS NOT NULL AND expires_at <= NOW();`
    )
    .catch(() => ({ rowCount: 0 }));

  return {
    vehiclesDeleted: vRes.rowCount || 0,
    profilesDeleted: pRes.rowCount || 0
  };
}

export async function mineRoutinesFromAccessEvents(options?: {
  lookbackDays?: number;
  minSamples?: number;
}) {
  await ensureVisionAccessTables();
  const lookbackDays = Number(options?.lookbackDays || 35);
  const minSamples = Number(options?.minSamples || 2);

  const purged = await purgeExpiredVisionRecords();

  const eventsRes = await pool.query(
    `SELECT e.id, e.profile_id, e.vehicle_id, e.detected_category, e.created_at,
            p.name AS profile_name, p.entity_key AS profile_key,
            v.plate AS vehicle_plate, v.brand_model AS vehicle_model
     FROM access_events e
     LEFT JOIN entity_profiles p ON p.id = e.profile_id
     LEFT JOIN vehicle_registry v ON v.id = e.vehicle_id
     WHERE e.is_known = true
       AND (e.profile_id IS NOT NULL OR e.vehicle_id IS NOT NULL)
       AND e.created_at >= NOW() - ($1 || ' days')::interval
     ORDER BY e.created_at ASC;`,
    [lookbackDays]
  );

  interface Bucket {
    profileId: number | null;
    vehicleId: number | null;
    entityLabel: string;
    entityKey: string;
    category: string;
    dow: number;
    minutesList: number[];
  }

  const buckets = new Map<string, Bucket>();

  for (const row of eventsRes.rows) {
    const { dow, totalMinutes } = getLocalDateParts(row.created_at);
    const pId = row.profile_id ? Number(row.profile_id) : null;
    const vId = row.vehicle_id ? Number(row.vehicle_id) : null;
    const key = `p${pId || 0}_v${vId || 0}_d${dow}`;

    const label =
      row.profile_name ||
      (row.vehicle_plate ? `${row.vehicle_model || 'Veículo'} (${row.vehicle_plate})` : 'Entidade Conhecida');

    const eKey =
      row.profile_key ||
      (row.vehicle_plate ? `veiculo_${String(row.vehicle_plate).toLowerCase()}` : `entidade_${pId || vId}`);

    if (!buckets.has(key)) {
      buckets.set(key, {
        profileId: pId,
        vehicleId: vId,
        entityLabel: label,
        entityKey: eKey,
        category: row.detected_category || 'visitante',
        dow,
        minutesList: []
      });
    }
    buckets.get(key)!.minutesList.push(totalMinutes);
  }

  const learned: any[] = [];

  for (const [routineKey, b] of buckets.entries()) {
    if (b.minutesList.length < minSamples) continue;

    const sorted = [...b.minutesList].sort((a, c) => a - c);
    const median = sorted[Math.floor(sorted.length / 2)];
    const cluster = sorted.filter((m) => Math.abs(m - median) <= 60);
    if (cluster.length < minSamples) continue;

    const minVal = Math.min(...cluster);
    const maxVal = Math.max(...cluster);
    const windowStart = minutesToTimeStr(minVal - 25);
    const windowEnd = minutesToTimeStr(maxVal + 25);
    const confidence = Math.min(0.98, Number((0.62 + cluster.length * 0.08).toFixed(2)));

    const upsertRes = await pool.query(
      `INSERT INTO learned_routines
        (routine_key, profile_id, vehicle_id, entity_label, category, day_of_week, window_start, window_end, sample_count, confidence, is_active, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, $9, $10, true, NOW())
       ON CONFLICT (routine_key) DO UPDATE SET
         entity_label = EXCLUDED.entity_label,
         category = EXCLUDED.category,
         window_start = EXCLUDED.window_start,
         window_end = EXCLUDED.window_end,
         sample_count = EXCLUDED.sample_count,
         confidence = EXCLUDED.confidence,
         is_active = true,
         updated_at = NOW()
       RETURNING *;`,
      [
        routineKey,
        b.profileId,
        b.vehicleId,
        b.entityLabel,
        b.category,
        b.dow,
        windowStart,
        windowEnd,
        cluster.length,
        confidence
      ]
    );

    const row = upsertRes.rows[0];
    learned.push({
      ...row,
      day_name: DAY_NAMES_PT[b.dow] || String(b.dow)
    });

    // Espelha a rotina aprendida no Grafo de Conhecimento para consultas naturais do JARVIS
    const scheduleNodeKey = `rotina_${routineKey}`;
    const scheduleLabel = `${DAY_NAMES_PT[b.dow]} (${windowStart.slice(0, 5)} às ${windowEnd.slice(0, 5)})`;

    await pool
      .query(
        `INSERT INTO knowledge_nodes (entity_key, label, entity_type, properties)
         VALUES ($1, $2, 'rotina', $3)
         ON CONFLICT (entity_key) DO UPDATE SET
           label = EXCLUDED.label,
           properties = knowledge_nodes.properties || EXCLUDED.properties,
           updated_at = NOW();`,
        [
          scheduleNodeKey,
          scheduleLabel,
          JSON.stringify({
            dia_semana: DAY_NAMES_PT[b.dow],
            janela_inicio: windowStart.slice(0, 5),
            janela_fim: windowEnd.slice(0, 5),
            amostras: cluster.length,
            confianca: confidence
          })
        ]
      )
      .catch(() => {});

    await pool
      .query(
        `INSERT INTO knowledge_nodes (entity_key, label, entity_type, properties)
         VALUES ($1, $2, $3, '{}'::jsonb)
         ON CONFLICT (entity_key) DO NOTHING;`,
        [b.entityKey, b.entityLabel, b.category || 'entidade']
      )
      .catch(() => {});

    await pool
      .query(
        `INSERT INTO knowledge_edges (source_key, relation, target_key, weight)
         VALUES ($1, 'rotina_habitual', $2, $3)
         ON CONFLICT (source_key, relation, target_key) DO UPDATE SET
           weight = EXCLUDED.weight,
           updated_at = NOW();`,
        [b.entityKey, scheduleNodeKey, confidence]
      )
      .catch(() => {});
    vectorizeKnowledgeNode(scheduleNodeKey, `${b.entityLabel} rotina ${scheduleLabel}`, 'rotina', { dia: DAY_NAMES_PT[b.dow], inicio: windowStart.slice(0, 5), fim: windowEnd.slice(0, 5) }).catch(() => {});
  }

  return {
    success: true,
    tokens_used: 0,
    purged_expired: purged,
    routines_learned_or_updated: learned.length,
    routines: learned
  };
}

let schedulerStarted = false;
let lastRunDateKey = '';

export function startRoutineLearnerScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;

  setInterval(() => {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Campo_Grande',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false
    }).formatToParts(now);

    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    const dateKey = `${map.year}-${map.month}-${map.day}`;
    const hour = Number(map.hour || 0) % 24;

    // Executa automaticamente às 03:00 da madrugada (0 tokens)
    if (hour === 3 && lastRunDateKey !== dateKey) {
      lastRunDateKey = dateKey;
      mineRoutinesFromAccessEvents().catch(() => {});
    }
  }, 20 * 60 * 1000);
}
