import { pool } from '../config/database.js';
import { normalizeTokens } from './ragService.js';

function jaccardSimilarity(a: string, b: string): number {
  const setA = new Set(normalizeTokens(a).filter((t) => t.length >= 3));
  const setB = new Set(normalizeTokens(b).filter((t) => t.length >= 3));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) if (setB.has(t)) inter++;
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

export async function recordConductLesson(p: {
  outcome_type: 'acerto' | 'erro';
  domain?: string;
  trigger_context?: string;
  conduct_rule: string;
}) {
  const tipo = p.outcome_type === 'acerto' ? 'acerto' : 'erro';
  const dom = String(p.domain || 'geral').trim().toLowerCase().slice(0, 80);
  const ctx = String(p.trigger_context || '').trim();
  const regra = String(p.conduct_rule || '').trim();
  if (!regra) return { success: false, message: 'Regra vazia.' };

  const ex = await pool.query(
    `SELECT id, conduct_rule FROM jarvis_conduct_lessons
     WHERE outcome_type = $1 AND LOWER(COALESCE(domain, 'geral')) IN ($2, 'geral')
     ORDER BY hit_count DESC LIMIT 50;`,
    [tipo, dom]
  );

  const regraLow = regra.toLowerCase();
  const matched = ex.rows.find((r: any) => {
    const rLow = String(r.conduct_rule || '').trim().toLowerCase();
    return rLow === regraLow || jaccardSimilarity(regra, rLow) >= 0.65;
  });

  if (matched) {
    const melhorRegra = regra.length > String(matched.conduct_rule || '').length ? regra : matched.conduct_rule;
    const upd = await pool.query(
      `UPDATE jarvis_conduct_lessons
       SET hit_count = hit_count + 1,
           confidence_score = LEAST(0.99, COALESCE(confidence_score, 0.70) + 0.06),
           conduct_rule = $1,
           trigger_context = COALESCE(NULLIF($2, ''), trigger_context),
           is_active = TRUE,
           last_triggered_at = NOW(),
           updated_at = NOW()
       WHERE id = $3
       RETURNING confidence_score;`,
      [melhorRegra, ctx, matched.id]
    );
    return {
      success: true,
      id: matched.id,
      action: 'REINFORCED',
      outcome_type: tipo,
      confidence_score: Number(upd.rows[0]?.confidence_score ?? 0.80),
      conduct_rule: melhorRegra
    };
  }

  const initialConf = tipo === 'erro' ? 0.75 : 0.65;
  const ins = await pool.query(
    `INSERT INTO jarvis_conduct_lessons (outcome_type, domain, trigger_context, conduct_rule, confidence_score, last_triggered_at)
     VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING id, confidence_score;`,
    [tipo, dom, ctx, regra, initialConf]
  );
  return {
    success: true,
    id: ins.rows[0]?.id,
    action: 'CREATED',
    outcome_type: tipo,
    confidence_score: Number(ins.rows[0]?.confidence_score ?? initialConf),
    conduct_rule: regra
  };
}

export async function getRelevantConductLessons(limit = 14): Promise<string> {
  const res = await pool
    .query(
      `SELECT outcome_type, domain, trigger_context, conduct_rule, hit_count
       FROM jarvis_conduct_lessons WHERE is_active = TRUE
       ORDER BY CASE WHEN outcome_type='erro' THEN 0 ELSE 1 END, COALESCE(confidence_score, 0.75) DESC, hit_count DESC, updated_at DESC LIMIT $1;`,
      [limit]
    )
    .catch(() => ({ rows: [] as any[] }));
  if (!res.rows.length) return '';
  const erros = res.rows
    .filter((r: any) => r.outcome_type === 'erro')
    .map((r: any) => `- [ERRO PROIBIDO | ${r.domain} | ${r.hit_count}x] ${r.trigger_context ? r.trigger_context + ': ' : ''}${r.conduct_rule}`);
  const acertos = res.rows
    .filter((r: any) => r.outcome_type === 'acerto')
    .map((r: any) => `- [ACERTO VALIDADO | ${r.domain} | ${r.hit_count}x] ${r.trigger_context ? r.trigger_context + ': ' : ''}${r.conduct_rule}`);
  return [...erros, ...acertos].join('\n');
}
