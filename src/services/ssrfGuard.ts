import dns from 'dns';
import net from 'net';

const ALLOWED_LOCAL_PORTS = new Set([
  8080, 8123, 8010, 8011, 8012, 8013, 8014, 8015, 8016, 8017, 8018, 8019, 11434, 8765
]);
const BLOCKED_SENSITIVE_PORTS = new Set([22, 2375, 2376, 3333, 3334, 5432, 6379, 8000, 27017]);
const REBINDING_SUFFIXES = ['.nip.io', '.xip.io', '.sslip.io', '.localtest.me', '.lvh.me'];

function parseIpv4Octets(ip: string): number[] | null {
  if (net.isIPv4(ip)) {
    return ip.split('.').map(Number);
  }
  return null;
}

function isBlockedIpAddress(rawIp: string, port: number): string | null {
  const clean = String(rawIp || '').toLowerCase().replace(/^\[|\]$/g, '');
  const ip = clean.startsWith('::ffff:') ? clean.slice(7) : clean;

  if (BLOCKED_SENSITIVE_PORTS.has(port)) {
    return `Bloqueado por proteção SSRF (porta interna sensível ${port}).`;
  }

  // IPv6 internos/especiais
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1') {
    return ALLOWED_LOCAL_PORTS.has(port)
      ? null
      : `Bloqueado por proteção SSRF (porta loopback IPv6 ${port} não autorizada).`;
  }
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff')) {
    return 'Bloqueado por proteção SSRF (IPv6 link-local/privado/multicast).';
  }

  const oct = parseIpv4Octets(ip);
  if (!oct) return null;
  const [a, b, c] = oct;

  // 0.0.0.0/8 e 127.0.0.0/8 (Loopback)
  if (a === 0 || a === 127) {
    return ALLOWED_LOCAL_PORTS.has(port)
      ? null
      : `Bloqueado por proteção SSRF (porta loopback ${port} não autorizada).`;
  }
  // 169.254.0.0/16 (Cloud metadata AWS/OCI/GCP/Azure)
  if (a === 169 && b === 254) {
    return 'Bloqueado por proteção SSRF (endereço de metadados cloud 169.254.0.0/16).';
  }
  // 100.64.0.0/10 (CGNAT / Tailscale) — bloqueado exceto se explicitamente permitido em SSRF_ALLOWLIST_HOSTS
  if (a === 100 && b >= 64 && b <= 127) {
    const allow = new Set(String(process.env.SSRF_ALLOWLIST_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean));
    if (!allow.has(ip)) {
      return 'Bloqueado por proteção SSRF (rede Tailscale/CGNAT requer SSRF_ALLOWLIST_HOSTS).';
    }
  }
  // 10.0.0.0/8 e 172.16.0.0/12 (redes internas cloud/Docker)
  if (a === 10 || (a === 172 && b >= 16 && b <= 31)) {
    const allow = new Set(String(process.env.SSRF_ALLOWLIST_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean));
    if (!allow.has(ip)) {
      return 'Bloqueado por proteção SSRF (rede privada interna).';
    }
  }
  // 192.168.0.0/16: permite apenas a sub-rede LAN residencial configurada (padrão 192.168.3) em portas não sensíveis
  if (a === 192 && b === 168) {
    const lanPrefix = (process.env.LAN_SUBNET_PREFIX || '192.168.3').trim();
    const allow = new Set(String(process.env.SSRF_ALLOWLIST_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean));
    if (`${a}.${b}.${c}` !== lanPrefix && !allow.has(ip)) {
      return 'Bloqueado por proteção SSRF (sub-rede LAN não autorizada).';
    }
  }
  return null;
}

export function assertSafeOutboundUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('URL inválida.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocolo não permitido (apenas HTTP/HTTPS).');
  }
  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const host = rawHost.replace(/^::ffff:/, '');
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);

  if (
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.internal') ||
    REBINDING_SUFFIXES.some((suf) => host.endsWith(suf))
  ) {
    throw new Error('Bloqueado por proteção SSRF (host interno ou domínio de DNS-rebinding).');
  }

  if (BLOCKED_SENSITIVE_PORTS.has(port)) {
    throw new Error(`Bloqueado por proteção SSRF (porta interna sensível ${port}).`);
  }

  if (host === 'localhost') {
    if (!ALLOWED_LOCAL_PORTS.has(port)) {
      throw new Error(`Bloqueado por proteção SSRF (porta loopback ${port} não autorizada).`);
    }
    return parsed.toString();
  }

  const ipErr = isBlockedIpAddress(host, port);
  if (ipErr) throw new Error(ipErr);

  return parsed.toString();
}

export async function assertSafeOutboundUrlAsync(rawUrl: string): Promise<string> {
  const safeStr = assertSafeOutboundUrl(rawUrl);
  const parsed = new URL(safeStr);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  if (host === 'localhost' || net.isIP(host)) return safeStr;

  const records = await dns.promises.lookup(host, { all: true }).catch(() => []);
  for (const rec of records) {
    const err = isBlockedIpAddress(rec.address, port);
    if (err) throw new Error(`${err} (DNS resolvido: ${rec.address})`);
  }
  return safeStr;
}
