const ALLOWED_LOCAL_PORTS = new Set([
  8080, 8123, 8010, 8011, 8012, 8013, 8014, 8015, 8016, 8017, 8018, 8019, 11434, 8765
]);
const BLOCKED_SENSITIVE_PORTS = new Set([22, 3333, 3334, 5432, 6379, 27017]);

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
    host === '169.254.169.254' ||
    host === '169.254.170.2' ||
    host === 'metadata.google.internal' ||
    host.startsWith('169.254.') ||
    rawHost.startsWith('fd00:ec2:')
  ) {
    throw new Error('Bloqueado por proteção SSRF (endereço de metadados cloud).');
  }

  if (BLOCKED_SENSITIVE_PORTS.has(port)) {
    throw new Error(`Bloqueado por proteção SSRF (porta interna sensível ${port}).`);
  }

  const isLoopback =
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '0:0:0:0:0:0:0:1' ||
    host.startsWith('127.');
  if (isLoopback && !ALLOWED_LOCAL_PORTS.has(port)) {
    throw new Error(`Bloqueado por proteção SSRF (porta loopback ${port} não autorizada).`);
  }

  return parsed.toString();
}
