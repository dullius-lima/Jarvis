// Compressor determinístico universal de tokens (0 tokens de LLM, agnóstico de provedor)

const NOISY_KEYS = new Set([
  'etag', 'kind', 'context_id', 'entity_picture', 'supported_features',
  'attribution', 'supported_color_modes', 'color_mode', 'icon', 'avatar',
  'thumbnail', 'raw_html', 'html_body', 'base64', 'imageBase64'
]);

export function collapseSpaces(text: string): string {
  return String(text || '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function compressConversationThread(
  thread: Array<{ role: string; content: string }>
): Array<{ role: string; content: string }> {
  if (!Array.isArray(thread) || thread.length === 0) return [];
  const total = thread.length;
  return thread.map((m, idx) => {
    const isRecent = idx >= total - 4;
    const clean = collapseSpaces(String(m.content || ''));
    const limit = isRecent ? 1200 : 240;
    if (clean.length <= limit) return { role: m.role, content: clean };
    const head = clean.slice(0, Math.floor(limit * 0.78));
    const tail = clean.slice(-Math.floor(limit * 0.16));
    return { role: m.role, content: `${head} [...] ${tail}` };
  });
}

export function compactMemoryLines(text: string, maxChars: number): string {
  const clean = collapseSpaces(text);
  if (clean.length <= maxChars) return clean;
  const lines = clean.split('\n');
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const item = line.length > 260 ? line.slice(0, 257) + '...' : line;
    if (used + item.length + 1 > maxChars && kept.length > 0) break;
    kept.push(item);
    used += item.length + 1;
  }
  return kept.join('\n');
}

export function compactToolsCatalog(tools: any[]): any[] {
  if (!Array.isArray(tools)) return [];
  return tools.map((t: any) => {
    if (!t?.function) return t;
    const fn = t.function;
    const name = String(fn.name || '');
    const rawDesc = collapseSpaces(String(fn.description || ''))
      .replace(/Acione este agente para tarefas do seu dom[ií]nio\.?/gi, '')
      .replace(/Controla as seguintes ferramentas t[eé]cnicas:/gi, 'Tools:')
      .trim();
    const desc = rawDesc.length > 180 ? rawDesc.slice(0, 177) + '...' : rawDesc;

    const params = fn.parameters ? JSON.parse(JSON.stringify(fn.parameters)) : undefined;
    if (params?.properties && typeof params.properties === 'object') {
      const isFinance = /(financ|b3|brapi|bolsa|acao|acoes|cfo|mercado|cotac)/i.test(`${name} ${desc}`);
      if (!isFinance && params.properties.symbol && params.properties.task_details) {
        delete params.properties.symbol;
      }
      for (const key of Object.keys(params.properties)) {
        const prop = params.properties[key];
        if (prop && typeof prop.description === 'string') {
          const d = collapseSpaces(prop.description);
          prop.description = d.length > 68 ? d.slice(0, 65) + '...' : d;
        }
      }
    }

    return {
      ...t,
      function: {
        ...fn,
        description: desc,
        ...(params ? { parameters: params } : {})
      }
    };
  });
}

export function stripJsonNoise(val: any, depth = 0): any {
  if (depth > 7 || val === null || val === undefined) return val;
  if (typeof val === 'string') {
    const s = collapseSpaces(val);
    return s.length > 1600 ? s.slice(0, 1580) + '...[trunc]' : s;
  }
  if (Array.isArray(val)) {
    return val
      .map((item) => stripJsonNoise(item, depth + 1))
      .filter((item) => item !== null && item !== undefined && item !== '');
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (NOISY_KEYS.has(k)) continue;
      if (v === null || v === undefined || v === '') continue;
      const cleaned = stripJsonNoise(v, depth + 1);
      if (Array.isArray(cleaned) && cleaned.length === 0) continue;
      if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && Object.keys(cleaned).length === 0) continue;
      out[k] = cleaned;
    }
    return out;
  }
  return val;
}

