import { waitForSensoryAck } from './sensoryRouterService.js';
import { sendToDeviceById } from './deviceMeshService.js';
import { pool } from '../config/database.js';
import fs from 'fs';
import path from 'path';

export interface WearablePauseState {
  paused: boolean;
  mode: 'none' | 'alerts_only' | 'pause_all';
  untilIso: string | null;
}

export const UNIVERSAL_WEARABLE_DEFAULTS = {
  wearable_universal_fusion_enabled: true,
  wearable_mod_workout_adaptive: true,
  wearable_mod_clinical_guardian: false,
  wearable_mod_home_context: false,
  wearable_mod_usage_learning: true,
  wearable_pause_until: '',
  wearable_pause_mode: 'alerts_only'
};

export function normalizeSourceCategory(raw: string): string {
  const s = String(raw || 'other').toLowerCase().trim();
  if (s.includes('health_connect') || s.includes('ring')) return 'health_connect';
  if (s.includes('watch') || s.includes('wear')) return 'watch';
  if (s.includes('glass') || s.includes('xr')) return 'glasses';
  if (s.includes('bud') || s.includes('ear') || s.includes('audio')) return 'earbuds';
  if (s.includes('ble') || s.includes('medical')) return 'medical_ble';
  if (s.includes('manual')) return 'manual';
  if (s.includes('phone') || s.includes('mobile')) return 'phone';
  if (s.includes('home_assistant') || s.includes('ha_')) return 'home_assistant';
  return 'other';
}

export function getWearablePauseState(prefs: any): WearablePauseState {
  const untilRaw = String(prefs?.wearable_pause_until || '').trim();
  if (!untilRaw) return { paused: false, mode: 'none', untilIso: null };
  const untilMs = new Date(untilRaw).getTime();
  if (!Number.isFinite(untilMs) || Date.now() >= untilMs) {
    return { paused: false, mode: 'none', untilIso: null };
  }
  const mode = prefs?.wearable_pause_mode === 'pause_all' ? 'pause_all' : 'alerts_only';
  return { paused: true, mode, untilIso: new Date(untilMs).toISOString() };
}

export function computeReadinessScore(vitals: any): number | null {
  let score = 75;
  let signals = 0;

  if (vitals?.sleep_hours != null) {
    signals++;
    const h = Number(vitals.sleep_hours);
    if (h >= 7.2 && h <= 9.2) score += 12;
    else if (h >= 6.0) score += 4;
    else if (h < 5.5) score -= 18;
    else score -= 8;
  }
  if (vitals?.hrv_ms != null) {
    signals++;
    const hrv = Number(vitals.hrv_ms);
    if (hrv >= 55) score += 10;
    else if (hrv >= 35) score += 3;
    else score -= 12;
  }
  if (vitals?.resting_hr_bpm != null || vitals?.heart_rate_bpm != null) {
    signals++;
    const hr = Number(vitals.resting_hr_bpm ?? vitals.heart_rate_bpm);
    if (hr >= 50 && hr <= 72) score += 6;
    else if (hr > 95) score -= 12;
  }
  if (vitals?.spo2_pct != null) {
    signals++;
    const sp = Number(vitals.spo2_pct);
    if (sp >= 96) score += 4;
    else if (sp < 93) score -= 20;
  }
  if (signals === 0) return null;
  return Math.max(10, Math.min(100, Math.round(score)));
}

