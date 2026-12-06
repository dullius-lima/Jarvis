import { pool } from '../config/database.js';

let schemaReady = false;
const drivingModeBySession = new Map<string, boolean>();

export async function ensurePersonalAssistantSchema(): Promise<void> {
  if (schemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS personal_expenses (
      id SERIAL PRIMARY KEY,
      amount NUMERIC(12, 2) NOT NULL,
      category VARCHAR(60) NOT NULL DEFAULT 'outros',
      description TEXT NOT NULL DEFAULT '',
      payment_method VARCHAR(40) DEFAULT NULL,
      speaker VARCHAR(80) DEFAULT 'Matheus',
      expense_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'America/Campo_Grande')::date,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_personal_expenses_date ON personal_expenses(expense_date DESC);
  `).catch(() => {});
  schemaReady = true;
}

export function isDrivingModeActive(sessionId: string): boolean {
  return Boolean(drivingModeBySession.get(sessionId) || drivingModeBySession.get('__global__'));
}

export function getDrivingModeInstruction(sessionId: string): string {
  if (!isDrivingModeActive(sessionId)) return '';
  return '\n[MODO CONDUÇÃO ATIVO]: O utilizador está a conduzir. Responda em NO MÁXIMO 2 frases curtas, diretas e naturais para leitura em voz alta. Não use tabelas, listas longas, markdown nem URLs.';
}

function classifyExpenseCategory(desc: string): string {
  const t = String(desc || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/(mercado|supermercado|acougue|padaria|feira|hortifruti|atacadao|fort|comper)/.test(t)) return 'mercado';
  if (/(almoco|jantar|lanche|restaurante|ifood|pizza|hamburguer|cafe|cerveja|churrasco|comida)/.test(t)) return 'alimentacao';
  if (/(combustivel|gasolina|etanol|alcool|diesel|posto|uber|99|estacionamento|pedagio|oficina|mecanico)/.test(t)) return 'transporte';
  if (/(farmacia|remedio|medico|consulta|exame|dentista|clinica|hospital|plano de saude)/.test(t)) return 'saude';
  if (/(luz|energia|agua|internet|condominio|aluguel|iptu|gas|faxina|diarista|casa|reforma|material)/.test(t)) return 'casa';
  if (/(cinema|viagem|hotel|passeio|bar|show|presente|shopping|roupa|tenis)/.test(t)) return 'lazer';
  if (/(escola|faculdade|curso|livro|assinatura|netflix|spotify|cloud)/.test(t)) return 'assinaturas_educacao';
  return 'outros';
}

function formatBRL(v: number): string {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export async function tryHandlePersonalAssistantFastPath(
  userPrompt: string,
  sessionId: string,
  speakerName = 'Matheus'
): Promise<{ handled: boolean; agent?: string; tool?: string; response?: string }> {
  const clean = String(userPrompt || '').replace(/^(?:oi|ol[aá]|ei)?[\s,]*(?:jarvis)[\s,:-]*/i, '').trim();
  if (!clean) return { handled: false };

  if (/\b(ativ[ae]|lig[ae]|entr[ae]\s+no)\s+(?:o\s+)?modo\s+(?:dire[cç][aã]o|condu[cç][aã]o|carro)\b/i.test(clean)) {
    drivingModeBySession.set(sessionId, true);
    drivingModeBySession.set('__global__', true);
    return {
      handled: true,
      agent: 'JARVIS (Modo Condução)',
      tool: 'driving_mode',
      response: `Modo condução ativado, ${speakerName}. Respostas curtas e objetivas até pedir para desativar.`
    };
  }
  if (/\b(desativ[ae]|deslig[ae]|sai[ar]?\s+do|encerr[ae])\s+(?:o\s+)?modo\s+(?:dire[cç][aã]o|condu[cç][aã]o|carro)\b/i.test(clean)) {
    drivingModeBySession.set(sessionId, false);
    drivingModeBySession.set('__global__', false);
    return {
      handled: true,
      agent: 'JARVIS (Modo Condução)',
      tool: 'driving_mode',
      response: `Modo condução desativado, ${speakerName}. Voltámos ao modo normal.`
    };
  }

  const rxRegisto = /^(?:eu\s+)?(?:gastei|paguei|comprei|anot[ae]\s+(?:um\s+)?gasto\s+de|regist[ae]\s+(?:um\s+)?gasto\s+de|lan[cç][ae]\s+(?:um\s+)?gasto\s+de)\s+(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)\s*(?:reais|real|r\$)?\s*(?:(?:no|na|nos|nas|em|de|com|para|pra)\s+)?(.{2,140})?$/i;
  const mReg = clean.match(rxRegisto);
  if (mReg) {
    const val = parseFloat(mReg[1].replace(',', '.'));
    if (!isNaN(val) && val > 0 && val < 500000) {
      await ensurePersonalAssistantSchema();
      const desc = String(mReg[2] || 'Despesa diversa').replace(/[.!?]+$/, '').trim();
      const cat = classifyExpenseCategory(desc);
      const payMatch = desc.match(/\b(pix|cr[eé]dito|d[eé]bito|dinheiro|cart[aã]o)\b/i);
      const paymentMethod = payMatch ? payMatch[1].toLowerCase() : null;

      await pool.query(
        `INSERT INTO personal_expenses (amount, category, description, payment_method, speaker) VALUES ($1, $2, $3, $4, $5);`,
        [val, cat, desc, paymentMethod, speakerName]
      );
      const monthSumRes = await pool.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS total FROM personal_expenses
         WHERE date_trunc('month', expense_date) = date_trunc('month', (NOW() AT TIME ZONE 'America/Campo_Grande')::date);`
      ).catch(() => ({ rows: [{ total: val }] }));

      const totalMes = Number(monthSumRes.rows[0]?.total || val);
      return {
        handled: true,
        agent: 'JARVIS (Gestor de Gastos)',
        tool: 'personal_expenses',
        response: `Registado ${formatBRL(val)} em ${cat} (${desc}). Acumulado do mês: ${formatBRL(totalMes)}.`
      };
    }
  }

  const rxConsulta = /\b(quanto\s+(?:eu\s+)?gastei|resumo\s+de\s+gastos|meus\s+gastos|total\s+de\s+gastos|despesas\s+d[oa])\b/i;
  if (rxConsulta.test(clean)) {
    await ensurePersonalAssistantSchema();
    const isHoje = /\bhoje\b/i.test(clean);
    const isSemana = /\bsemana\b/i.test(clean);
    const periodoLabel = isHoje ? 'hoje' : isSemana ? 'nos últimos 7 dias' : 'neste mês';
    const whereSql = isHoje
      ? `expense_date = (NOW() AT TIME ZONE 'America/Campo_Grande')::date`
      : isSemana
      ? `expense_date >= (NOW() AT TIME ZONE 'America/Campo_Grande')::date - INTERVAL '6 days'`
      : `date_trunc('month', expense_date) = date_trunc('month', (NOW() AT TIME ZONE 'America/Campo_Grande')::date)`;

    const res = await pool.query(
      `SELECT category, COUNT(*)::int AS qtd, SUM(amount)::numeric AS subtotal
       FROM personal_expenses
       WHERE ${whereSql}
       GROUP BY category
       ORDER BY subtotal DESC;`
    );

    if (res.rows.length === 0) {
      return {
        handled: true,
        agent: 'JARVIS (Gestor de Gastos)',
        tool: 'personal_expenses',
        response: `Não há gastos registados ${periodoLabel}, ${speakerName}.`
      };
    }

    const total = res.rows.reduce((acc: number, r: any) => acc + Number(r.subtotal || 0), 0);
    const topCats = res.rows
      .slice(0, 4)
      .map((r: any) => `${r.category}: ${formatBRL(Number(r.subtotal))}`)
      .join(', ');

    return {
      handled: true,
      agent: 'JARVIS (Gestor de Gastos)',
      tool: 'personal_expenses',
      response: `Total ${periodoLabel}: ${formatBRL(total)} (${topCats}).`
    };
  }

  return { handled: false };
}
