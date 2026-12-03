import { pool } from '../config/database.js';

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
    `SELECT id FROM jarvis_conduct_lessons WHERE outcome_type=$1 AND LOWER(conduct_rule)=LOWER($2) LIMIT 1;`,
    [tipo, regra]
  );
  if (ex.rows.length > 0) {
    await pool.query(
      `UPDATE jarvis_conduct_lessons SET hit_count=hit_count+1, trigger_context=COALESCE(NULLIF($1,''),trigger_context), is_active=TRUE, updated_at=NOW() WHERE id=$2;`,
      [ctx, ex.rows[0].id]
    );
    return { success: true, action: 'REINFORCED', outcome_type: tipo, conduct_rule: regra };
  }
  const ins = await pool.query(
    `INSERT INTO jarvis_conduct_lessons (outcome_type, domain, trigger_context, conduct_rule) VALUES ($1,$2,$3,$4) RETURNING id;`,
    [tipo, dom, ctx, regra]
  );
  return { success: true, id: ins.rows[0]?.id, action: 'CREATED', outcome_type: tipo, conduct_rule: regra };
}

export async function getRelevantConductLessons(limit = 14): Promise<string> {
  const res = await pool.query(
    `SELECT outcome_type, domain, trigger_context, conduct_rule, hit_count
     FROM jarvis_conduct_lessons WHERE is_active = TRUE
     ORDER BY CASE WHEN outcome_type='erro' THEN 0 ELSE 1 END, hit_count DESC, updated_at DESC LIMIT $1;`,
    [limit]
  ).catch(() => ({ rows: [] as any[] }));
  if (!res.rows.length) return '';
  const erros = res.rows.filter((r: any) => r.outcome_type === 'erro')
    .map((r: any) => `- [ERRO PROIBIDO | ${r.domain} | ${r.hit_count}x] ${r.trigger_context ? r.trigger_context + ': ' : ''}${r.conduct_rule}`);
  const acertos = res.rows.filter((r: any) => r.outcome_type === 'acerto')
    .map((r: any) => `- [ACERTO VALIDADO | ${r.domain} | ${r.hit_count}x] ${r.trigger_context ? r.trigger_context + ': ' : ''}${r.conduct_rule}`);
  return [...erros, ...acertos].join('\n');
}
