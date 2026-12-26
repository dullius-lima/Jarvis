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