const DOMAIN_HINTS: Array<{ promptRx: RegExp; agentRx: RegExp }> = [
  { promptRx: /\b(luz|luzes|l[aâ]mpada|ar[\s-]?condicionado|clima|temperatura|tomada|sensor|casa|sala|quarto|cozinha|varanda|garagem|port[aã]o|lig[aeou]|deslig[aeou]|apag[aeou]|acend[aeou]|alexa|google\s*home)\b/i, agentRx: /(residencial|home|alexa|casa|clima)/i },
  { promptRx: /\b(c[aâ]mera|cam|vigil[aâ]ncia|per[ií]metro|rua|fora|quintal|frente|movimento)\b/i, agentRx: /(camera|seguranca|perimetro)/i },
  { promptRx: /\b(whatsapp|zap|mensagem|recado|mande|manda|envie|envia|encaminhe)\b/i, agentRx: /(whatsapp|zap|mensag)/i },
  { promptRx: /\b(e-?mail|gmail|outlook|caixa\s+de\s+entrada|correio)\b/i, agentRx: /(gmail|email|mail)/i },
  { promptRx: /\b(agenda|calend[aá]rio|compromisso|reuni[aã]o|hor[aá]rio|amanh[aã]|marque|marcar|agend[ae])\b/i, agentRx: /(agenda|calendar|reuni|secretario)/i },
  { promptRx: /\b(a[cç][aã]o|a[cç][oõ]es|b3|bolsa|cota[cç][aã]o|dividendo|carteira|fii|bazin|ativo|petr|vale|itub|bbas|wege|suzb|finan[cç])\b/i, agentRx: /(financ|cfo|b3|cotac|bolsa)/i },
  { promptRx: /\b(gasto|gastei|paguei|despesa|mercado|posto|combust[ií]vel|nota\s+fiscal|comprovante|fatura)\b/i, agentRx: /(gasto|financ)/i },
  { promptRx: /\b(tempo|chuva|previs[aã]o|clima|calor|frio|temperatura\s+em|meteorolog)\b/i, agentRx: /(meteorolog|clima)/i },
  { promptRx: /\b(notion|p[aá]gina|wiki|anota[cç][aã]o|kanban|tarefa)\b/i, agentRx: /(notion)/i },
  { promptRx: /\b(drive|google\s*docs|documento|planilha|sheets|pdf|arquivo)\b/i, agentRx: /(drive|docs|mcp)/i },
  { promptRx: /\b(contato|telefone|n[uú]mero|salvar\s+contato)\b/i, agentRx: /(contato|whatsapp)/i },
  { promptRx: /\b(rotina|briefing|bom\s+dia|resumo\s+do\s+dia|modo\s+dire[cç][aã]o)\b/i, agentRx: /(rotina|maestro|briefing)/i },
  { promptRx: /\b(onde\s+est[aá]|localiza[cç][aã]o|endere[cç]o|mapa|rota|tr[aâ]nsito|dist[aâ]ncia)\b/i, agentRx: /(localizador|mapa)/i },
  { promptRx: /\b(sql|postgres|banco\s+de\s+dados|tabela|mcp|query)\b/i, agentRx: /(mcp|sql|postgres|observabilidade)/i },
  { promptRx: /\b(status|sa[uú]de|diagn[oó]stico|painel|observabilidade|logs?|erro|lat[eê]ncia)\b/i, agentRx: /(observabilidade|diagnostico|hacker)/i }
];

function normTokensSimple(txt: string): Set<string> {
  const stop = new Set(['para','como','mais','isso','este','esta','esse','essa','aqui','voce','com','sem','por','que','uma','dos','das','muito','pode','quero','preciso','jarvis','fazer','esta','estao','bem','tudo','hoje','agora']);
  const clean = String(txt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
  return new Set(clean.split(/\s+/).filter((w) => w.length >= 3 && !stop.has(w)));
}

export function selectDynamicToolsForTurn(
  tools: any[],
  agentSlugs: string[],
  userPrompt: string,
  threadConversa: Array<{ role: string; content: string }> = [],
  maxDirectAgents = 5
): any[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const slugSet = new Set(agentSlugs.map((s) => String(s || '').toLowerCase()));
  const recentUserCtx = threadConversa
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => String(m.content || '').slice(0, 140))
    .join(' ');
  const combinedPrompt = `${userPrompt || ''} ${recentUserCtx}`.trim();
  const promptTokens = normTokensSimple(combinedPrompt);

  const metaTools: any[] = [];
  const agentTools: Array<{ tool: any; name: string; score: number }> = [];

  for (const t of tools) {
    const nm = String(t?.function?.name || '').toLowerCase();
    if (!nm) continue;
    if (!slugSet.has(nm)) {
      metaTools.push(t);
      continue;
    }
    const desc = String(t?.function?.description || '');
    const sig = `${nm.replace(/_/g, ' ')} ${desc}`;
    const agTokens = normTokensSimple(sig);

    let score = 0;
    for (const tok of promptTokens) {
      if (agTokens.has(tok)) score += 2;
    }
    for (const h of DOMAIN_HINTS) {
      if (h.promptRx.test(combinedPrompt) && h.agentRx.test(sig)) {
        score += 5;
      }
    }
    agentTools.push({ tool: t, name: String(t.function.name), score });
  }

  agentTools.sort((a, b) => b.score - a.score);
  const directAgents = agentTools.filter((a) => a.score > 0).slice(0, maxDirectAgents);
  const directNames = new Set(directAgents.map((a) => a.name));
  const deferredSlugs = agentTools.filter((a) => !directNames.has(a.name)).map((a) => a.name);

  const finalTools: any[] = [...directAgents.map((a) => a.tool), ...metaTools];
  if (deferredSlugs.length > 0) {
    finalTools.push({
      type: 'function',
      function: {
        name: 'acionar_especialista',
        description: `Delega tarefa a outro especialista ativo pelo slug exato: ${deferredSlugs.join(', ')}.`,
        parameters: {
          type: 'object',
          properties: {
            slug: { type: 'string', enum: deferredSlugs, description: 'Slug do especialista.' },
            sub_request_label: { type: 'string', description: 'Resumo curto (3-6 palavras).' },
            task_details: { type: 'string', description: 'Instrução completa da tarefa.' },
            query: { type: 'string', description: 'Parâmetro opcional.' }
          },
          required: ['slug', 'task_details']
        }
      }
    });
  }
  return finalTools;
}
