import { pool } from '../config/database.js';
import { broadcastToOnlineDevices } from './deviceMeshService.js';

export function isSelfWhatsAppNumber(rawNumber: string): boolean {
  const digits = String(rawNumber || '').replace(/\D/g, '');
  if (!digits) return false;
  const envSelf = String(process.env.ADMIN_WHATSAPP_SELF || '').replace(/\D/g, '');
  if (envSelf && (digits === envSelf || digits.endsWith(envSelf.slice(-8)))) return true;
  // Bloqueia o próprio número do proprietário (com ou sem 9º dígito / DDI 55)
  return digits.endsWith('91289607');
}

export async function deliverToJarvisChat(
  message: string,
  options: { title?: string; source?: string; sessionId?: string } = {}
): Promise<{ delivered: boolean; devicesNotified: number; sessionId: string }> {
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) return { delivered: false, devicesNotified: 0, sessionId: 'sess_main_admin' };

  const title = String(options.title || 'JARVIS').trim();
  const source = String(options.source || 'proactive_alert').trim();
  const sessionId = String(options.sessionId || 'sess_main_admin').trim();
  const storedContent = title && title !== 'JARVIS' ? `[ALERTA | ${title}] ${cleanMsg}` : `[ALERTA] ${cleanMsg}`;

  try {
    await pool.query(
      `INSERT INTO jarvis_chat_memory (session_id, role, content) VALUES ($1, 'assistant', $2);`,
      [sessionId, storedContent]
    );
  } catch (err: any) {
    console.warn('⚠️ [ProactiveChat] Erro ao gravar histórico no banco:', err?.message || err);
  }

  const devicesNotified = broadcastToOnlineDevices({
    type: 'JARVIS_ALERT',
    title,
    message: cleanMsg,
    source,
    sessionId,
    timestamp: Date.now()
  });

  try {
    const brainMod: any = await import('./brainSocketService.js').catch(() => null);
    const emitFn = brainMod?.emitBrainLinkEvent || brainMod?.emitNeuroPulse;
    if (typeof emitFn === 'function') {
      emitFn({
        axon_id: `proactive_alert_${Date.now()}`,
        source_dendrite: source,
        target_dendrite: 'jarvis_core',
        direction: 'BACKWARD',
        neurotransmitter: 'DOPAMINA',
        neurotransmitter_type: 'DOPAMINA',
        intensity: 1.0,
        metadata: { type: 'JARVIS_ALERT', title, message: cleanMsg, sessionId }
      });
    }
  } catch {}

  console.log(`✨ [Alerta Dourado -> Chat] (${source}) entregue a ${devicesNotified} dispositivo(s): "${cleanMsg.slice(0, 90)}"`);
  return { delivered: true, devicesNotified, sessionId };
}
