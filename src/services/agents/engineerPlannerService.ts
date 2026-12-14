import OpenAI from 'openai';
import { pool } from '../../config/database.js';
import { emitDevLog } from './devTerminalStream.js';
import { listFullStackFiles, inspectSystemInventory, fetchEngineerPlaybookHistory } from './ideToolboxService.js';

const KNOWN_URLS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1'
};

function extractJson(raw: string): any {
  const txt = String(raw || '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  const s = candidate.indexOf('{');
  const e = candidate.lastIndexOf('}');
  if (s === -1 || e === -1 || e <= s) throw new Error('JSON de plano inválido.');
  return JSON.parse(candidate.slice(s, e + 1));
}

async function callPlannerLLM(systemPrompt: string, userPrompt: string): Promise<string> {
  const cfgRes = await pool.query(`SELECT value FROM system_configs WHERE key = 'brain_llm_config' LIMIT 1;`).catch(() => ({ rows: [] as any[] }));
  const cfg = cfgRes.rows[0]?.value || {};
  const provider = String(cfg.provider || process.env.LLM_PROVIDER || 'groq').toLowerCase();
  const model = String(cfg.model || process.env.LLM_MODEL || 'llama-3.3-70b-versatile').trim();
  let apiKey = String(cfg.api_key || '').trim();

  if (!apiKey) {
    if (provider === 'groq') apiKey = process.env.GROQ_API_KEY || '';
    else if (provider === 'deepseek') apiKey = process.env.DEEPSEEK_API_KEY || '';
    else if (provider === 'gemini') apiKey = process.env.GEMINI_API_KEY || '';
    else if (provider === 'openrouter') apiKey = process.env.OPENROUTER_API_KEY || '';
    else apiKey = process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || '';
  }

  if (provider === 'gemini') {
    const gemModel = model.startsWith('gemini') ? model : 'gemini-2.5-flash';
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${gemModel}:generateContent?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
        generationConfig: { temperature: 0.15 }
      }),
      signal: AbortSignal.timeout(45000)
    });
    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
    const data: any = await resp.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  const baseURL = String(cfg.base_url || KNOWN_URLS[provider] || KNOWN_URLS.groq).trim();
  const client = new OpenAI({ apiKey: apiKey || 'ollama', baseURL, timeout: 45000 });
  const comp = await client.chat.completions.create({
    model,
    temperature: 0.15,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]
  });
  return comp.choices?.[0]?.message?.content || '';
}

export async function generateCodingPlan(opts: { instruction: string; targetFiles?: string[] }) {
  const instruction = String(opts?.instruction || '').trim();
  if (!instruction) return { success: false, error: 'Descreva o pedido antes de planejar.' };

  emitDevLog('plan', 'PRE_PLAN', `Montando plano de ação prévio para: "${instruction.slice(0, 90)}"...`);

  const files = listFullStackFiles(180);
  const playbook = await fetchEngineerPlaybookHistory(5);
  const inv = await inspectSystemInventory().catch(() => null);

  const sys = [
    'Você é o Arquiteto & Engenheiro de Autoprogramação do JARVIS.',
    'Sua tarefa agora é APENAS PLANEJAR (não escreva código) em linguagem clara e humana em português.',
    'Escolha apenas arquivos que realmente existem na lista fornecida (ou um caminho novo claro em src/).',
    'Classifique risk_level: "LOW" (visual/rota isolada), "MEDIUM" (serviços/scripts), "HIGH" (orquestrador/server/banco).',
    'Responda EXCLUSIVAMENTE com um JSON válido:',
    '{"title":"título curto","summary_human":"explicação em 1-2 frases sem jargão","scope":"frontend|backend|fullstack|python","risk_level":"LOW|MEDIUM|HIGH","risk_reason":"motivo curto","steps":["Passo 1...","Passo 2...","Passo 3..."],"suggested_files":["src/..."]}'
  ].join('\n');

  const usr = [
    `PEDIDO DO OPERADOR:\n${instruction}`,
    opts.targetFiles?.length ? `\nÁREAS / ARQUIVOS INDICADOS:\n${opts.targetFiles.join(', ')}` : '',
    playbook.length ? `\nPLAYBOOK ANTERIOR:\n${playbook.join('\n')}` : '',
    inv?.open_ledger_errors?.length ? `\nERROS ABERTOS NO COFRE:\n${JSON.stringify(inv.open_ledger_errors.slice(0, 4))}` : '',
    `\nARQUIVOS REAIS DO PROJETO:\n${files.join('\n')}`
  ].join('\n');

  try {
    const raw = await callPlannerLLM(sys, usr);
    const parsed = extractJson(raw);
    const plan = {
      title: String(parsed.title || instruction.slice(0, 65)),
      summary_human: String(parsed.summary_human || 'Ajuste planejado com validação isolada no Sandbox :3334.'),
      scope: String(parsed.scope || 'fullstack'),
      risk_level: ['LOW', 'MEDIUM', 'HIGH'].includes(String(parsed.risk_level || '').toUpperCase())
        ? String(parsed.risk_level).toUpperCase()
        : 'MEDIUM',
      risk_reason: String(parsed.risk_reason || 'Alteração validada antes do deploy.'),
      steps: Array.isArray(parsed.steps) && parsed.steps.length > 0 ? parsed.steps.map(String).slice(0, 6) : ['Ler arquivos atuais', 'Aplicar alteração no Sandbox :3334', 'Rodar testes e revisão crítica'],
      suggested_files: Array.isArray(parsed.suggested_files) ? parsed.suggested_files.map(String).slice(0, 6) : (opts.targetFiles || [])
    };
    emitDevLog('success', 'PRE_PLAN', `Plano pronto (${plan.risk_level}): ${plan.title} — aguardando seu clique em "Pode Programar".`);
    return { success: true, plan };
  } catch (e: any) {
    emitDevLog('warn', 'PRE_PLAN', `Não foi possível gerar o plano prévio: ${e.message}`);
    return { success: false, error: e.message };
  }
}
