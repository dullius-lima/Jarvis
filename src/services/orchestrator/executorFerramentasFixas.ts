import { runPreToolUseHooks, runPostToolUseHooks } from './toolHooksMiddleware.js';
// src/services/orchestrator/executorFerramentasFixas.ts
import { pool } from '../../config/database.js';
import { searchVectorDocuments, ingestDocumentToRag } from '../ragService.js';
import { executeProtocolOrIntegration } from '../integrationAndProtocolService.js';
import { obterTokenAcessoGoogle, obterConfiguracaoConector } from '../integrationService.js';
import { executeSshCommand, readRemoteFileViaSshToRag } from '../sshService.js';
import { SupportedProtocolOrPlatform, sanitizeToolName } from './brainConfigAndUtils.js';
import { saveToDatabase } from './catalogAndDatabase.js';
import { normalizarTexto } from './motorInferencaLLM.js';
import { executarConectorApiUniversal } from './executorConectorApi.js';

/**
 * Despachante Universal do Home Assistant (Zero Hardcode)
 * Suporta leitura completa de sensores (/api/states) e execução de qualquer
 * domínio/serviço (climate, switch, light, vacuum, cover, homeassistant) com 1 ou mais entity_ids.
 */
async function despacharHomeAssistantUniversal(
  chaveLimpa: string,
  args: Record<string, any>,
  userPrompt: string,
  baseUrl: string,
  headers: Record<string, string>,
  endpointConfigurado: string,
  httpMethodConfigurado = ''
): Promise<any> {
  const promptNorm = normalizarTexto(userPrompt);
  const serviceDataBruto =
    args?.service_data && typeof args.service_data === 'object' ? args.service_data : {};
  const payloadUnificado: Record<string, any> = { ...args, ...serviceDataBruto };

  const ehToolAcao = /(acionar|control|disparar|comando|toggle|turn_on|turn_off)/i.test(chaveLimpa);
  const ehToolLeitura =
    !ehToolAcao && (
      /(detector|sensor|estado|state|leitura|ler_|consultar|listar|status)/i.test(chaveLimpa) ||
      String(httpMethodConfigurado || '').toUpperCase() === 'GET' ||
      /\/api\/states\/?$/i.test(String(endpointConfigurado || '').trim())
    );

  // 1. SOMENTE LEITURA (GET /api/states — nunca cai no fluxo de mutacao)
  if (ehToolLeitura) {
    const respEstados = await fetch(`${baseUrl}/api/states`, { method: 'GET', headers, signal: AbortSignal.timeout(10000) });
    if (!respEstados.ok) {
      return { status: 'error', mode: 'read_only', http_status: respEstados.status, message: `Falha HTTP ${respEstados.status} em /api/states` };
    }
    const todosEstados: any[] = await respEstados.json().catch(() => []);
    if (!Array.isArray(todosEstados)) {
      return { status: 'error', mode: 'read_only', message: 'Resposta invalida do Home Assistant em /api/states' };
    }
    const compactar = (st: any) => {
      const a = st.attributes || {};
      const o: Record<string, any> = { entity_id: st.entity_id, name: a.friendly_name || st.entity_id, state: st.state, last_changed: st.last_changed };
      if (a.current_temperature !== undefined) o.current_temperature = a.current_temperature;
      if (a.temperature !== undefined) o.target_temperature = a.temperature;
      if (a.hvac_mode !== undefined) o.hvac_mode = a.hvac_mode;
      if (a.fan_mode !== undefined) o.fan_mode = a.fan_mode;
      if (a.swing_mode !== undefined) o.swing_mode = a.swing_mode;
      if (a.preset_mode !== undefined) o.preset_mode = a.preset_mode;
      if (a.current_humidity !== undefined || a.humidity !== undefined) o.humidity = a.current_humidity ?? a.humidity;
      if (a.unit_of_measurement !== undefined) o.unit = a.unit_of_measurement;
      return o;
    };

    const rawIds = payloadUnificado.entity_id || payloadUnificado.entities;
    let idsReq: string[] = [];
    if (Array.isArray(rawIds)) idsReq = rawIds.map((e) => String(e).trim()).filter(Boolean);
    else if (typeof rawIds === 'string' && rawIds.includes('.')) idsReq = rawIds.split(',').map((e) => e.trim()).filter(Boolean);

    if (idsReq.length > 0) {
      const byId = new Map<string, any>(todosEstados.map((st) => [String(st.entity_id || '').toLowerCase(), st]));
      const devices: any[] = [];
      const not_found: string[] = [];
      for (const id of idsReq) {
        const hit = byId.get(id.toLowerCase());
        if (hit) devices.push(compactar(hit));
        else not_found.push(id);
      }
      return { status: 'success', mode: 'read_only', http_method: 'GET', count: devices.length, devices, not_found };
    }

    const domainFilter = String(payloadUnificado.domain_filter || payloadUnificado.domain || '').toLowerCase().trim();
    const filtroTexto = normalizarTexto(String(payloadUnificado.query || payloadUnificado.device || (typeof rawIds === 'string' ? rawIds : '') || ''));
    let dispositivos = todosEstados
      .filter((st) => {
        const eid = String(st.entity_id || '');
        if (domainFilter) return eid.toLowerCase().startsWith(`${domainFilter}.`);
        return /^(climate|light|switch|fan|cover|remote|media_player|sensor|binary_sensor|vacuum|person|device_tracker)\./.test(eid);
      })
      .map(compactar);

    if (filtroTexto.length >= 2) {
      dispositivos = dispositivos.filter((d) => normalizarTexto(d.entity_id).includes(filtroTexto) || normalizarTexto(d.name).includes(filtroTexto));
      return { status: 'success', mode: 'read_only', http_method: 'GET', filter: filtroTexto, domain_filter: domainFilter || null, count: dispositivos.length, devices: dispositivos };
    }
    return { status: 'success', mode: 'read_only', http_method: 'GET', total_devices: dispositivos.length, devices: dispositivos };
  }

  // 2. EXTRACAO DE ENTIDADES ALVO (SOMENTE ACIONAMENTO)
  let entidadesAlvo: string[] = [];
  const rawEntity = payloadUnificado.entity_id || payloadUnificado.entities || payloadUnificado.target;
  if (Array.isArray(rawEntity)) entidadesAlvo = rawEntity.map((e) => String(e).trim()).filter(Boolean);
  else if (typeof rawEntity === 'string' && rawEntity.trim().length > 0) entidadesAlvo = rawEntity.split(',').map((e) => e.trim()).filter(Boolean);

  if (entidadesAlvo.length === 0) {
    try {
      const respEstados = await fetch(`${baseUrl}/api/states`, { method: 'GET', headers, signal: AbortSignal.timeout(8000) });
      const todosEstados: any[] = await respEstados.json().catch(() => []);
      if (Array.isArray(todosEstados)) {
        entidadesAlvo = todosEstados
          .filter((st) => {
            const eid = String(st.entity_id || '');
            if (!/^(climate|light|switch|fan|cover|vacuum)\./.test(eid)) return false;
            const idNorm = normalizarTexto(eid);
            const nomeNorm = normalizarTexto(st.attributes?.friendly_name || '');
            return (nomeNorm.length >= 4 && promptNorm.includes(nomeNorm)) || (idNorm.length >= 4 && promptNorm.includes(idNorm));
          })
          .map((c) => c.entity_id);
      }
    } catch {}
  }

  if (entidadesAlvo.length === 0) {
    return { status: 'error', message: 'Nenhuma entidade acionavel do Home Assistant identificada.' };
  }

  // 2B. Validacao real das entidades no HA (evita falso HTTP 200 para IDs inexistentes ou unavailable)
  try {
    const respCheck = await fetch(`${baseUrl}/api/states`, { method: 'GET', headers, signal: AbortSignal.timeout(8000) });
    if (respCheck.ok) {
      const listaAtual: any[] = await respCheck.json().catch(() => []);
      if (Array.isArray(listaAtual) && listaAtual.length > 0) {
        const mapaAtual = new Map<string, any>(listaAtual.map((st) => [String(st.entity_id || '').toLowerCase(), st]));
        const invalidas = entidadesAlvo.filter((id) => !mapaAtual.has(id.toLowerCase()));
        if (invalidas.length > 0) {
          const sugestoes = listaAtual
            .filter((st) => /^(climate|light|switch|fan|cover|vacuum)\./.test(String(st.entity_id || '')))
            .map((st) => ({ entity_id: st.entity_id, name: st.attributes?.friendly_name || st.entity_id, state: st.state }));
          return {
            status: 'error',
            error: `Entidade(s) inexistente(s) no Home Assistant: ${invalidas.join(', ')}. Use o entity_id real da lista abaixo.`,
            invalid_entities: invalidas,
            available_devices: sugestoes.slice(0, 40)
          };
        }
        const indisponiveis = entidadesAlvo.filter((id) => String(mapaAtual.get(id.toLowerCase())?.state || '').toLowerCase() === 'unavailable');
        if (indisponiveis.length === entidadesAlvo.length) {
          return {
            status: 'error',
            error: `Dispositivo(s) offline (unavailable) no Home Assistant: ${indisponiveis.join(', ')}.`,
            unavailable_entities: indisponiveis
          };
        }
      }
    }
  } catch {}

  // 3. RESOLUCAO DINAMICA DE DOMINIO E SERVICO
  const primeiraEntidade = entidadesAlvo[0] || '';
  const dominioDaEntidade = primeiraEntidade.includes('.') ? primeiraEntidade.split('.')[0] : 'homeassistant';
  let domain = String(payloadUnificado.domain || '').toLowerCase().trim();
  let service = String(payloadUnificado.service || payloadUnificado.action || '').toLowerCase().trim();
  if (service.includes('.')) {
    const partes = service.split('.');
    domain = domain || partes[0];
    service = partes[1];
  }

  const temTemp = payloadUnificado.temperature !== undefined && payloadUnificado.temperature !== null;
  const temHvac = Boolean(payloadUnificado.hvac_mode);
  const temFan = Boolean(payloadUnificado.fan_mode);
  const temSwing = Boolean(payloadUnificado.swing_mode);
  const temPreset = Boolean(payloadUnificado.preset_mode);
  const temHumidity = payloadUnificado.humidity !== undefined && payloadUnificado.humidity !== null;

  if (!domain) {
    if (temTemp || temHvac || temFan || temSwing || temPreset || temHumidity || dominioDaEntidade === 'climate') domain = 'climate';
    else if (entidadesAlvo.length > 1) domain = 'homeassistant';
    else domain = dominioDaEntidade || 'homeassistant';
  }

  if (!service || service === 'execute') {
    const querDesligar = /\b(desligar|desligue|apagar|apague|fechar|turn_off)\b/i.test(promptNorm);
    const querLigar = /\b(ligar|ligue|acender|acenda|abrir|turn_on)\b/i.test(promptNorm);
    if (domain === 'climate') {
      if (temTemp) service = 'set_temperature';
      else if (temHvac) service = 'set_hvac_mode';
      else if (temFan) service = 'set_fan_mode';
      else if (temSwing) service = 'set_swing_mode';
      else if (temPreset) service = 'set_preset_mode';
      else if (temHumidity) service = 'set_humidity';
      else if (querDesligar && !querLigar) service = 'turn_off';
      else if (querLigar && !querDesligar) service = 'turn_on';
      else return { status: 'error', message: 'Parametro "service" obrigatorio quando o comando e ambiguo.' };
    } else if (querDesligar && querLigar) {
      return { status: 'error', message: 'Parametro "service" obrigatorio (turn_on ou turn_off) para evitar acionamento ambiguo.' };
    } else if (querDesligar) {
      service = 'turn_off';
    } else if (querLigar) {
      service = 'turn_on';
    } else if (String(endpointConfigurado).endsWith('/toggle')) {
      service = 'toggle';
    } else {
      return { status: 'error', message: 'Parametro "service" nao informado (use turn_on, turn_off ou toggle).' };
    }
  }

  // 4. Montagem do Corpo da Requisição
  const corpoServico: Record<string, any> = {};
  if (entidadesAlvo.length === 1) {
    corpoServico.entity_id = entidadesAlvo[0];
  } else if (entidadesAlvo.length > 1) {
    corpoServico.entity_id = entidadesAlvo;
  }

  const camposReservados = new Set([
    'domain',
    'service',
    'action',
    'service_data',
    'entity_id',
    'entities',
    'target',
    'query',
    'symbol',
    'task_details',
    'input',
    'endpoint',
    'method',
    'auth_token'
  ]);

  for (const [k, v] of Object.entries(payloadUnificado)) {
    if (!camposReservados.has(k) && v !== undefined && v !== null && v !== '') {
      corpoServico[k] = k === 'temperature' || k === 'humidity' ? Number(v) : v;
    }
  }

  const resultadosDisparo: any[] = [];

  if (domain === 'climate' && service === 'set_temperature') {
    const extrasClima: Array<[string, string]> = [
      ['fan_mode', 'set_fan_mode'],
      ['swing_mode', 'set_swing_mode'],
      ['preset_mode', 'set_preset_mode']
    ];
    for (const [campo, srvExtra] of extrasClima) {
      if (corpoServico[campo] !== undefined) {
        await fetch(`${baseUrl}/api/services/climate/${srvExtra}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ entity_id: corpoServico.entity_id, [campo]: corpoServico[campo] }),
          signal: AbortSignal.timeout(8000)
        }).catch(() => {});
        delete corpoServico[campo];
      }
    }
  }

  const urlServico = `${baseUrl}/api/services/${domain}/${service}`;
  const execRes = await fetch(urlServico, {
    method: 'POST',
    headers,
    body: JSON.stringify(corpoServico),
    signal: AbortSignal.timeout(10000)
  });

  const respostaTexto = await execRes.text();
  let dadosRetorno: any;
  try {
    dadosRetorno = JSON.parse(respostaTexto);
  } catch {
    dadosRetorno = { raw: respostaTexto };
  }

  resultadosDisparo.push({
    url: urlServico,
    http_status: execRes.status,
    ok: execRes.ok,
    payload_sent: corpoServico,
    response: dadosRetorno
  });

  return {
    status: execRes.ok ? 'executed' : 'error',
    domain,
    service,
    entities: entidadesAlvo,
    details: resultadosDisparo
  };
}

async function _executarFerramentaVinculadaCore(
  toolKey: string,
  args: Record<string, any>,
  userPrompt: string,
  connectorsMap: Map<string, any>,
  serverBaseUrl: string
): Promise<any> {
  const chaveLimpa = sanitizeToolName(toolKey);
  const valorConsulta = String(
    args?.query || args?.symbol || args?.task_details || args?.input || userPrompt
  ).trim();
  const promptNormalizado = normalizarTexto(userPrompt);

    // 0. EXCLUSÃO COMPLETA DE CONTATO (PostgreSQL + RAG)
  if (chaveLimpa === 'excluir_contato_completo') {
    const alvoDel = normalizarTexto(String(args?.nome || args?.contato || args?.query || valorConsulta || ''));
    const foneDel = String(args?.telefone || args?.number || '').replace(/\D/g, '');
    if (!alvoDel && !foneDel) {
      return { status: 'error', message: 'Informe o nome ou telefone do contato para excluir.' };
    }
    const tr = "translate(LOWER(nome),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc')";
    const delRes = await pool.query(
      `DELETE FROM contatos_agenda WHERE ($1 <> '' AND (${tr} = $1 OR ${tr} LIKE '%' || $1 || '%')) OR ($2 <> '' AND telefone LIKE '%' || $2 || '%') RETURNING nome, telefone;`,
      [alvoDel, foneDel]
    ).catch(() => ({ rows: [] as any[] }));
    for (const r of delRes.rows) {
      await pool.query(`DELETE FROM vector_documents WHERE category = 'contatos' AND (content LIKE '%' || $1 || '%' OR LOWER(title) LIKE '%' || LOWER($2) || '%');`, [r.telefone, r.nome]).catch(() => {});
    }
    return delRes.rows.length > 0
      ? { status: 'success', deleted: delRes.rows, message: `Contato(s) removido(s): ${delRes.rows.map((r: any) => r.nome).join(', ')}.` }
      : { status: 'not_found', message: `Nenhum contato encontrado para "${alvoDel || foneDel}".` };
  }

  // 1. GESTÃO E CONSULTA DIRETA DE CONTATOS (AGENDA)
  const ehConsultaContato =
    chaveLimpa === 'consultar_contato' ||
    chaveLimpa === 'buscar_contato' ||
    chaveLimpa === 'obter_contato' ||
    chaveLimpa === 'agenda_de_contatos' ||
    chaveLimpa === 'agenda_contatos';

  if (ehConsultaContato) {
    let termoBusca = normalizarTexto(
      String(args?.nome || args?.contato || args?.target || valorConsulta || userPrompt || '')
    );
    if (/\b(meu numero|meu telefone|para mim|pra mim|meu zap|meu whatsapp|matheus)\b/i.test(termoBusca) || /\b(meu numero|meu telefone|para mim|pra mim|meu zap|meu whatsapp)\b/i.test(promptNormalizado)) {
      termoBusca = "matheus";
    } else if (/\b(amor|esposa|estefana|ester|este)\b/i.test(termoBusca) || /\b(amor|esposa|estefana|ester)\b/i.test(promptNormalizado)) {
      termoBusca = "amor";
    } else if (/\b(mae|minha mae)\b/i.test(termoBusca) || /\b(mae|minha mae)\b/i.test(promptNormalizado)) {
      termoBusca = "mae";
    }
    try {
      const res = await pool.query(
        `SELECT nome, telefone, apelidos 
         FROM contatos_agenda 
         WHERE LOWER(nome) = LOWER($1) 
            OR $1 = ANY(apelidos) 
            OR LOWER(nome) LIKE '%' || LOWER($1) || '%' 
         LIMIT 1;`,
        [termoBusca]
      );

      if (res.rows.length > 0) {
        const c = res.rows[0];
        return {
          status: 'success',
          encontrado: true,
          contato: c.nome,
          telefone: c.telefone,
          number: c.telefone,
          recipientId: c.telefone
        };
      }

      // Fallback: consulta na tabela dynamic_collections caso tenha sido salvo por lá
      const resDyn = await pool.query(
        `SELECT document_data FROM dynamic_collections 
         WHERE collection_name = 'contatos_agenda' 
           AND (LOWER(document_data->>'nome') LIKE '%' || LOWER($1) || '%' 
                OR LOWER(document_data->>'contato') LIKE '%' || LOWER($1) || '%')
         LIMIT 1;`,
        [termoBusca]
      );

      if (resDyn.rows.length > 0) {
        const doc = resDyn.rows[0].document_data;
        const tel = doc.telefone || doc.number || doc.phone;
        return {
          status: 'success',
          encontrado: true,
          contato: doc.nome || termoBusca,
          telefone: tel,
          number: tel,
          recipientId: tel
        };
      }

      return {
        status: 'not_found',
        encontrado: false,
        mensagem: `Contato '${termoBusca}' não localizado na agenda.`
      };
    } catch (err: any) {
      return { status: 'error', message: err.message };
    }
  }

  // 2. BANCO DE DADOS DINÂMICO (GRAVAÇÃO DEDICADA EM contatos_agenda E dynamic_collections)
  if (chaveLimpa === 'salvar_contato_agenda' || chaveLimpa === 'save_to_database' || chaveLimpa === 'dynamicdatabasetool') {
    const dados = args?.documentData || args;
    const textoBrutoContato = String(dados?.task_details || dados?.query || userPrompt || '');
    const foneExtraidoTexto = (textoBrutoContato.match(/(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?\d{4,5}[-\s]?\d{4}/)?.[0] || '').replace(/\D/g, '');
    const nomeExtraidoTexto = textoBrutoContato
      .replace(/(?:jarvis|salve|cadastre|adicione|registre|inserir|contato|numero|telefone|com|o|a|do|da|de|na|agenda|por favor)/gi, ' ')
      .replace(/\d+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const nomeIdentificado = dados?.nome || dados?.contato || dados?.name || nomeExtraidoTexto;
    const foneIdentificado = dados?.telefone || dados?.number || dados?.phone || foneExtraidoTexto;

    if (foneIdentificado || args?.collectionName === 'contatos_agenda') {
      try {
        const nomeNorm = normalizarTexto(String(nomeIdentificado || ''));
        const foneLimpo = String(foneIdentificado || '').replace(/\D/g, '');
        let foneFinal = foneLimpo;

        if (foneFinal.length === 8 || foneFinal.length === 9) {
          foneFinal = `5567${foneFinal.length === 8 ? '9' + foneFinal : foneFinal}`;
        } else if (foneFinal.length === 10 || foneFinal.length === 11) {
          foneFinal = `55${foneFinal}`;
        } else if (!foneFinal.startsWith('55') && foneFinal.length > 0) {
          foneFinal = `55${foneFinal}`;
        }

        if (nomeNorm && foneFinal) {
          const rotuloOriginal = String(nomeIdentificado || nomeNorm).trim();
          await pool.query(
            `INSERT INTO contatos_agenda (nome, telefone, apelidos)
             VALUES ($1, $2, ARRAY[$3])
             ON CONFLICT (nome) DO UPDATE 
             SET telefone = EXCLUDED.telefone, atualizado_em = NOW();`,
            [nomeNorm, foneFinal, rotuloOriginal]
          );
          await pool.query(
            `DELETE FROM vector_documents WHERE category = 'contatos' AND (LOWER(title) = LOWER($1) OR content LIKE '%' || $2 || '%');`,
            ['Contato: ' + rotuloOriginal, foneFinal]
          ).catch(() => {});
          await ingestDocumentToRag('Nome: ' + rotuloOriginal + ' | Telefone: ' + foneFinal + ' | Apelidos: ' + nomeNorm, { title: 'Contato: ' + rotuloOriginal, category: 'contatos', origem: 'agenda_sync' }).catch(() => {});
        }
      } catch (e: any) {
        console.warn('⚠️ [Agenda] Falha ao espelhar em contatos_agenda:', e?.message);
      }
    }

    return await saveToDatabase({
      collectionName: sanitizeToolName(args?.collectionName || 'contatos_agenda'),
      documentData:
        typeof args?.documentData === 'object'
          ? args.documentData
          : { query: valorConsulta, raw: args },
      decisionReasoning: args?.decisionReasoning || 'Gravado via Tool Calling do Agente'
    });
  }

  // 3. RAG VETORIAL
  if (
    chaveLimpa === 'vector_rag' ||
    chaveLimpa === 'rag_search' ||
    chaveLimpa === 'consultar_base_rag'
  ) {
    const docs = await searchVectorDocuments(valorConsulta, 4).catch(() => []);
    return { matches: docs };
  }

  // 4. TERMINAL SSH
  if (
    chaveLimpa === 'execute_ssh_command' ||
    chaveLimpa === 'ssh_terminal' ||
    chaveLimpa === 'executar_comando_ssh'
  ) {
    if (args?.remoteFilePath) {
      return await readRemoteFileViaSshToRag({ remoteFilePath: String(args.remoteFilePath) });
    }
    return await executeSshCommand(args?.command || valorConsulta || 'uptime');
  }

  // 5. CHAMADA DIRETA UNIVERSAL GOOGLE WORKSPACE
  if (
    (chaveLimpa.includes('google') ||
      chaveLimpa.includes('gmail') ||
      chaveLimpa.includes('calendar') ||
      chaveLimpa.includes('drive')) &&
    args?.endpointPath
  ) {
    try {
      const accessToken = await obterTokenAcessoGoogle();
      const rawPath = String(args.endpointPath).trim();
      let url = rawPath.startsWith('http')
        ? rawPath
        : `https://www.googleapis.com/${rawPath.replace(/^\/+/, '')}`;

      if (args.queryParams && typeof args.queryParams === 'object') {
        const sp = new URLSearchParams();
        for (const [k, v] of Object.entries(args.queryParams)) {
          if (v !== undefined && v !== null) sp.append(k, String(v));
        }
        const qs = sp.toString();
        if (qs) url += (url.includes('?') ? '&' : '?') + qs;
      }

      const method = String(args.method || 'GET').toUpperCase();
      const bodyObj = args.bodyData || args.body;
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: bodyObj && method !== 'GET' ? JSON.stringify(bodyObj) : undefined,
        signal: AbortSignal.timeout(15000)
      });

      const txt = await res.text();
      try {
        return JSON.parse(txt);
      } catch {
        return { status: res.status, raw: txt };
      }
    } catch (err: any) {
      return { error: err.message, tool: chaveLimpa };
    }
  }

  // 6. ECOSSISTEMA NATIVO GOOGLE, BRAPI B3 E MENSAGERIA
  const ehGoogleCalendar =
    chaveLimpa.includes('calendar') ||
    (chaveLimpa.includes('agenda') && !chaveLimpa.includes('contat'));

  const ehConectorNativoIntegrado =
    chaveLimpa.includes('gmail') ||
    ehGoogleCalendar ||
    chaveLimpa.includes('drive') ||
    chaveLimpa.includes('brapi') ||
    chaveLimpa.includes('telegram') ||
    chaveLimpa.includes('whatsapp') ||
    chaveLimpa.includes('outlook');

  if (ehConectorNativoIntegrado) {
    let acaoAlvo = String(args?.action || args?.service || '').toLowerCase().trim();

    // Auto-resolução de nome de contato para número caso o WhatsApp receba texto
    if (chaveLimpa.includes('whatsapp')) {
      let dest = String(args?.to || args?.recipientId || args?.number || args?.target || '').trim();
      const apenasDigitos = dest.replace(/\D/g, '');

      if (dest && (apenasDigitos.length < 10 || !/^\d+$/.test(dest))) {
        const termoNorm = normalizarTexto(dest);
        try {
          const resCont = await pool.query(
            `SELECT telefone FROM contatos_agenda 
             WHERE translate(LOWER(nome),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') = LOWER($1) OR translate(LOWER(COALESCE(array_to_string(apelidos,' '),'')),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%' || LOWER($1) || '%' OR translate(LOWER(nome),'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%' || LOWER($1) || '%' 
             LIMIT 1;`,
            [termoNorm]
          );
          if (resCont.rows.length > 0 && resCont.rows[0].telefone) {
            const foneEncontrado = resCont.rows[0].telefone;
            args.to = foneEncontrado;
            args.recipientId = foneEncontrado;
            args.number = foneEncontrado;
          }
        } catch {}
      }
    }

    let queryGmail = args?.query || args?.busca || '';
    if (chaveLimpa.includes('gmail')) {
      if (!acaoAlvo) {
        if (/enviar|send|responder|reply/i.test(promptNormalizado) || args?.to) {
          acaoAlvo = 'send_email';
        } else if (/lixeira|trash|delete|excluir|apagar/i.test(promptNormalizado)) {
          acaoAlvo = 'trash_message';
        } else {
          acaoAlvo = 'read_inbox';
        }
      }
      if (
        !queryGmail &&
        /não lido|nao lido|unread/i.test(promptNormalizado + ' ' + String(args?.task_details || ''))
      ) {
        queryGmail = 'is:unread';
      }
    }

    if (ehGoogleCalendar && !acaoAlvo) {
      acaoAlvo = /agendar|criar|novo|schedule|create|marcar/i.test(promptNormalizado)
        ? 'create_event'
        : 'list_events';
    }

    if (chaveLimpa.includes('drive') && !acaoAlvo) {
      acaoAlvo = /upload|enviar|salvar|criar/i.test(promptNormalizado)
        ? 'upload_file'
        : 'list_files';
    }

    const payloadIntegracao = {
      ...args,
      ...(typeof args?.params === 'object' ? args.params : {}),
      ...(typeof args?.service_data === 'object' ? args.service_data : {}),
      action: acaoAlvo || 'execute',
      query: queryGmail || args?.query || (chaveLimpa.includes('gmail') ? '' : valorConsulta)
    };

    return await executeProtocolOrIntegration(chaveLimpa, {
      protocol: (chaveLimpa as SupportedProtocolOrPlatform) || 'rest_api',
      endpoint: args?.endpoint,
      method: args?.method || 'POST',
      body: payloadIntegracao,
      prompt: userPrompt
    }).catch((err: any) => ({ error: err.message, tool: chaveLimpa }));
  }

  const customConn = connectorsMap?.get(chaveLimpa);
  const cfg = customConn?.config || {};

  // 7. HOME ASSISTANT / DISPOSITIVOS IOT
  const ehDispositivoCasa =
    chaveLimpa.includes('home_assistant') ||
    chaveLimpa.includes('hass') ||
    chaveLimpa.includes('detector') ||
    chaveLimpa.includes('sensor') ||
    chaveLimpa.includes('dispositivo') ||
    chaveLimpa.includes('casa');

  if (ehDispositivoCasa) {
    const dbCfg = await obterConfiguracaoConector('home_assistant').catch(() => ({} as any));

    const endpointAlvo =
      cfg.endpoint_url ||
      customConn?.endpoint_url ||
      dbCfg.endpoint_url ||
      args?.endpoint ||
      process.env.HOME_ASSISTANT_URL ||
      'http://163.176.111.18:8123/api/states';

    const token =
      cfg.auth_token ||
      cfg.access_token ||
      cfg.api_key ||
      customConn?.auth_token ||
      dbCfg.auth_token ||
      dbCfg.api_key ||
      process.env.HOME_ASSISTANT_TOKEN ||
      process.env.HA_TOKEN ||
      args?.auth_token ||
      '';

    const baseUrl = String(endpointAlvo).split('/api')[0].replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      const cleanToken = String(token).replace(/^Bearer\s+/i, '').trim();
      headers['Authorization'] = `Bearer ${cleanToken}`;
    }

    try {
      return await despacharHomeAssistantUniversal(chaveLimpa, args || {}, userPrompt, baseUrl, headers, endpointAlvo, String(cfg.http_method || customConn?.http_method || '').toUpperCase());
    } catch (err: any) {
      return { status: 'error', message: err.message, tool: chaveLimpa };
    }
  }

  // 8. CONECTOR HTTP / REST UNIVERSAL
  return await executarConectorApiUniversal(
    customConn || chaveLimpa,
    args || {},
    userPrompt,
    serverBaseUrl
  );
}


