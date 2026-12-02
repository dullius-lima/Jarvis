import { resolveDeviceByPromptOrId } from './deviceRegistryService.js';
import { sendToDeviceById } from './deviceMeshService.js';
import { waitForSensoryAck } from './sensoryRouterService.js';
import { pool } from '../config/database.js';

export interface UiCommandResult {
  handled: boolean;
  response: string;
}

function normalizeColloquial(text: string): string {
  return (text || '')
    .replace(/\b(?:wathapp|wattsapp|whatapp|watsapp|uatisap|uatizap|zap)\b/gi, 'WhatsApp')
    .replace(/\b(?:gogle|guugle)\b/gi, 'Google')
    .replace(/\b(?:contsto|contao|comtato|contacto)\b/gi, 'contato')
    .replace(/\b(?:oque)\b/gi, 'o que')
    .replace(/\b(?:agra)\b/gi, 'agora')
    .replace(/\b(?:ta)\b/gi, 'está')
    .trim();
}

function stripDeviceSuffix(text: string): string {
  return normalizeColloquial(text)
    .replace(/\s+(?:no|na|do|da)\s+(?:meu\s+|minha\s+)?(?:celular|telefone|s25|galaxy|tv|televis[aã]o|tcl|pc|computador|notebook|windows)[.!?]*$/i, '')
    .replace(/\s+(?:para\s+mim|pra\s+mim|por\s+favor|agora|a[ií])[.!?]*$/i, '')
    .replace(/[.!?]+$/g, '')
    .trim();
}

async function resolveContactOnPhone(rawContact: string): Promise<{ searchTerms: string[]; label: string }> {
  const cleaned = rawContact.replace(/^(?:o|a|meu|minha|do|da)\s+/i, '').trim();
  const terms = [cleaned];
  try {
    const norm = cleaned.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const res = await pool.query(
      `SELECT nome, telefone, apelidos FROM contatos_agenda
       WHERE LOWER(nome) = $1 OR $1 = ANY(apelidos) LIMIT 1;`,
      [norm]
    );
    if (res.rows.length > 0) {
      const row = res.rows[0];
      const niceLabel = row.nome === 'mae' ? 'Mãe' : row.nome.charAt(0).toUpperCase() + row.nome.slice(1);
      if (!terms.some((t) => t.toLowerCase() === niceLabel.toLowerCase())) {
        terms.unshift(niceLabel);
      }
      if (row.telefone) {
        const localDigits = String(row.telefone).replace(/^55\d{2}/, '');
        if (localDigits.length >= 8) terms.push(localDigits);
      }
      return { searchTerms: terms, label: niceLabel };
    }
  } catch {}
  return { searchTerms: terms, label: cleaned };
}

async function dispatchUiWithContract(
  target: { id: string; label: string },
  requestId: string,
  action: string,
  payload: Record<string, any>,
  timeoutMs: number
): Promise<{ ok: boolean; output: string }> {
  let sent = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    sent = sendToDeviceById(target.id, {
      type: 'UI_CONTROL',
      requestId,
      action,
      ...payload
    });
    if (sent) break;
    await new Promise((r) => setTimeout(r, 1500));
  }

  if (!sent) {
    return {
      ok: false,
      output: `Dispositivo ${target.label} está offline na malha /ws após tentativas de reconexão.`
    };
  }

  const ack = await waitForSensoryAck(requestId, timeoutMs);
  if (!ack) {
    return {
      ok: false,
      output: `Sem confirmação de ${target.label}: o comando foi enviado, mas o serviço não devolveu dump de ecrã nem confirmação em primeiro plano.`
    };
  }

  if (/^ERR(?:OR)?:/i.test(ack)) {
    return {
      ok: false,
      output: ack.replace(/^ERR(?:OR)?:/i, '').trim() || `Erro reportado por ${target.label}.`
    };
  }

  if (ack.startsWith('TEXT:')) {
    const content = ack.slice(5).trim();
    if (!content) {
      return {
        ok: false,
        output: `Dump de acessibilidade vazio em ${target.label}: confirme se Configurações > Acessibilidade > JARVIS Core está ativo.`
      };
    }
    return { ok: true, output: content };
  }

  return {
    ok: true,
    output: ack.replace(/^ACK:/, '').trim() || `Ação '${action}' confirmada em ${target.label}.`
  };
}