export function enrichUniversalVitalsFromRecords(person: any, records: any[]): void {
  const v = person.vitals;
  if (v.hrv_ms === undefined) v.hrv_ms = null;
  if (v.sleep_deep_min === undefined) v.sleep_deep_min = null;
  if (v.sleep_rem_min === undefined) v.sleep_rem_min = null;
  if (v.skin_temp_c === undefined) v.skin_temp_c = null;
  if (v.readiness_score === undefined) v.readiness_score = null;
  if (v.active_sources === undefined) v.active_sources = [];

  // Prioridade para métricas de recuperação (anel / Health Connect > relógio > manual)
  const rankRecovery = (src: string) => {
    const cat = normalizeSourceCategory(src);
    if (cat === 'health_connect') return 4;
    if (cat === 'watch') return 3;
    if (cat === 'medical_ble') return 2;
    return 1;
  };

  const sortedRecovery = [...records].sort((a, b) => {
    const diff = rankRecovery(b.sourceType) - rankRecovery(a.sourceType);
    if (diff !== 0) return diff;
    return String(b.recordedAt || '').localeCompare(String(a.recordedAt || ''));
  });

  const srcSet = new Set<string>();
  for (const r of sortedRecovery) {
    const m = r?.metrics || {};
    const cat = normalizeSourceCategory(r?.sourceType);
    if (cat !== 'manual') srcSet.add(cat);
    if (m.hrv_ms != null && v.hrv_ms == null) v.hrv_ms = Math.round(Number(m.hrv_ms) * 10) / 10;
    if (m.sleep_deep_min != null && v.sleep_deep_min == null) v.sleep_deep_min = Math.round(Number(m.sleep_deep_min));
    if (m.sleep_rem_min != null && v.sleep_rem_min == null) v.sleep_rem_min = Math.round(Number(m.sleep_rem_min));
    if (m.skin_temp_c != null && v.skin_temp_c == null) v.skin_temp_c = Math.round(Number(m.skin_temp_c) * 10) / 10;
    if (m.sleep_hours != null && cat === 'health_connect') {
      v.sleep_hours = Number(m.sleep_hours);
      if (m.sleep_quality) v.sleep_quality = String(m.sleep_quality);
    }
  }
  v.active_sources = Array.from(srcSet);
  v.readiness_score = computeReadinessScore(v);
}

export function saveUserPrefsPatch(patch: Record<string, any>): Record<string, any> {
  const prefPath = path.join(process.cwd(), 'assets', 'user_preferences.json');
  fs.mkdirSync(path.dirname(prefPath), { recursive: true });
  const current = fs.existsSync(prefPath) ? JSON.parse(fs.readFileSync(prefPath, 'utf8')) : {};
  const merged = { ...current, ...patch };
  fs.writeFileSync(prefPath, JSON.stringify(merged, null, 2));
  return merged;
}

export function tryHandleWearablePeriodVoiceCommand(norm: string): { handled: boolean; response: string } {
  // Reativar módulos vestíveis
  if (/\b(?:reativ[ae]|retom[ae]|lig[ae]|despaus[ae]|voltar|volta)\b.{0,30}\b(?:vestiv|wearable|sensores|bio\s*monitor|guardiao)\b/.test(norm)) {
    saveUserPrefsPatch({ wearable_pause_until: '', sensors_master_enabled: true });
    return { handled: true, response: 'Módulos universais de vestíveis reativados imediatamente.' };
  }

  // Pausar vestíveis / modo férias por X horas ou dias
  if (/\b(?:paus[ae]|silenci[ae]|deslig[ae]|modo\s+ferias|modo\s+viagem)\b.{0,35}\b(?:vestiv|wearable|sensores|bio\s*monitor|alertas\s+de\s+saude|guardiao)\b/.test(norm)) {
    const durM = norm.match(/(\d+)\s*(hora|horas|h|dia|dias|semana|semanas)/);
    let hours = 24;
    let label = '24 horas';
    if (durM) {
      const n = Math.max(1, Math.min(90, Number(durM[1])));
      const u = durM[2];
      if (u.startsWith('sem')) { hours = n * 24 * 7; label = `${n} semana(s)`; }
      else if (u.startsWith('d')) { hours = n * 24; label = `${n} dia(s)`; }
      else { hours = n; label = `${n} hora(s)`; }
    } else if (/ferias|viagem/.test(norm)) {
      hours = 24 * 7;
      label = '7 dias';
    }
    const pauseAll = /tudo|coleta|total/.test(norm);
    const untilIso = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    saveUserPrefsPatch({
      wearable_pause_until: untilIso,
      wearable_pause_mode: pauseAll ? 'pause_all' : 'alerts_only'
    });
    return {
      handled: true,
      response: pauseAll
        ? `Coleta e alertas dos vestíveis pausados por ${label}.`
        : `Alertas e rotinas dos vestíveis silenciados por ${label} (a gravação de saúde continua silenciosa).`
    };
  }

  return { handled: false, response: '' };
}