export async function executarFerramentaVinculada(
  ...callArgs: Parameters<typeof _executarFerramentaVinculadaCore>
): Promise<any> {
  const toolKey = String(callArgs[0] || '');
  const rawArgs = (callArgs[1] && typeof callArgs[1] === 'object') ? callArgs[1] : {};
  const userPrompt = String(callArgs[2] || '');

  const pre = runPreToolUseHooks({ toolName: toolKey, args: rawArgs, userPrompt });
  if (pre.blocked) {
    return {
      status: 'blocked',
      success: false,
      blocked_by_hook: true,
      hook_rule: pre.ruleId,
      error: pre.reason,
      warning: '[PRE_TOOL_HOOK_BLOCKED] Acao bloqueada pelo middleware deterministico. Informe o motivo ao usuario e NAO afirme sucesso.'
    };
  }
  if (pre.args && callArgs.length >= 2) {
    (callArgs as any)[1] = pre.args;
  }

  const rawResult = await _executarFerramentaVinculadaCore(...callArgs);
  return runPostToolUseHooks({
    toolName: toolKey,
    args: (callArgs[1] && typeof callArgs[1] === 'object') ? callArgs[1] : {},
    result: rawResult
  });
}

export const executeBoundTool = executarFerramentaVinculada;
export default { executarFerramentaVinculada, executeBoundTool };
