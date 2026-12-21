// src/routes/authRoutes.ts
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pool } from '../config/database.js';
import { verifyBiometricIdentity } from '../services/biometricService.js';
import { signJwtToken, requireJwtAuth, requireDeviceOrJwtAuth, timingSafeEqualStr } from '../middlewares/securityMiddleware.js';

const router = Router();

// ============================================================================
// 1. UTILITÁRIOS CRIPTOGRÁFICOS E TOKEN JWT
// ============================================================================
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedPassword: string): boolean {
  if (!storedPassword) return false;
  if (storedPassword.startsWith('scrypt:')) {
    const parts = storedPassword.split(':');
    if (parts.length !== 3) return false;
    const [, salt, originalHash] = parts;
    const origBuf = Buffer.from(originalHash, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (origBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(origBuf, derivedBuf);
  }
  return false;
}

export function generateAuthToken(payload: Record<string, any>): string {
  return signJwtToken(payload, 24);
}

// ============================================================================
// 2. INICIALIZAÇÃO E GARANTIA DO USUÁRIO ADMIN PADRÃO
// ============================================================================
async function ensureDefaultAdmin() {
  const defaultEmail = process.env.ADMIN_EMAIL || 'matheus_dullius@hotmail.com';
  const defaultPass = (process.env.ADMIN_PASSWORD || '').trim();

  try {
    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS identities (
          id SERIAL PRIMARY KEY,
          name VARCHAR(120) DEFAULT 'Matheus Dullius',
          email VARCHAR(160) UNIQUE NOT NULL,
          password TEXT NOT NULL,
          role VARCHAR(50) DEFAULT 'admin',
          biometric_hash VARCHAR(255),
          permissions JSONB DEFAULT '["all"]'::jsonb,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
      `);

      const check = await client.query(
        'SELECT id, password FROM identities WHERE LOWER(email) = LOWER($1);',
        [defaultEmail.trim()]
      );

      if (check.rows.length === 0) {
        if (!defaultPass || defaultPass.length < 10) { console.warn('⚠️ [Auth] ADMIN_PASSWORD ausente/fraca no .env.'); return; }
        const hashed = hashPassword(defaultPass);
        await client.query(
          'INSERT INTO identities (name, email, password, role) VALUES ($1, $2, $3, $4);',
          ['Matheus Dullius', defaultEmail.trim(), hashed, 'admin']
        );
      }
    } finally {
      client.release();
    }
  } catch (err: any) {
    console.error('⚠️ [Auth] Aviso ao verificar admin padrão no banco:', err?.message || err);
  }
}
ensureDefaultAdmin();

// ============================================================================
// 3. ROTA DE LOGIN
// ============================================================================
router.post('/login', async (req: Request, res: Response) => {
  try {
    const { email, username, password } = req.body || {};
    const identifier = (email || username || '').trim();

    if (!identifier || !password) {
      return res.status(400).json({ success: false, error: 'Informe o usuário/e-mail e a senha.' });
    }

    const client = await pool.connect();
    try {
      const result = await client.query(
        `SELECT id, name, email, password, role, permissions 
         FROM identities 
         WHERE LOWER(email) = LOWER($1) OR LOWER(COALESCE(name, '')) = LOWER($1) 
         LIMIT 1;`,
        [identifier]
      );

      if (result.rows.length === 0) {
        // Fallback seguro usando variáveis de ambiente (.env)
        const envEmail = process.env.ADMIN_EMAIL || 'matheus_dullius@hotmail.com';
        const envPass = process.env.ADMIN_PASSWORD || '';

        if (envPass && identifier.toLowerCase() === envEmail.toLowerCase() && timingSafeEqualStr(String(password), envPass)) {
          const token = generateAuthToken({
            id: 1,
            email: envEmail,
            role: 'admin',
            accessLevel: 10
          });

          return res.status(200).json({
            success: true,
            message: 'Login realizado com sucesso.',
            token,
            user: {
              id: 1,
              name: 'Matheus Dullius',
              fullName: 'Matheus Dullius',
              email: envEmail,
              role: 'admin',
              identityToken: 'Matheus-Admin'
            }
          });
        }

        return res.status(401).json({ success: false, error: 'Credenciais inválidas.' });
      }

      const user = result.rows[0];
      const isValid = verifyPassword(password, user.password);

      if (!isValid) {
        return res.status(401).json({ success: false, error: 'Credenciais inválidas.' });
      }

      // Upgrade automático para hash seguro se ainda estiver em texto puro
      if (!String(user.password).startsWith('scrypt:') || String(user.password).startsWith('scrypt:jarvis_salt_v1:')) {
        const hashed = hashPassword(password);
        await client.query('UPDATE identities SET password = $1 WHERE id = $2;', [hashed, user.id]).catch(() => {});
      }

      const fullName = user.name || 'Matheus Dullius';
      const token = generateAuthToken({
        id: user.id,
        email: user.email,
        role: user.role || 'admin',
        accessLevel: 10
      });

      return res.status(200).json({
        success: true,
        message: 'Login realizado com sucesso.',
        token,
        user: {
          id: user.id,
          name: fullName,
          fullName,
          email: user.email,
          role: user.role || 'admin',
          identityToken: user.role === 'admin' ? 'Matheus-Admin' : fullName
        }
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// ============================================================================
// 4. ROTA DE ATUALIZAÇÃO DE CREDENCIAIS (BANCO + .ENV)
// ============================================================================
router.put('/update-credentials', requireJwtAuth, async (req: Request, res: Response) => {
  try {
    const { currentEmail, currentPassword, newEmail, newPassword } = req.body || {};
    if (!currentPassword) {
      return res.status(400).json({ success: false, error: "Informe a senha atual para autorizar a alteração de credenciais." });
    }
    const envPass = process.env.ADMIN_PASSWORD || "";
    const checkDb = await pool.query("SELECT password FROM identities WHERE LOWER(email) = LOWER($1) LIMIT 1", [currentEmail || process.env.ADMIN_EMAIL]);
    const validPass = checkDb.rows[0]?.password || envPass;
    if (!validPass || !verifyPassword(String(currentPassword), String(validPass))) {
      return res.status(401).json({ success: false, error: "Senha atual incorreta. Alteração bloqueada." });
    }
    if (!currentEmail || (!newEmail && !newPassword)) {
      return res.status(400).json({
        success: false,
        error: 'Informe o e-mail atual e ao menos um novo dado para alteração.'
      });
    }

    const client = await pool.connect();
    try {
      const checkUser = await client.query(
        'SELECT id, password FROM identities WHERE LOWER(email) = LOWER($1);',
        [currentEmail.trim()]
      );

      const targetEmail = (newEmail || currentEmail).trim();
      let targetHashedPass: string | null = null;

      if (newPassword) {
        if (String(newPassword).trim().length < 10) {
          return res.status(400).json({ success: false, error: 'A nova senha deve ter no mínimo 10 caracteres.' });
        }
        targetHashedPass = hashPassword(String(newPassword).trim());
      }

      if (checkUser.rows.length > 0) {
        const userId = checkUser.rows[0].id;
        const finalPass = targetHashedPass || checkUser.rows[0].password;

        await client.query(
          'UPDATE identities SET email = $1, password = $2 WHERE id = $3;',
          [targetEmail, finalPass, userId]
        );
      } else {
        if (!targetHashedPass) return res.status(400).json({ success: false, error: 'Informe uma nova senha forte.' });
        const finalPass = targetHashedPass;
        await client.query(
          'INSERT INTO identities (name, email, password, role) VALUES ($1, $2, $3, $4);',
          ['Matheus Dullius', targetEmail, finalPass, 'admin']
        );
      }

      // Atualiza também o arquivo .env para persistência das variáveis
      const envPath = path.resolve(process.cwd(), '.env');
      if (fs.existsSync(envPath)) {
        let envContent = fs.readFileSync(envPath, 'utf-8');

        envContent = envContent.match(/^ADMIN_EMAIL=/m)
          ? envContent.replace(/^ADMIN_EMAIL=.*/m, `ADMIN_EMAIL=${targetEmail}`)
          : envContent + `\nADMIN_EMAIL=${targetEmail}`;

        envContent = envContent.split('\n').filter((l) => !l.trimStart().startsWith('ADMIN_PASSWORD=')).join('\n');
      fs.writeFileSync(envPath, envContent, { encoding: 'utf-8', mode: 0o600 });
      }

      process.env.ADMIN_EMAIL = targetEmail;
      delete process.env.ADMIN_PASSWORD;

      return res.status(200).json({
        success: true,
        message: 'Credenciais atualizadas com sucesso no Banco e no .env!',
        newEmail: targetEmail
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// ============================================================================
// 5. ROTA DE VERIFICAÇÃO BIOMÉTRICA FACIAL
// ============================================================================
router.post('/biometric-verify', requireDeviceOrJwtAuth, async (req: Request, res: Response) => {
  try {
    const { identityToken, webcamFrameBase64 } = req.body || {};
    const identity = await verifyBiometricIdentity({ identityToken, webcamFrameBase64 });
    return res.status(200).json({ success: true, identity });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Exportações duplas compatíveis com o src/server.ts
export const authRoutes = router;
export default router;