// ==================== CONEXÃO DIRETA CÉREBRO ⇄ DISPOSITIVOS & BIO-TELEMETRIA (TODOS OS CANAIS) ====================
function readMergedWearablePrefs(): Record<string, any> {
  const defaults = {
    sensors_master_enabled: true,
    sensors_zero_token_queries: true,
    sensors_inject_llm_context: false,
    sensors_person_name: 'Matheus',
    sensors_water_goal_ml: 2500,
    sensors_steps_goal: 8000,
    ...UNIVERSAL_WEARABLE_DEFAULTS
  };
  try {
    const p1 = path.join(process.cwd(), 'assets', 'user_preferences.json');
    const p2 = path.join(process.cwd(), 'user_preferences.json');
    const fp = fs.existsSync(p1) ? p1 : (fs.existsSync(p2) ? p2 : '');
    if (fp) return { ...defaults, ...JSON.parse(fs.readFileSync(fp, 'utf8')) };
  } catch {}
  return defaults;
}

function fmtHoraBR(iso?: string | null): string {
  if (!iso) return 'sem horário';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Campo_Grande',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(iso));
  } catch {
    return String(iso).slice(0, 16);
  }
}

export async function getLiveDevicesAndVitalsSnapshot(personHint?: string): Promise<{
  personName: string;
  vitals: Record<string, any>;
  recordedAt: string | null;
  devices: Array<{
    deviceId: string;
    customName: string;
    deviceType: string;
    online: boolean;
    batteryPct: number | null;
    charging: boolean;
    lastSyncAt: string | null;
    bpm: number | null;
    steps: number | null;
  }>;
  summaryText: string;
}> {
  const prefs = readMergedWearablePrefs();
  const personName = String(personHint || prefs.sensors_person_name || 'Matheus').trim() || 'Matheus';
  const sockets: Map<string, any> = (globalThis as any).__jarvisDeviceSockets || new Map();

  const [devRes, sensRes, locRes] = await Promise.all([
    pool.query(`SELECT device_id, custom_name, device_type, platform, status FROM jarvis_devices WHERE status = 'approved' ORDER BY is_primary DESC, custom_name ASC;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT event_id, document_data, created_at FROM dynamic_collections WHERE collection_name = 'wearable_sensors' ORDER BY created_at DESC LIMIT 30;`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT DISTINCT ON (device_id) device_id, battery_level, recorded_at FROM device_locations ORDER BY device_id, recorded_at DESC;`).catch(() => ({ rows: [] as any[] }))
  ]);

  const locMap = new Map<string, any>();
  for (const r of locRes.rows || []) locMap.set(String(r.device_id), r);

  const sensorRecords = (sensRes.rows || []).map((r: any) => ({
    ...(r.document_data || {}),
    eventKey: r.event_id,
    recordedAt: r.document_data?.recordedAt || r.created_at
  }));

  const vitals: Record<string, any> = {
    heart_rate_bpm: null,
    resting_hr_bpm: null,
    spo2_pct: null,
    hrv_ms: null,
    blood_pressure_sys: null,
    blood_pressure_dia: null,
    temperature_c: null,
    respiratory_rate: null,
    glucose_mg_dl: null,
    weight_kg: null,
    steps_today: 0,
    calories_kcal: 0,
    sleep_hours: null,
    water_ml: 0,
    activity_type: 'Repouso',
    battery_pct: null,
    readiness_score: null
  };

  let latestRecordedAt: string | null = null;
  const sensorByDevId = new Map<string, any>();
  for (const rec of sensorRecords) {
    const m = rec.metrics || {};
    if (rec.deviceId && !sensorByDevId.has(String(rec.deviceId))) {
      sensorByDevId.set(String(rec.deviceId), rec);
    }
    if (!latestRecordedAt && rec.recordedAt) latestRecordedAt = String(rec.recordedAt);
    if (m.heart_rate_bpm != null && vitals.heart_rate_bpm == null) vitals.heart_rate_bpm = Number(m.heart_rate_bpm);
    if (m.resting_hr_bpm != null && vitals.resting_hr_bpm == null) vitals.resting_hr_bpm = Number(m.resting_hr_bpm);
    if (m.spo2_pct != null && vitals.spo2_pct == null) vitals.spo2_pct = Number(m.spo2_pct);
    if (m.hrv_ms != null && vitals.hrv_ms == null) vitals.hrv_ms = Number(m.hrv_ms);
    if (m.blood_pressure_sys != null && vitals.blood_pressure_sys == null) vitals.blood_pressure_sys = Number(m.blood_pressure_sys);
    if (m.blood_pressure_dia != null && vitals.blood_pressure_dia == null) vitals.blood_pressure_dia = Number(m.blood_pressure_dia);
    if (m.temperature_c != null && vitals.temperature_c == null) vitals.temperature_c = Number(m.temperature_c);
    if (m.respiratory_rate != null && vitals.respiratory_rate == null) vitals.respiratory_rate = Number(m.respiratory_rate);
    if (m.glucose_mg_dl != null && vitals.glucose_mg_dl == null) vitals.glucose_mg_dl = Number(m.glucose_mg_dl);
    if (m.weight_kg != null && vitals.weight_kg == null) vitals.weight_kg = Number(m.weight_kg);
    const st = Number(m.steps_today ?? 0);
    if (st > vitals.steps_today) vitals.steps_today = st;
    const kc = Number(m.calories_kcal ?? 0);
    if (kc > vitals.calories_kcal) vitals.calories_kcal = kc;
    if (m.sleep_hours != null && vitals.sleep_hours == null) vitals.sleep_hours = Number(m.sleep_hours);
    if (m.water_ml != null) vitals.water_ml = Math.max(vitals.water_ml, Number(m.water_ml));
    if (m.activity_type && vitals.activity_type === 'Repouso') vitals.activity_type = String(m.activity_type);
    if (m.battery_pct != null && vitals.battery_pct == null && normalizeSourceCategory(rec.sourceType) === 'watch') {
      vitals.battery_pct = Number(m.battery_pct);
    }
  }
  if (vitals.calories_kcal <= 0 && vitals.steps_today > 0) vitals.calories_kcal = Math.round(vitals.steps_today * 0.042);
  vitals.readiness_score = computeReadinessScore(vitals);

  const devices: Array<any> = [];
  const seenIds = new Set<string>();

  for (const row of devRes.rows || []) {
    const id = String(row.device_id);
    seenIds.add(id);
    const wsSess = sockets.get(id);
    const online = Boolean(wsSess && wsSess.ws && wsSess.ws.readyState === 1);
    const sRec = sensorByDevId.get(id);
    const lRec = locMap.get(id);
    const bat = sRec?.metrics?.battery_pct != null
      ? Number(sRec.metrics.battery_pct)
      : (lRec?.battery_level != null ? Number(lRec.battery_level) : null);
    devices.push({
      deviceId: id,
      customName: String(row.custom_name || id),
      deviceType: String(row.device_type || 'other'),
      online,
      batteryPct: bat,
      charging: Boolean(sRec?.metrics?.charging),
      lastSyncAt: sRec?.recordedAt || lRec?.recorded_at || null,
      bpm: sRec?.metrics?.heart_rate_bpm != null ? Number(sRec.metrics.heart_rate_bpm) : null,
      steps: sRec?.metrics?.steps_today != null ? Number(sRec.metrics.steps_today) : null
    });
  }

  for (const [id, sRec] of sensorByDevId.entries()) {
    if (seenIds.has(id) || String(sRec.sourceType || '').startsWith('manual')) continue;
    const wsSess = sockets.get(id);
    devices.push({
      deviceId: id,
      customName: String(sRec.deviceName || id),
      deviceType: normalizeSourceCategory(sRec.sourceType),
      online: Boolean(wsSess && wsSess.ws && wsSess.ws.readyState === 1),
      batteryPct: sRec?.metrics?.battery_pct != null ? Number(sRec.metrics.battery_pct) : null,
      charging: Boolean(sRec?.metrics?.charging),
      lastSyncAt: sRec?.recordedAt || null,
      bpm: sRec?.metrics?.heart_rate_bpm != null ? Number(sRec.metrics.heart_rate_bpm) : null,
      steps: sRec?.metrics?.steps_today != null ? Number(sRec.metrics.steps_today) : null
    });
  }

  const vParts: string[] = [];
  if (vitals.heart_rate_bpm != null) vParts.push(`BPM=${vitals.heart_rate_bpm}`);
  if (vitals.blood_pressure_sys != null && vitals.blood_pressure_dia != null) vParts.push(`PA=${vitals.blood_pressure_sys}/${vitals.blood_pressure_dia}mmHg`);
  if (vitals.spo2_pct != null) vParts.push(`SpO2=${vitals.spo2_pct}%`);
  if (vitals.hrv_ms != null) vParts.push(`HRV=${vitals.hrv_ms}ms`);
  if (vitals.temperature_c != null) vParts.push(`Temp=${vitals.temperature_c}C`);
  if (vitals.glucose_mg_dl != null) vParts.push(`Glicemia=${vitals.glucose_mg_dl}mg/dL`);
  vParts.push(`Passos=${vitals.steps_today}`);
  vParts.push(`Kcal=${vitals.calories_kcal}`);
  if (vitals.sleep_hours != null) vParts.push(`Sono=${vitals.sleep_hours}h`);
  vParts.push(`Agua=${vitals.water_ml}ml`);
  if (vitals.readiness_score != null) vParts.push(`Prontidao=${vitals.readiness_score}/100`);

  const dParts = devices.map((d) =>
    `${d.customName}(${d.deviceType}|${d.online ? 'ONLINE' : 'offline'}${d.batteryPct != null ? '|bat=' + d.batteryPct + '%' : ''}${d.bpm != null ? '|bpm=' + d.bpm : ''}${d.lastSyncAt ? '|sync=' + fmtHoraBR(d.lastSyncAt) : ''})`
  );

  const summaryText = `[BIO_TELEMETRIA_REAL (${personName}, ultima_leitura=${fmtHoraBR(latestRecordedAt)})]: ${vParts.join(', ')} || [DISPOSITIVOS_MALHA_WS]: ${dParts.length ? dParts.join('; ') : 'nenhum dispositivo registrado'}`;
  return { personName, vitals, recordedAt: latestRecordedAt, devices, summaryText };
}

export async function triggerWatchCheckDirect(timeoutMs = 17000): Promise<{ ok: boolean; live: boolean; ackMessage: string; snapshot: Awaited<ReturnType<typeof getLiveDevicesAndVitalsSnapshot>> }> {
  const reqId = `bio_brain_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const sent = sendToDeviceById('watch', { type: 'UI_CONTROL', requestId: reqId, action: 'check_vitals' });
  if (!sent) {
    const snap = await getLiveDevicesAndVitalsSnapshot();
    return { ok: false, live: false, ackMessage: 'Relógio em standby/offline na malha /ws no momento.', snapshot: snap };
  }
  const ack = await waitForSensoryAck(reqId, timeoutMs);
  const snap = await getLiveDevicesAndVitalsSnapshot();
  if (!ack) {
    return { ok: false, live: false, ackMessage: 'Comando enviado ao relógio, mas o sensor óptico não respondeu dentro do tempo limite.', snapshot: snap };
  }
  const clean = ack.replace(/^(?:ACK|ERR):/i, '').trim();
  return { ok: !/^ERR:/i.test(ack), live: !/^ERR:/i.test(ack), ackMessage: clean, snapshot: snap };
}

export async function executeBioAndDeviceBrainTool(args: Record<string, any> = {}): Promise<Record<string, any>> {
  const acao = String(args.acao || 'resumo_saude').toLowerCase().trim();
  if (acao === 'checar_relogio_ao_vivo' || acao === 'check_vitals') {
    const chk = await triggerWatchCheckDirect(17000);
    return {
      success: true,
      live: chk.live,
      mensagem: chk.ackMessage,
      vitals: chk.snapshot.vitals,
      recordedAt: fmtHoraBR(chk.snapshot.recordedAt),
      devices: chk.snapshot.devices
    };
  }
  if (acao === 'sincronizar_health_connect') {
    const reqId = `hc_brain_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const sent = sendToDeviceById('phone', { type: 'UI_CONTROL', requestId: reqId, action: 'sync_health_connect' });
    const ack = sent ? await waitForSensoryAck(reqId, 15000) : null;
    const snap = await getLiveDevicesAndVitalsSnapshot();
    return {
      success: Boolean(sent && ack && !/^ERR:/i.test(ack)),
      mensagem: !sent ? 'Celular offline na malha /ws.' : (ack || 'Sincronização solicitada ao Health Connect.'),
      vitals: snap.vitals,
      devices: snap.devices
    };
  }
  const snap = await getLiveDevicesAndVitalsSnapshot(args.pessoa);
  return {
    success: true,
    personName: snap.personName,
    recordedAt: fmtHoraBR(snap.recordedAt),
    vitals: snap.vitals,
    devices: snap.devices,
    summaryText: snap.summaryText
  };
}

export async function handleUniversalBioAndDeviceFastPath(
  userPrompt: string,
  _originDev = '',
  activeSpeakerName = 'Matheus'
): Promise<{ handled: boolean; response?: string; agent?: string; tool?: string; bioContextTag?: string }> {
  const raw = String(userPrompt || '').trim();
  if (!raw) return { handled: false };
  const norm = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const prefs = readMergedWearablePrefs();

  // 0. Comandos de pausa/reativação de vestíveis (0 tokens em qualquer canal)
  const periodCmd = tryHandleWearablePeriodVoiceCommand(norm);
  if (periodCmd.handled) {
    return { handled: true, agent: 'JARVIS (Vestíveis Universais)', tool: 'consultar_biometria_e_dispositivos', response: periodCmd.response }

  // 0.5 Ativar / abrir / sincronizar Health Connect direto (0 tokens, sem Acessibilidade)
  if (/\b(?:ativ[ae]|habilit[ae]|configur[ae]|conect[ae]|abr[ae]|sincroniz[ae]|pux[ae]|atualiz[ae])\b.{0,30}\b(?:health\s*connect|saude\s*connect)\b/.test(norm)) {
    const wantOpen = /\b(?:ativ[ae]|habilit[ae]|configur[ae]|conect[ae]|abr[ae]|permiss)\b/.test(norm);
    const reqId = `hc_fast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const sent = sendToDeviceById('phone', { type: 'UI_CONTROL', requestId: reqId, action: wantOpen ? 'open_health_connect' : 'sync_health_connect' });
    const ack = sent ? await waitForSensoryAck(reqId, 15000) : null;
    const msg = !sent
      ? 'O Galaxy S25 está offline na malha /ws. Abra Configurações > Health Connect > Permissões de apps > JARVIS Core.'
      : (ack ? ack.replace(/^(?:ACK|ERR):/i, '').trim() : 'Pedido enviado ao Health Connect do Galaxy S25.');
    return { handled: true, agent: 'JARVIS (Health Connect • 0 Tokens)', tool: 'consultar_biometria_e_dispositivos', response: msg };
  };
  }

  const isBatteryOrDeviceStatus = /\b(bateria|carga|porcentagem|nivel\s+de\s+bateria)\b.{0,25}\b(relogio|watch|celular|telefone|s25|galaxy|tablet|dispositivo)\b|\b(relogio|watch|celular|s25)\b.{0,25}\b(bateria|carga|online|conectado|offline|status)\b|\b(quais|status\s+dos)\s+dispositivos\b/.test(norm);
  const isHealthTopic = /\b(batimento|batimentos|bpm|frequencia\s+cardiaca|fc\b|pulso|passos|caloria|calorias|gasto\s+calorico|sono|agua|hidratacao|spo2|saturacao|oxigenacao|pressao\s+arterial|glicemia|hrv|prontidao|sinais\s+vitais|biometria|bio\s*monitor)\b/.test(norm);
  const wantsAiAnalysis = /\b(analis|avali|relatorio|dica|recomend|melhorar|diagnost|sugest|tendencia|historico|evolucao|compar)\b/.test(norm);
  const wantsLiveMeasure = /\b(chequ[ea]|checar|verifiqu[ea]|verificar|med[ei]|medir|atualiz[ae]|ler|leia|le\b|pux[ae]|faz(?:er)?\s+(?:uma\s+)?checagem)\b.{0,35}\b(sinais\s+vitais|batimento|batimentos|frequencia\s+cardiaca|bpm|pulso|biometria)\b/.test(norm)
    && !/\b(registra|anota|salva|lanca|coloca|inserir)\b/.test(norm);

  if (!isBatteryOrDeviceStatus && !isHealthTopic && !wantsLiveMeasure) {
    return { handled: false };
  }

  // 1. Pergunta direta sobre bateria ou status online de dispositivos (0 tokens — NUNCA chama Acessibilidade ou WebMCP)
  if (isBatteryOrDeviceStatus && !isHealthTopic && !wantsAiAnalysis) {
    const snap = await getLiveDevicesAndVitalsSnapshot(activeSpeakerName);
    const asksWatch = /\b(relogio|watch)\b/.test(norm);
    const asksPhone = /\b(celular|telefone|s25)\b/.test(norm);

    let list = snap.devices;
    if (asksWatch) list = snap.devices.filter((d) => d.deviceType === 'watch' || /relogio|relógio|watch|sm-l/i.test(d.customName + ' ' + d.deviceId));
    else if (asksPhone) list = snap.devices.filter((d) => d.deviceType === 'phone' || /s25|celular|phone/i.test(d.customName + ' ' + d.deviceId));

    if (list.length === 0) list = snap.devices;
    if (list.length === 0) {
      return { handled: true, agent: 'JARVIS (Malha de Dispositivos)', tool: 'consultar_biometria_e_dispositivos', response: 'Nenhum dispositivo sincronizou telemetria de bateria ainda.' };
    }

    const lines = list.map((d) => {
      const st = d.online ? 'online na malha' : 'em standby';
      const bat = d.batteryPct != null ? `bateria em ${d.batteryPct}%${d.charging ? ' (carregando)' : ''}` : 'bateria ainda não enviada';
      const sync = d.lastSyncAt ? `última sincronização às ${fmtHoraBR(d.lastSyncAt)}` : 'sem sincronização recente';
      return `${d.customName}: ${bat}, ${st} (${sync})`;
    });
    return {
      handled: true,
      agent: 'JARVIS (Malha & Telemetria • 0 Tokens)',
      tool: 'consultar_biometria_e_dispositivos',
      response: `${lines.join('. ')}.`
    };
  }

  // 2. Checagem ATIVA ao vivo no relógio via malha /ws ("cheque meus sinais vitais", "lê minha frequência cardíaca")
  if (wantsLiveMeasure && !wantsAiAnalysis && prefs.sensors_zero_token_queries !== false) {
    const chk = await triggerWatchCheckDirect(17000);
    const v = chk.snapshot.vitals;
    const parts: string[] = [];
    if (v.heart_rate_bpm != null) parts.push(`batimentos em ${v.heart_rate_bpm} BPM`);
    if (v.blood_pressure_sys != null && v.blood_pressure_dia != null) parts.push(`pressão ${v.blood_pressure_sys} por ${v.blood_pressure_dia}`);
    if (v.spo2_pct != null) parts.push(`SpO2 em ${v.spo2_pct}%`);
    if (v.steps_today > 0) parts.push(`${v.steps_today} passos hoje (${v.calories_kcal} kcal)`);
    if (v.battery_pct != null) parts.push(`bateria do relógio em ${v.battery_pct}%`);
    const hora = fmtHoraBR(chk.snapshot.recordedAt);
    const resp = chk.live
      ? `Leitura ao vivo concluída no relógio (${hora}): ${parts.length ? parts.join(', ') : chk.ackMessage}.`
      : (parts.length
          ? `${chk.ackMessage} Última leitura registrada no banco (${hora}): ${parts.join(', ')}.`
          : `${chk.ackMessage} Ainda não há leitura de batimentos gravada no banco.`);
    return {
      handled: true,
      agent: 'JARVIS (Bio-Monitor Direto • 0 Tokens)',
      tool: 'consultar_biometria_e_dispositivos',
      response: resp
    };
  }

  // 3. Consulta rápida de sinais vitais direto do banco (0 tokens)
  if (isHealthTopic && !wantsAiAnalysis && prefs.sensors_zero_token_queries !== false) {
    const snap = await getLiveDevicesAndVitalsSnapshot(activeSpeakerName);
    const v = snap.vitals;
    const parts: string[] = [];
    if (v.heart_rate_bpm != null) parts.push(`frequência cardíaca em ${v.heart_rate_bpm} BPM`);
    if (v.blood_pressure_sys != null && v.blood_pressure_dia != null) parts.push(`pressão ${v.blood_pressure_sys} por ${v.blood_pressure_dia}`);
    if (v.spo2_pct != null) parts.push(`SpO2 em ${v.spo2_pct}%`);
    if (v.hrv_ms != null) parts.push(`HRV em ${v.hrv_ms} ms`);
    if (v.steps_today > 0) parts.push(`${v.steps_today} passos hoje (${v.calories_kcal} kcal)`);
    if (v.sleep_hours != null) parts.push(`sono de ${v.sleep_hours}h`);
    if (v.water_ml > 0) parts.push(`hidratação em ${v.water_ml} ml`);
    if (v.battery_pct != null) parts.push(`bateria do relógio em ${v.battery_pct}%`);

    const hora = fmtHoraBR(snap.recordedAt);
    return {
      handled: true,
      agent: 'JARVIS (Bio-Monitor • 0 Tokens)',
      tool: 'consultar_biometria_e_dispositivos',
      response: parts.length
        ? `Seus sinais registrados (${hora}): ${parts.join(', ')}.`
        : 'Ainda não há sinais vitais registrados no banco hoje. Toque em Medir Agora no relógio ou diga "cheque meus sinais vitais".'
    };
  }

  // 4. Quando o usuário pedir análise da IA, injeta telemetria real + regra anti-alucinação no cérebro
  const snap = await getLiveDevicesAndVitalsSnapshot(activeSpeakerName);
  const tag = `${snap.summaryText}\n[DIRETRIZ OBRIGATÓRIA DE TELEMETRIA]: Os dados acima são REAIS e diretos do banco de sensores e da malha /ws. NUNCA diga que precisa de WebMCP ou Acessibilidade de tela para ler batimentos cardíacos, passos ou bateria de dispositivos. Use os dados reais acima ou acione a ferramenta consultar_biometria_e_dispositivos.`;
  return { handled: false, bioContextTag: tag };
}
