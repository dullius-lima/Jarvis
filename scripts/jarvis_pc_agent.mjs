import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const SERVER_HTTP = process.env.JARVIS_SERVER_URL || 'https://163.176.111.18';
const SERVER_WS = SERVER_HTTP.replace(/^http/i, 'ws') + '/ws';
const CONFIG_PATH = path.join(os.homedir(), '.jarvis-pc-device.json');

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) => rl.question(q, (ans) => { rl.close(); r(ans.trim()); }));
}

async function runPs(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout: 15000, maxBuffer: 15 * 1024 * 1024 });
  return String(stdout || '').trim();
}

async function ensurePaired() {
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (cfg?.deviceId && cfg?.deviceToken) return cfg;
    } catch {}
  }
  console.log('\n=== PAREAMENTO DO PC WINDOWS COM O JARVIS ===');
  console.log('Abra o painel (/settings.html) -> aba Dispositivos -> + Novo Dispositivo (Tipo: PC/Windows)');
  const code = await ask('Digite o Codigo de Acesso (ex: JRV-XXXX-XXXX): ');
  const resp = await fetch(`${SERVER_HTTP}/api/v1/devices/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pairingCode: code,
      hardwareId: `win_${os.hostname()}`,
      platform: 'windows',
      deviceType: 'pc',
      modelInfo: `${os.hostname()} (${os.release()})`
    })
  });
  const data = await resp.json();
  if (!data?.success) {
    console.error('Falha no pareamento:', data?.error || 'Codigo invalido');
    process.exit(1);
  }
  const cfg = { deviceId: data.deviceId, deviceToken: data.deviceToken, customName: data.customName };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  console.log(`Pareado com sucesso: ${cfg.customName} (${cfg.deviceId})\n`);
  return cfg;
}

const BLOCKED_BINS = /(?:^|[\\/])(cmd|powershell|pwsh|wscript|cscript|mshta|regedit|reg|diskpart|format|shutdown|bcdedit|net|sc|runas|certutil|bitsadmin)(\.exe)?$/i;

function escapeSendKeys(str) {
  return String(str || '').replace(/([+^%~(){}\[\]])/g, '{$1}');
}

async function resolveWindowsFolder(aliasOrPath) {
  const raw = String(aliasOrPath || '').trim();
  const low = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!low || low === 'downloads' || low === 'download') return path.join(os.homedir(), 'Downloads');
  if (low === 'desktop' || low.includes('area de trabalho')) {
    const realDesk = await runPs("[Environment]::GetFolderPath('Desktop')").catch(() => '');
    return realDesk || path.join(os.homedir(), 'Desktop');
  }
  if (low === 'documents' || low === 'documentos') {
    const realDoc = await runPs("[Environment]::GetFolderPath('MyDocuments')").catch(() => '');
    return realDoc || path.join(os.homedir(), 'Documents');
  }
  if (low === 'pictures' || low === 'imagens') {
    const realPic = await runPs("[Environment]::GetFolderPath('MyPictures')").catch(() => '');
    return realPic || path.join(os.homedir(), 'Pictures');
  }
  if (low === 'videos') {
    const realVid = await runPs("[Environment]::GetFolderPath('MyVideos')").catch(() => '');
    return realVid || path.join(os.homedir(), 'Videos');
  }
  return fs.existsSync(raw) ? raw : path.join(os.homedir(), 'Downloads');
}

async function executePcAction(action, payload) {
  const act = String(action || '').toLowerCase();
  const val = String(payload?.app || payload?.url || payload?.text || payload?.query || payload?.path || '').trim();

  if (act === 'open_deep_link') {
    const u = val.includes('://') ? val : `https://${val}`;
    await runPs(`Start-Process '${u.replace(/'/g, "''")}'`);
    return `ACK:Link aberto no Windows: ${u}`;
  }
  if (act === 'media_control') {
    const cmd = String(payload?.command || val || 'toggle').toLowerCase();
    const vk = cmd === 'next' ? 0xB0 : cmd === 'previous' ? 0xB1 : 0xB3;
    await runPs(`Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, int f, int e);' -Name K32 -Namespace W; [W.K32]::keybd_event(${vk},0,0,0); [W.K32]::keybd_event(${vk},0,2,0)`);
    return `ACK:Mídia (${cmd}) executada no PC.`;
  }
  if (act === 'set_volume') {
    const lvl = String(payload?.level || val || 'up').toLowerCase();
    const vk = /mute|mudo/.test(lvl) ? 0xAD : /down|dimin/.test(lvl) ? 0xAE : 0xAF;
    await runPs(`Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, int f, int e);' -Name K32 -Namespace W; [W.K32]::keybd_event(${vk},0,0,0); [W.K32]::keybd_event(${vk},0,2,0)`);
    return `ACK:Volume ajustado (${lvl}) no PC.`;
  }
  if (act === 'click_text') {
    const target = val.replace(/'/g, "''");
    const out = await runPs(`
      Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
      Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int c, int i);' -Name U32 -Namespace W
      $root = [System.Windows.Automation.AutomationElement]::RootElement
      $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '${target}', [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
      $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
      if ($el -ne $null) {
        $pt = $el.GetClickablePoint()
        [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point([int]$pt.X, [int]$pt.Y)
        [W.U32]::mouse_event(2,0,0,0,0); [W.U32]::mouse_event(4,0,0,0,0)
        Write-Output "OK"
      } else { Write-Output "NOT_FOUND" }
    `);
    return out.includes('OK') ? `ACK:Cliquei em "${val}" no PC.` : `ERR:Botão "${val}" não encontrado na janela ativa do PC.`;
  }
  if (act === 'open_url') {
    const u = /^https?:\/\//i.test(val) ? val : `https://${val}`;
    await runPs(`Start-Process '${u.replace(/'/g, "''")}'`);
    return `ACK:URL aberta no navegador do Windows: ${u}`;
  }
  if (act === 'open_app') {
    const low = val.toLowerCase();
    const map = {
      whatsapp: 'whatsapp:',
      chrome: 'chrome',
      edge: 'msedge',
      calculadora: 'calc',
      bloco: 'notepad',
      explorador: 'explorer',
      pastas: 'explorer',
      downloads: path.join(os.homedir(), 'Downloads'),
      documentos: path.join(os.homedir(), 'Documents')
    };
    const target = map[low] || val;
    if (BLOCKED_BINS.test(target.trim())) return 'ERR:Ação bloqueada por política de segurança no Windows.';
    await runPs(`Start-Process '${target.replace(/'/g, "''")}'`);
    return `ACK:Aplicativo/local "${val}" aberto no Windows.`;
  }
  if (act === 'open_file') {
    if (BLOCKED_BINS.test(val.trim())) return 'ERR:Arquivo executável bloqueado por segurança.';
    await runPs(`Start-Process '${val.replace(/'/g, "''")}'`);
    return `ACK:Arquivo aberto no Windows: ${val}`;
  }
  if (act === 'open_whatsapp_chat' || act === 'open_chat') {
    const phone = String(payload?.phone || val).replace(/\D/g, '');
    if (phone.length >= 10) {
      await runPs(`Start-Process 'whatsapp://send?phone=${phone}'`);
      return `ACK:Conversa aberta no WhatsApp do Windows para ${payload?.contact || phone}.`;
    }
    await runPs(`Start-Process 'whatsapp:'`);
    return 'ACK:WhatsApp aberto no Windows.';
  }
  if (act === 'set_alarm' || act === 'set_timer') {
    await runPs(`Start-Process 'ms-clock:'`);
    return 'ACK:Aplicativo Relógio aberto no Windows para ajustar alarme/timer.';
  }
  if (act === 'search_files') {
    const out = await runPs(`
      $roots = @("$env:USERPROFILE\\Desktop", "$env:USERPROFILE\\Documents", "$env:USERPROFILE\\Downloads")
      Get-ChildItem -Path $roots -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like '*${val.replace(/'/g, "''")}*' } |
        Select-Object -First 8 -ExpandProperty FullName
    `);
    return out ? `TEXT:Arquivos encontrados no PC:\n${out}` : `TEXT:Nenhum arquivo encontrado com "${val}".`;
  }
  if (act === 'organize_folder') {
    const folder = await resolveWindowsFolder(val);
    const summary = await runPs(`
      $dir = '${folder.replace(/'/g, "''")}'
      $rules = @{
        'Documentos' = @('.pdf','.doc','.docx','.txt','.odt','.rtf','.ppt','.pptx');
      'Planilhas' = @('.xlsx','.xls','.csv','.ods');
      'Audios' = @('.mp3','.wav','.m4a','.ogg','.flac');
      'Codigo' = @('.js','.ts','.py','.json','.xml','.sql','.html','.css','.md');
        'Imagens'    = @('.jpg','.jpeg','.png','.gif','.webp','.svg');
        'Videos'     = @('.mp4','.mkv','.avi','.mov');
        'Instaladores' = @('.exe','.msi','.zip','.rar','.7z')
      }
      $moved = 0
      Get-ChildItem -Path $dir -File | Where-Object { $_.Extension.ToLower() -notin @('.lnk','.url','.ini') } | ForEach-Object {
        $ext = $_.Extension.ToLower()
        foreach ($k in $rules.Keys) {
          if ($rules[$k] -contains $ext) {
            $dest = Join-Path $dir $k
            if (!(Test-Path $dest)) { New-Item -ItemType Directory -Path $dest | Out-Null }
            Move-Item -Path $_.FullName -Destination (Join-Path $dest $_.Name) -Force
            $moved++
            break
          }
        }
      }
      Write-Output "Organizados $moved arquivos em $dir"
    `);
    return `ACK:${summary}`;
  }
  if (act === 'read_screen') {
    const titles = await runPs(`Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 12 -ExpandProperty MainWindowTitle`);
    return titles ? `TEXT:Janelas abertas no PC Windows:\n${titles}` : 'TEXT:Nenhuma janela ativa detectada.';
  }
  if (act === 'tap_percent') {
    const xPct = Number(payload?.xPct ?? 50), yPct = Number(payload?.yPct ?? 50);
    await runPs(`
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int c, int i);' -Name U32 -Namespace W
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $x = [int]($b.Width * (${xPct} / 100.0))
      $y = [int]($b.Height * (${yPct} / 100.0))
      [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($x, $y)
      [W.U32]::mouse_event(2,0,0,0,0); [W.U32]::mouse_event(4,0,0,0,0)
    `);
    return `ACK:Clique executado no PC em ${xPct}%, ${yPct}%.`;
  }
  if (act === 'type_text' || act === 'type_and_search') {
    const enter = act === 'type_and_search' ? '{ENTER}' : '';
    await runPs(`
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.SendKeys]::SendWait('${escapeSendKeys(val).replace(/'/g, "''")}${enter}')
    `);
    return `ACK:Texto digitado no PC Windows.`;
  }
  if (act === 'scroll') {
    const delta = payload?.direction === 'up' ? 360 : -360;
    await runPs(`
      Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int c, int i);' -Name U32 -Namespace W
      [W.U32]::mouse_event(2048,0,0,${delta},0)
    `);
    return `ACK:Rolagem executada no PC.`;
  }
  if (act === 'global') {
    const k = payload?.key === 'home' ? '^{ESC}' : payload?.key === 'recents' ? '%{TAB}' : '%{LEFT}';
    await runPs(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${k}')`);
    return `ACK:Atalho global executado no PC.`;
  }
  return `ACK:Comando ${act} recebido no PC.`;
}

async function captureScreenJpeg() {
  const b64 = await runPs(`
    Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    [Convert]::ToBase64String($ms.ToArray())
  `);
  return b64 ? `data:image/jpeg;base64,${b64}` : null;
}


async function getWindowsLocation() {
  try {
    const out = await runPs(`
      Add-Type -AssemblyName System.Device
      $w = New-Object System.Device.Location.GeoCoordinateWatcher
      $w.Start()
      for ($i=0; $i -lt 12; $i++) {
        if (-not $w.Position.Location.IsUnknown) { break }
        Start-Sleep -Milliseconds 350
      }
      $loc = $w.Position.Location
      $w.Stop()
      if (-not $loc.IsUnknown) {
        Write-Output "$($loc.Latitude)|$($loc.Longitude)|$($loc.HorizontalAccuracy)"
      }
    `);
    if (out && out.includes('|')) {
      const [lat, lng, acc] = out.split('|').map((v) => Number(String(v).replace(',', '.')));
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng, accuracy: Number.isFinite(acc) ? acc : 50, source: 'windows_location' };
      }
    }
  } catch {}
  try {
    const r = await fetch('http://ip-api.com/json/?fields=status,lat,lon,city,regionName,country', { signal: AbortSignal.timeout(4500) });
    const j = await r.json();
    if (j?.status === 'success' && Number.isFinite(j.lat) && Number.isFinite(j.lon)) {
      return {
        lat: j.lat,
        lng: j.lon,
        accuracy: 2500,
        source: 'ip_geo',
        address: [j.city, j.regionName, j.country].filter(Boolean).join(' - ')
      };
    }
  } catch {}
  return null;
}

