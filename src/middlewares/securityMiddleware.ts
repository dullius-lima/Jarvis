import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { validateAuthorizedDevice } from '../services/deviceRegistryService.js';

const RUNTIME_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const getJwtSecret = () => process.env.JWT_SECRET || RUNTIME_FALLBACK_SECRET;

export function timingSafeEqualStr(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signJwtToken(payload: object, expiresInHours = 24): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expiresInHours * 3600;
  const body = Buffer.from(
    JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp })
  ).toString('base64url');

  const signature = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${header}.${body}`)
    .digest('base64url');

  return `${header}.${body}.${signature}`;
}

export function verifyJwtToken(token: string): any | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;

    const expectedSig = crypto
      .createHmac('sha256', getJwtSecret())
      .update(`${header}.${body}`)
      .digest('base64url');

    if (!timingSafeEqualStr(signature, expectedSig)) return null;

    const hdr = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    if (hdr?.alg !== 'HS256' || (hdr?.typ && hdr.typ !== 'JWT')) return null;

    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload?.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
    const expMs = payload.exp > 1e12 ? payload.exp : payload.exp * 1000;
    if (Date.now() > expMs) return null;
    return payload;
  } catch {
    return null;
  }
}

function hasValidInternalKey(req: Request): boolean {
  const internalKey = (process.env.INTERNAL_API_KEY || '').trim();
  const headerKey = String(req.headers['x-api-key'] || '').trim();
  return Boolean(internalKey && headerKey && timingSafeEqualStr(headerKey, internalKey));
}

export function requireJwtAuth(req: Request, res: Response, next: NextFunction) {
  if (hasValidInternalKey(req)) return next();

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const decoded = verifyJwtToken(authHeader.slice(7).trim());
    if (!decoded) {
      return res.status(401).json({
        success: false,
        error: 'Token JWT inválido ou expirado. Faça login novamente.'
      });
    }
    (req as any).user = decoded;
    return next();
  }

  return res.status(401).json({
    success: false,
    error: 'Acesso negado: Token JWT obrigatório para esta rota.'
  });
}

export async function requireDeviceOrJwtAuth(req: Request, res: Response, next: NextFunction) {
  const deviceId = String(req.headers['x-device-id'] || req.body?.deviceId || req.body?.sensorData?.deviceId || '').trim();
  const deviceToken = String(req.headers['x-device-token'] || req.body?.deviceToken || req.body?.sensorData?.deviceToken || '').trim();

  if (deviceId && deviceToken) {
    const authDev = await validateAuthorizedDevice(deviceId, deviceToken).catch(() => null);
    if (authDev) {
      (req as any).device = authDev;
    }
  }

  if (hasValidInternalKey(req)) return next();

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const decoded = verifyJwtToken(authHeader.slice(7).trim());
    if (decoded) {
      (req as any).user = decoded;
      return next();
    }
  }

  if ((req as any).device) {
    return next();
  }

  return res.status(401).json({
    success: false,
    error: 'Dispositivo não autorizado ou sessão expirada.'
  });
}

export function requireWebhookAuth(req: Request, res: Response, next: NextFunction) {
  if (hasValidInternalKey(req)) return next();

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const decoded = verifyJwtToken(authHeader.slice(7).trim());
    if (decoded) {
      (req as any).user = decoded;
      return next();
    }
  }

  const webhookSecret = (process.env.WEBHOOK_HMAC_SECRET || '').trim();
  if (!webhookSecret) {
    return res.status(500).json({ success: false, error: 'WEBHOOK_HMAC_SECRET não configurado.' });
  }

  const directSecret = String(req.headers['x-webhook-secret'] || req.query?.secret || '').trim();
  if (directSecret && timingSafeEqualStr(directSecret, webhookSecret)) {
    return next();
  }

  const rawHmacSig = String(req.headers['x-hmac-signature'] || '').trim().replace(/^sha256=/i, '');
  if (rawHmacSig) {
    const rawPayload = (req as any).rawBody || JSON.stringify(req.body || {});
    const expectedHmac = crypto.createHmac('sha256', webhookSecret).update(rawPayload).digest('hex');
    if (timingSafeEqualStr(rawHmacSig, expectedHmac)) return next();
    return res.status(403).json({ success: false, error: 'Assinatura HMAC inválida.' });
  }

  return res.status(401).json({
    success: false,
    error: 'Webhook bloqueado: informe x-hmac-signature, x-webhook-secret ou Bearer JWT.'
  });
}

export function requireDownloadAuth(req: Request, res: Response, next: NextFunction) {
  if (hasValidInternalKey(req)) return next();

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    if (verifyJwtToken(authHeader.slice(7).trim())) return next();
  }

  const qToken = String(req.query?.token || req.headers['x-download-token'] || '').trim();
  const envDownloadToken = (process.env.DOWNLOAD_TOKEN || '').trim();
  if (qToken) {
    if (envDownloadToken && timingSafeEqualStr(qToken, envDownloadToken)) return next();
    if (verifyJwtToken(qToken)) return next();
  }

  return res.status(401).json({
    success: false,
    error: 'Download protegido. Use ?token=<DOWNLOAD_TOKEN> ou Authorization Bearer.'
  });
}

interface RateEntry {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateEntry>();

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBuckets.entries()) {
    if (now > v.resetAt) rateBuckets.delete(k);
  }
}, 5 * 60 * 1000).unref();

let rateLimiterSeq = 0;

export function createRateLimiter(maxRequests: number, windowMs: number) {
  const limiterScope = `rl_${++rateLimiterSeq}`;
  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown').trim();
    const key = `${ip}:${limiterScope}`;
    if (rateBuckets.size > 5000) {
      const firstKey = rateBuckets.keys().next().value;
      if (firstKey !== undefined) rateBuckets.delete(firstKey);
    }
    const now = Date.now();

    const current = rateBuckets.get(key);
    if (!current || now > current.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    current.count += 1;
    if (current.count > maxRequests) {
      try {
        const brainSocket = await import('../services/brainSocketService.js').catch(() => null);
        const emitFn = brainSocket?.emitNeuroPulse || (brainSocket as any)?.emitBrainLinkEvent;
        if (typeof emitFn === 'function') {
          emitFn({
            axon_id: 'security_firewall',
            source_dendrite: `IP_${ip}`,
            target_dendrite: 'JARVIS_FIREWALL',
            direction: 'FORWARD',
            neurotransmitter: 'GABA',
            neurotransmitter_type: 'GABA',
            intensity: 1.0,
            metadata: { reason: 'Rate Limit Excedido (DoS Protection)', path: req.originalUrl }
          });
        }
      } catch {}

      return res.status(429).json({
        success: false,
        error: 'Limite de requisições excedido (GABA Rate Limit ativo). Aguarde alguns instantes.'
      });
    }
    next();
  };
}

export function sanitizeString(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '[BLOCKED_SCRIPT]')
    .replace(/javascript:/gi, '[BLOCKED_JS]')
    .trim();
}

export const SpecialistOutputSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    agentType: z.string().optional(),
    output: z.any()
  })
  .passthrough();

const WebhookIngressSchema = z
  .object({
    sessionId: z.string().max(120).optional(),
    identityToken: z.string().max(120).optional(),
    eventId: z.string().max(120).optional(),
    prompt: z.string().max(50000).optional(),
    sensorData: z
      .object({
        type: z.string().optional(),
        textPrompt: z.string().max(50000).optional(),
        hasVision: z.boolean().optional(),
        screenBase64: z.string().optional(),
        faceBadge: z.string().optional(),
        faceFrameBase64: z.string().optional(),
        imagePayload: z
          .object({
            mimeType: z.string().optional(),
            dataBase64: z.string().optional()
          })
          .optional()
      })
      .passthrough()
      .optional(),
    payload: z.any().optional()
  })
  .passthrough();

const webhookIdempotencyCache = new Map<string, number>();
setInterval(() => {
  const now = Date.now();
  for (const [k, exp] of webhookIdempotencyCache.entries()) if (now > exp) webhookIdempotencyCache.delete(k);
}, 5 * 60 * 1000).unref();

export function validateWebhookIngress(req: Request, res: Response, next: NextFunction) {
  const hmacSignature = String(req.headers['x-hmac-signature'] || '').trim().replace(/^sha256=/i, '');
  if (hmacSignature) {
    if (!process.env.WEBHOOK_HMAC_SECRET) {
      return res.status(500).json({ success: false, error: 'WEBHOOK_HMAC_SECRET não configurado.' });
    }
    const rawPayload = (req as any).rawBody || JSON.stringify(req.body || {});
    const expectedHmac = crypto
      .createHmac('sha256', process.env.WEBHOOK_HMAC_SECRET)
      .update(rawPayload)
      .digest('hex');

    if (!timingSafeEqualStr(hmacSignature, expectedHmac)) {
      return res.status(403).json({
        success: false,
        error: 'Assinatura HMAC inválida. Possível tentativa de Spoofing bloqueada.'
      });
    }
  }

  const idempKey = String(req.headers['x-idempotency-key'] || req.body?.eventId || '').trim();
  if (idempKey) {
    const exp = webhookIdempotencyCache.get(idempKey);
    if (exp && Date.now() < exp) {
      return res.status(200).json({ success: true, deduplicated: true, eventId: idempKey });
    }
    webhookIdempotencyCache.set(idempKey, Date.now() + 10 * 60 * 1000);
  }

  const parsed = WebhookIngressSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      error: 'Payload rejeitado pelo escudo Zod.',
      details: parsed.error.issues
    });
  }

  if (req.body?.sensorData?.textPrompt) {
    req.body.sensorData.textPrompt = sanitizeString(req.body.sensorData.textPrompt);
  }
  if (typeof req.body?.prompt === 'string') {
    req.body.prompt = sanitizeString(req.body.prompt);
  }

  next();
}
