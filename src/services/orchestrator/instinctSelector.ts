// src/services/orchestrator/instinctSelector.ts
// Seletor deterministico de Instintos (padrao ECC adaptado a jarvis_conduct_lessons)

export interface ConductLessonRow {
  id?: number;
  outcome_type: string;
  domain?: string;
  trigger_context?: string;
  conduct_rule: string;
  hit_count?: number;
  confidence_score?: number | string;
  updated_at?: string | Date;
}

const MAX_INSTINCTS_PER_TURN = Math.max(
  3,
  Number(process.env.JARVIS_MAX_INSTINCTS || 6)
);
const MAX_INSTINCTS_CHARS = Math.max(
  450,
  Number(process.env.JARVIS_INSTINCTS_MAX_CHARS || 900)
);
const MIN_CONFIDENCE = Number(process.env.JARVIS_INSTINCTS_MIN_CONF || 0.45);

const STOPWORDS = new Set([
  'para', 'como', 'mais', 'isso', 'este', 'esta', 'esse', 'essa', 'aqui', 'voce',
  'voces', 'com', 'sem', 'por', 'que', 'uma', 'uns', 'umas', 'dos', 'das', 'nos',
  'nas', 'pelo', 'pela', 'muito', 'pode', 'quero', 'preciso', 'jarvis', 'fazer'
]);

function normalizeTokens(text: string): Set<string> {
  const clean = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
  const tokens = clean
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(tokens);
}

function calcEffectiveConfidence(row: ConductLessonRow): number {
  const raw = Number(row.confidence_score);
  if (!Number.isNaN(raw) && raw > 0) return Math.min(1, Math.max(0.1, raw));
  const hits = Math.max(1, Number(row.hit_count || 1));
  const base = String(row.outcome_type || '').toLowerCase() === 'erro' ? 0.70 : 0.60;
  return Math.min(0.99, Number((base + Math.min(0.25, hits * 0.04)).toFixed(2)));
}

export function selectCompactInstincts(
  rows: ConductLessonRow[],
  userPrompt: string,
  inferredDomain: string
): Array<ConductLessonRow & { _score: number; _confidence: number }> {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const promptTokens = normalizeTokens(userPrompt);
  const targetDomain = String(inferredDomain || 'geral').toLowerCase().trim();
  const nowMs = Date.now();

  const scored = rows
    .map((row) => {
      const confidence = calcEffectiveConfidence(row);
      if (confidence < MIN_CONFIDENCE) return null;

      const rowDomain = String(row.domain || 'geral').toLowerCase().trim();
      const ruleTokens = normalizeTokens(`${row.trigger_context || ''} ${row.conduct_rule || ''}`);

      let overlapCount = 0;
      for (const tok of promptTokens) {
        if (ruleTokens.has(tok)) overlapCount++;
      }
      const overlapRatio = promptTokens.size > 0
        ? Math.min(1, overlapCount / Math.min(promptTokens.size, 5))
        : 0;

      const isExactDomain = targetDomain !== 'geral' && rowDomain === targetDomain;
      const isGeral = rowDomain === 'geral' || rowDomain === 'estilo_de_conversa' || rowDomain === 'execucao';

      // Regras de 'geral' com baixa confianca e sem ligacao lexical ao turno ficam de fora
      if (isGeral && overlapCount === 0 && confidence < 0.72) {
        return null;
      }

      const domainBoost = isExactDomain ? 0.35 : isGeral ? 0.10 : 0;
      const lexicalBoost = overlapRatio * 0.35;
      const errorBoost = String(row.outcome_type || '').toLowerCase() === 'erro' ? 0.10 : 0;

      let recencyBoost = 0;
      if (row.updated_at) {
        const ageDays = (nowMs - new Date(row.updated_at).getTime()) / 86400000;
        if (ageDays <= 14) recencyBoost = 0.05;
      }

      const totalScore = Number(
        (confidence * 0.40 + domainBoost + lexicalBoost + errorBoost + recencyBoost).toFixed(3)
      );

      return { ...row, _score: totalScore, _confidence: confidence };
    })
    .filter((item): item is ConductLessonRow & { _score: number; _confidence: number } => Boolean(item));

  scored.sort((a, b) => b._score - a._score);

  const selected: Array<ConductLessonRow & { _score: number; _confidence: number }> = [];
  let usedChars = 0;

  for (const item of scored) {
    if (selected.length >= MAX_INSTINCTS_PER_TURN) break;
    const compactRule = String(item.conduct_rule || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const estLineLen = compactRule.length + 28;
    if (usedChars + estLineLen > MAX_INSTINCTS_CHARS && selected.length > 0) break;
    selected.push({ ...item, conduct_rule: compactRule });
    usedChars += estLineLen;
  }

  return selected;
}

export function formatCompactInstinctsBlock(
  rows: ConductLessonRow[],
  userPrompt: string,
  inferredDomain: string
): string {
  const chosen = selectCompactInstincts(rows, userPrompt, inferredDomain);
  if (chosen.length === 0) return '';

  const lines = chosen.map((l) => {
    const tag = String(l.outcome_type || 'regra').toUpperCase();
    const dom = String(l.domain || 'geral').toLowerCase();
    const conf = l._confidence.toFixed(2);
    return `- [${tag}|${conf}|${dom}] ${l.conduct_rule}`;
  });

  return `[INSTINTOS E CONDUTA ATIVOS (${chosen.length}/${rows.length})]:\n${lines.join('\n')}`;
}