async function sendPcLocation(ws, cfg, requestId = '') {
  const loc = await getWindowsLocation();
  if (!loc) return;
  const payload = { type: requestId ? 'location_result' : 'location_update', deviceId: cfg.deviceId, requestId, ...loc };
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
}

async function connectLoop(cfg) {
  const ws = new WebSocket(SERVER_WS);
  let hbTimer = null;
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'register_device', deviceId: cfg.deviceId, deviceToken: cfg.deviceToken, platform: 'windows' }));
    hbTimer = setInterval(() => {
      try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', ts: Date.now() })); } catch {}
    }, 25000);
  });
  ws.addEventListener('message', async (ev) => {
    try {
      const msg = JSON.parse(String(ev.data || '{}'));
      if (msg.type === 'device_auth_status') {
        console.log(`Conectado na malha JARVIS como "${msg.customName || cfg.customName}"!`);
        sendPcLocation(ws, cfg).catch(() => {});
      } else if (msg.type === 'UI_CONTROL' || msg.type === 'device_command') {
        const result = await executePcAction(msg.action, msg.payload || msg).catch((e) => `ACK:Erro no PC: ${e.message}`);
        if (msg.requestId) ws.send(JSON.stringify({ type: 'ui_ack', requestId: msg.requestId, result }));
      } else if (msg.type === 'STOP_SENSORY') {
        console.log('Sensory encerrado pelo servidor.');
      } else if (msg.type === 'GET_LOCATION') {
        sendPcLocation(ws, cfg, msg.requestId || '').catch(() => {});
      } else if (msg.type === 'CAPTURE_SENSORY' && msg.requestId) {
        const img = await captureScreenJpeg().catch(() => null);
        ws.send(JSON.stringify({ type: 'sensory_frame', requestId: msg.requestId, imageBase64: img }));
      }
    } catch {}
  });
  ws.addEventListener('close', () => {
    if (hbTimer) clearInterval(hbTimer);
    console.log('Desconectado. Reconectando em 4s...');
    setTimeout(() => connectLoop(cfg), 4000);
  });
  ws.addEventListener('error', () => {});
}

const cfg = await ensurePaired();
connectLoop(cfg);