export async function tryHandleUiControlCommand(prompt: string, originDeviceId: string): Promise<UiCommandResult | null> {
  if (/c[aâ]mera|cam\s*(?:1|2|3|da\s+sala|sala)/i.test(String(prompt || '')) && !/celular|telem[oó]vel|galaxy|frontal|traseira|selfie/i.test(String(prompt || ''))) {
    return { handled: false };
  }

  const rawClean = (prompt || '').replace(/^(?:jarvis[,:\s]+)/i, '').trim();
  if (!rawClean) return null;

  const clean = stripDeviceSuffix(rawClean);
  const target = await resolveDeviceByPromptOrId(clean, originDeviceId);
  let action = '';
  let payload: Record<string, any> = {};

  // 1A. Abertura composta do WhatsApp/Instagram/Telegram + contato/conversa (ex: "abre o WhatsApp e abre o contato da minha mãe")
  if (/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(WhatsApp|Instagram|Telegram)\s+e\s+(?:abr[aei]|abrir|entr[ae]|procur[ae]|busc[ae]|mostr[ae]|cham[ae])\s+(?:o\s+|a\s+|na\s+|no\s+)?(?:conversa|chat|mensagem|contato)?\s*(?:do\s+|da\s+|de\s+|com\s+)?(.+)$/i.test(clean)) {
    const m = clean.match(/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(WhatsApp|Instagram|Telegram)\s+e\s+(?:abr[aei]|abrir|entr[ae]|procur[ae]|busc[ae]|mostr[ae]|cham[ae])\s+(?:o\s+|a\s+|na\s+|no\s+)?(?:conversa|chat|mensagem|contato)?\s*(?:do\s+|da\s+|de\s+|com\s+)?(.+)$/i);
    action = 'open_chat';
    payload = { app: stripDeviceSuffix(m?.[1] || 'WhatsApp'), contact: stripDeviceSuffix(m?.[2] || '') };
  }
  // 1B. Abertura + pesquisa/digitação composta (ex: "abre o Google e digita 223")
  else if (/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(.+?)\s+e\s+(?:busc[ae]|procur[ae]|pesquis[ae]|digit[ae]|escrev[ae])(?:\s+(?:por|sobre|pelo|pela))?\s+(.+)$/i.test(clean)) {
    const m = clean.match(/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(.+?)\s+e\s+(?:busc[ae]|procur[ae]|pesquis[ae]|digit[ae]|escrev[ae])(?:\s+(?:por|sobre|pelo|pela))?\s+(.+)$/i);
    const appName = stripDeviceSuffix(m?.[1] || '').replace(/^(?:o|a|meu|minha)\s+/i, '').trim();
    const queryText = stripDeviceSuffix(m?.[2] || '');
    action = 'open_and_search';
    payload = { app: appName, text: queryText };
  }
  // 1C. Digitar/pesquisar citando o aplicativo no final (ex: "digitar 223 no Google" / "pesquise 223 no Chrome")
  else if (/^(?:digit[aei]|digitar|escrev[aei]|escrever|preench[ae]|pesquis[aei]|pesquisar|busc[aei]|buscar)(?:\s+(?:por|sobre))?\s+(.+?)\s+(?:no|na|pelo|pela)\s+(?:app\s+|aplicativo\s+)?(Google|Chrome|YouTube|WhatsApp|Instagram|Maps|Spotify)$/i.test(clean)) {
    const m = clean.match(/^(?:digit[aei]|digitar|escrev[aei]|escrever|preench[ae]|pesquis[aei]|pesquisar|busc[aei]|buscar)(?:\s+(?:por|sobre))?\s+(.+?)\s+(?:no|na|pelo|pela)\s+(?:app\s+|aplicativo\s+)?(Google|Chrome|YouTube|WhatsApp|Instagram|Maps|Spotify)$/i);
    action = 'open_and_search';
    payload = { app: stripDeviceSuffix(m?.[2] || 'Google'), text: stripDeviceSuffix(m?.[1] || '') };
  }
  // 2. Abertura + leitura ou toque no primeiro item (ex: "abre o WhatsApp e veja o primeiro contato")
  else if (/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(.+?)\s+e\s+(?:lei[ae]|ler|v[eê]|vej[ae]|olh[ae]|mostr[ae]|identifi(?:que|ca)|entr[ae]|abr[ae])\s*(.*)$/i.test(clean)) {
    const m = clean.match(/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(.+?)\s+e\s+(?:lei[ae]|ler|v[eê]|vej[ae]|olh[ae]|mostr[ae]|identifi(?:que|ca)|entr[ae]|abr[ae])\s*(.*)$/i);
    const appName = stripDeviceSuffix(m?.[1] || '').replace(/^(?:o|a|meu|minha)\s+/i, '').trim();
    const detail = stripDeviceSuffix(m?.[2] || '').trim();
    action = 'open_and_read';
    payload = { app: appName, detail };
  }
  // 3. Abrir contato ou conversa específica no WhatsApp/Instagram/Telegram (ex: "abrir o contato da minha mãe no WhatsApp")
  else if (/^(?:abr[aei]|abrir|entr[ae]|mostr[ae]|vai\s+no|ir\s+no|cham[ae])\s+(?:na\s+|a\s+|o\s+)?(?:conversa|chat|mensagem|contato)\s+(?:do\s+|da\s+|de\s+|com\s+)?(.+?)(?:\s+(?:no|na|pelo|pela)\s+(WhatsApp|Instagram|Telegram))?$/i.test(clean)) {
    const m = clean.match(/^(?:abr[aei]|abrir|entr[ae]|mostr[ae]|vai\s+no|ir\s+no|cham[ae])\s+(?:na\s+|a\s+|o\s+)?(?:conversa|chat|mensagem|contato)\s+(?:do\s+|da\s+|de\s+|com\s+)?(.+?)(?:\s+(?:no|na|pelo|pela)\s+(WhatsApp|Instagram|Telegram))?$/i);
    action = 'open_chat';
    payload = { app: stripDeviceSuffix(m?.[2] || 'WhatsApp') || 'WhatsApp', contact: stripDeviceSuffix(m?.[1] || '') };
  }
  // 4. Leitura/visualização do ecrã atual
  else if (
    /(?:lei[ae]|ler|v[eê]|vej[ae]|olh[ae]|identifi(?:que|ca)|mostr[ae])\s+(?:o\s+que\s+(?:est[aá]|tem|aparece|aparecendo)\s+)?(?:escrito\s+|aberto\s+|exibido\s+)?(?:agora\s+)?(?:na\s+|a\s+|minha\s+|no\s+|o\s+)?(?:tela|ecr[aã]|celular|aparelho)/i.test(clean) ||
    /(?:o\s+que)\s+(?:est[aá]|tem|aparece|aparecendo)\s+(?:aberto|exibido|escrito|agora)?\s*(?:agora)?\s*(?:na\s+|no\s+|em\s+)?(?:tela|ecr[aã]|celular|aparelho)?/i.test(clean) ||
    /^qual\s+(?:app|aplicativo)\s+est[aá]\s+aberto/i.test(clean)
  ) {
    action = 'read_screen';
  }
  // 5. Abertura direta de aplicação
  else if (
    /^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?([^,]+)$/i.test(clean) &&
    !/\s+e\s+|aba\s+|painel|mem[oó]ria|configura|documento|arquivo|pdf|conversa|contato|mensagem|chat|primeiro|primeira|grupo|perfil|c[aâ]mera/i.test(clean)
  ) {
    const m = clean.match(/^(?:abr[aei]|abrir|inici[ae])\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:app\s+|aplicativo\s+)?(.+)$/i);
    const appName = stripDeviceSuffix(m?.[1] || '').replace(/^(?:o|a|meu|minha)\s+/i, '').trim();
    action = 'open_app';
    payload = { app: appName };
  }
  // 6. Ações globais de navegação
  else if (/^(?:volt[ae]|voltar)(?:\s+tela)?$/i.test(clean)) {
    action = 'global';
    payload = { key: 'back' };
  } else if (/^(?:ir\s+para\s+(?:a\s+)?)?(?:tela\s+inicial|home|in[ií]cio)$/i.test(clean)) {
    action = 'global';
    payload = { key: 'home' };
  } else if (/^(?:abrir\s+)?(?:apps\s+recentes|recentes|multitarefa)$/i.test(clean)) {
    action = 'global';
    payload = { key: 'recents' };
  } else if (/^(?:abrir\s+|abaix[ae]\s+)?notifica[cç][oõ]es$/i.test(clean)) {
    action = 'global';
    payload = { key: 'notifications' };
  }
  // 7. Rolagem
  else if (/^(?:rol[ae]|desliz[ae]|arrast[ae]|sub[ae]|desc[ae])(?:\s+a\s+tela)?(?:\s+para)?(?:\s+(baixo|cima|esquerda|direita))?/i.test(clean)) {
    const m = clean.match(/^(?:rol[ae]|desliz[ae]|arrast[ae]|sub[ae]|desc[ae])(?:\s+a\s+tela)?(?:\s+para)?(?:\s+(baixo|cima|esquerda|direita))?/i);
    let dir = (m?.[1] || '').toLowerCase();
    if (!dir) dir = /^sub/i.test(clean) ? 'up' : 'down';
    const mapDir: Record<string, string> = { baixo: 'down', cima: 'up', esquerda: 'left', direita: 'right', down: 'down', up: 'up', left: 'left', right: 'right' };
    action = 'scroll';
    payload = { direction: mapDir[dir] || 'down' };
  }
  // 8. Digitação / pesquisa na tela atual
  else if (/^(?:digit[ae]|escrev[ae]|preench[ae]|pesquis[ae]|busc[ae])(?:\s+por)?\s+(.+)/i.test(clean)) {
    const m = clean.match(/^(?:digit[ae]|escrev[ae]|preench[ae]|pesquis[ae]|busc[ae])(?:\s+por)?\s+(.+)/i);
    action = 'type_and_search';
    payload = { text: stripDeviceSuffix(m?.[1] || '') };
  }
  // 9. Clique por texto
  else if (/^(?:cliqu[ae]|toc[ae]|apert[ae]|pression[ae]|selecion[ae])\s+(?:em\s+|no\s+|na\s+)?(.+)/i.test(clean)) {
    const m = clean.match(/^(?:cliqu[ae]|toc[ae]|apert[ae]|pression[ae]|selecion[ae])\s+(?:em\s+|no\s+|na\s+)?(.+)/i);
    const label = stripDeviceSuffix(m?.[1] || '');
    if (/^(?:aba|painel|mem[oó]ria|configura[cç][oõ]es|conex[oõ]es)/i.test(label)) return null;
    action = 'click_text';
    payload = { text: label };
  }

  if (!action) return null;

  const requestId = `ui_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  // Execução composta: Abrir + Pesquisar/Digitar (evita tela "Pesquisa Live" do Google)
  if (action === 'open_and_search') {
    const isGoogle = /^(?:google|navegador)$/i.test(payload.app || '');
    const step1 = await dispatchUiWithContract(target, requestId, 'open_and_search', { app: payload.app, text: payload.text }, 6000);

    if (isGoogle) {
      await new Promise((r) => setTimeout(r, 1200));
      const checkScreen = await dispatchUiWithContract(target, `ui_${Date.now()}_chk`, 'read_screen', {}, 3500);
      if (checkScreen.ok && /Pesquisa Live|Diga algo para pesquisar/i.test(checkScreen.output)) {
        await dispatchUiWithContract(target, `ui_${Date.now()}_chr`, 'open_app', { app: 'Chrome' }, 5000);
        await new Promise((r) => setTimeout(r, 1500));
        const chromeType = await dispatchUiWithContract(target, `ui_${Date.now()}_ct`, 'type_and_search', { text: payload.text }, 5000);
        return {
          handled: true,
          response: chromeType.ok
            ? `Abri o Google no Chrome e pesquisei por "${payload.text}".`
            : `Abri o Chrome, mas o campo de pesquisa não respondeu (${chromeType.output}).`
        };
      }
    }

    if (step1.ok) {
      return { handled: true, response: step1.output };
    }

    const fallbackApp = isGoogle ? 'Chrome' : payload.app;
    const fallbackOpen = await dispatchUiWithContract(target, `ui_${Date.now()}_o`, 'open_app', { app: fallbackApp }, 5000);
    if (!fallbackOpen.ok) return { handled: true, response: fallbackOpen.output };
    await new Promise((r) => setTimeout(r, 1600));
    const step2 = await dispatchUiWithContract(target, `ui_${Date.now()}_t`, 'type_and_search', { text: payload.text }, 5000);
    return {
      handled: true,
      response: step2.ok
        ? `Abri ${fallbackApp} e pesquisei por "${payload.text}".`
        : `Abri ${fallbackApp}, mas o campo de pesquisa não respondeu (${step2.output}).`
    };
  }

  // Execução composta: Abrir + Ler ecrã (ou primeiro contacto)
  if (action === 'open_and_read') {
    const step1 = await dispatchUiWithContract(target, requestId, 'open_app', { app: payload.app }, 5000);
    if (!step1.ok) return { handled: true, response: step1.output };
    await new Promise((r) => setTimeout(r, 1700));
    const wantsFirstContact = /primeiro|primeira|1[ºªo]/i.test(payload.detail || '');
    if (wantsFirstContact) {
      await dispatchUiWithContract(target, `ui_${Date.now()}_tap`, 'tap_percent', { xPct: 45, yPct: 38 }, 3500);
      await new Promise((r) => setTimeout(r, 900));
    }
    const step2 = await dispatchUiWithContract(target, `ui_${Date.now()}_rd`, 'read_screen', {}, 5000);
    if (!step2.ok) {
      return { handled: true, response: `Abri ${payload.app}, mas o ecrã não devolveu texto legível (${step2.output}).` };
    }
    return {
      handled: true,
      response: `Abri ${payload.app}. Na tela de ${target.label} está exibido: ${step2.output.slice(0, 650)}`
    };
  }

  // Execução composta: Abrir contato/conversa específica no WhatsApp
  if (action === 'open_chat') {
    const step1 = await dispatchUiWithContract(target, requestId, 'open_app', { app: payload.app }, 5000);
    if (!step1.ok) return { handled: true, response: step1.output };
    await new Promise((r) => setTimeout(r, 1600));

    const rawContact = String(payload.contact || '').trim();
    const isFirst = /^(?:primeiro|primeira|1[ºªo])\s+(?:contato|conversa|chat)$/i.test(rawContact);

    if (isFirst) {
      await dispatchUiWithContract(target, `ui_${Date.now()}_tap`, 'tap_percent', { xPct: 45, yPct: 38 }, 4500);
      await new Promise((r) => setTimeout(r, 900));
      const stepRd = await dispatchUiWithContract(target, `ui_${Date.now()}_rd`, 'read_screen', {}, 4000);
      return {
        handled: true,
        response: stepRd.ok
          ? `Abri ${payload.app} na primeira conversa. Conteúdo visível: ${stepRd.output.slice(0, 550)}`
          : `Abri ${payload.app} na primeira conversa.`
      };
    }

    const resolved = await resolveContactOnPhone(rawContact);
    let clicked = false;
    for (const term of resolved.searchTerms) {
      const tryClick = await dispatchUiWithContract(target, `ui_${Date.now()}_clk`, 'click_text', { text: term }, 3500);
      if (tryClick.ok && !/não encontrei/i.test(tryClick.output)) {
        clicked = true;
        break;
      }
    }

    if (!clicked) {
      const searchTerm = resolved.searchTerms[0] || rawContact;
      const searched = await dispatchUiWithContract(target, `ui_${Date.now()}_srch`, 'type_and_search', { text: searchTerm }, 4500);
      if (searched.ok) {
        await new Promise((r) => setTimeout(r, 1100));
        const clickResult = await dispatchUiWithContract(target, `ui_${Date.now()}_clk2`, 'click_text', { text: searchTerm }, 3500);
        if (!clickResult.ok || /não encontrei/i.test(clickResult.output)) {
          await dispatchUiWithContract(target, `ui_${Date.now()}_res`, 'tap_percent', { xPct: 45, yPct: 37 }, 3500);
        }
        clicked = true;
      }
    }

    if (!clicked) {
      return { handled: true, response: `Abri ${payload.app}, mas não encontrei o contato '${resolved.label}' visível na lista.` };
    }

    await new Promise((r) => setTimeout(r, 900));
    const step3 = await dispatchUiWithContract(target, `ui_${Date.now()}_rd`, 'read_screen', {}, 4000);
    return {
      handled: true,
      response: step3.ok
        ? `Abri a conversa com ${resolved.label} no ${payload.app}. Conteúdo visível: ${step3.output.slice(0, 550)}`
        : `Abri a conversa com ${resolved.label} no ${payload.app}.`
    };
  }

  const res = await dispatchUiWithContract(target, requestId, action, payload, 5000);
  if (!res.ok && action === 'type_and_search' && payload.text) {
    const webFallback = await dispatchUiWithContract(
      target,
      `ui_${Date.now()}_ws`,
      'open_and_search',
      { app: 'Chrome', text: payload.text },
      6000
    );
    if (webFallback.ok) {
      return { handled: true, response: webFallback.output };
    }
  }
  if (!res.ok) {
    return { handled: true, response: res.output };
  }
  if (action === 'read_screen') {
    return { handled: true, response: `Na tela de ${target.label} está exibido: ${res.output.slice(0, 650)}` };
  }
  return { handled: true, response: res.output };
}

export async function executeDeviceUiAction(
  targetDevice: string,
  action: string,
  payload: Record<string, any> = {}
): Promise<{ ok: boolean; deviceLabel: string; output: string }> {
  const target = await resolveDeviceByPromptOrId(targetDevice || 'galaxy_s25', 'galaxy_s25');
  const requestId = `ui_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const res = await dispatchUiWithContract(target, requestId, action, payload, 5500);
  return {
    ok: res.ok,
    deviceLabel: target.label,
    output: res.output
  };
}
