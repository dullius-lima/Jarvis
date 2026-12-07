import crypto from 'crypto';

const PREFIX = 'enc:v1:';

function getMasterKey(): Buffer {
  const raw = (process.env.APP_MASTER_KEY || '').trim();
  if (!raw || raw.length < 32) {
    throw new Error('APP_MASTER_KEY ausente ou fraca no .env.');
  }
  return crypto.createHash('sha256').update(raw).digest();
}

export function isEncryptedSecret(value?: string | null): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function encryptSecret(plainText?: string | null): string {
  const val = String(plainText || '').trim();
  if (!val) return '';
  if (val.startsWith(PREFIX)) return val;
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(val, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored?: string | null): string {
  const val = String(stored || '').trim();
  if (!val) return '';
  if (!val.startsWith(PREFIX)) return val; // Compatível com registos legados durante migração
  const parts = val.slice(PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  const [ivHex, tagHex, dataHex] = parts;
  const key = getMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final()
  ]);
  return plain.toString('utf8');
}
