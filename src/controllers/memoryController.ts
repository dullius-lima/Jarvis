// src/controllers/memoryController.ts
import { Request, Response } from 'express';
import { pool } from '../config/database.js';

export async function listMemorySessions(_req: Request, res: Response) {
  try {
    const result = await pool.query(`
      SELECT 
        session_id, 
        COUNT(*) AS total_messages, 
        COUNT(*) AS message_count,
        MAX(created_at) AS last_interaction,
        MAX(created_at) AS last_activity
      FROM jarvis_chat_memory
      GROUP BY session_id
      ORDER BY last_interaction DESC;
    `);
    return res.status(200).json({ success: true, data: result.rows });
  } catch {
    return res.status(200).json({ success: true, data: [] });
  }
}

export async function getSessionDetails(req: Request, res: Response) {
  try {
    const { sessionId } = req.params;
    const [chatRes, ctxRes] = await Promise.all([
      pool
        .query('SELECT * FROM jarvis_chat_memory WHERE session_id = $1 ORDER BY id ASC;', [sessionId])
        .catch(() => ({ rows: [] })),
      pool
        .query('SELECT * FROM specialist_context_memory WHERE session_id = $1 ORDER BY id DESC LIMIT 30;', [sessionId])
        .catch(() => ({ rows: [] }))
    ]);

    const [epRes, lpRes, kgRes, condRes] = await Promise.all([
      pool.query("SELECT id, categoria, titulo, conteudo, expires_at FROM jarvis_episodic_memory WHERE (expires_at IS NULL OR expires_at > NOW()) ORDER BY created_at DESC LIMIT 500;").catch(() => ({ rows: [] as any[] })),
      pool.query("SELECT id, title, category, content FROM vector_documents ORDER BY id DESC LIMIT 500;").catch(() => ({ rows: [] as any[] })),
      pool.query("SELECT id, label AS entity_name, entity_type, properties FROM knowledge_nodes ORDER BY mention_count DESC, updated_at DESC LIMIT 500;").catch(() => ({ rows: [] as any[] })),
      pool.query("SELECT id, outcome_type, domain, conduct_rule FROM jarvis_conduct_lessons WHERE is_active = TRUE ORDER BY hit_count DESC LIMIT 8;").catch(() => ({ rows: [] as any[] }))
    ]);

    const cognitiveMemories: any[] = [
      ...chatRes.rows.slice(-10).map((r: any) => ({
        id: `cp_${r.id}`, layer: 'curto_prazo', layerLabel: 'Curto Prazo', color: '#38bdf8',
        title: r.role === 'user' ? 'Fala do Usuário' : 'Resposta JARVIS',
        summary: String(r.content || '').slice(0, 220), createdAt: r.created_at
      })),
      ...epRes.rows.map((e: any) => ({
        id: `mp_${e.id}`, layer: 'medio_prazo', layerLabel: 'Médio Prazo', color: '#f59e0b',
        title: String(e.titulo || e.categoria || 'Episódica'),
        summary: String(e.conteudo || '').slice(0, 220), expiresAt: e.expires_at
      })),
      ...lpRes.rows.map((d: any) => ({
        id: `lp_${d.id}`, layer: 'longo_prazo', layerLabel: 'Longo Prazo (RAG)', color: '#10b981',
        title: String(d.title || d.category || 'Documento RAG'),
        summary: String(d.content || '').slice(0, 220)
      })),
      ...kgRes.rows.map((k: any) => ({
        id: `gr_${k.id}`, layer: 'grafo', layerLabel: 'Grafo Relacional', color: '#a855f7',
        title: String(k.entity_name || 'Entidade'),
        summary: `${k.entity_type || 'entidade'}: ${typeof k.properties === 'string' ? k.properties : JSON.stringify(k.properties || {})}`.slice(0, 220)
      })),
      ...condRes.rows.map((c: any) => ({
        id: `cd_${c.id}`, layer: 'conduta', layerLabel: 'Lição de Conduta', color: '#eab308',
        title: `${String(c.outcome_type || '').toUpperCase()} (${c.domain || 'geral'})`,
        summary: String(c.conduct_rule || '').slice(0, 220)
      }))
    ];

    return res.status(200).json({
      success: true,
      data: chatRes.rows,
      chatHistory: chatRes.rows,
      specialistContext: ctxRes.rows,
      cognitiveMemories
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}

export async function updateMemoryMessage(req: Request, res: Response) {
  try {
    const { id } = req.params;
    const { content } = req.body || {};
    await pool.query('UPDATE jarvis_chat_memory SET content = $1 WHERE id = $2;', [
      content || '',
      id
    ]);
    return res.status(200).json({ success: true, message: 'Mensagem atualizada com sucesso.' });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}

export async function deleteMemoryMessage(req: Request, res: Response) {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM jarvis_chat_memory WHERE id = $1;', [id]);
    return res.status(200).json({ success: true, message: 'Mensagem eliminada com sucesso.' });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}

export async function clearSessionMemory(req: Request, res: Response) {
  try {
    const { sessionId } = req.params;
    await Promise.all([
      pool.query('DELETE FROM jarvis_chat_memory WHERE session_id = $1;', [sessionId]).catch(() => {}),
      pool.query('DELETE FROM specialist_context_memory WHERE session_id = $1;', [sessionId]).catch(() => {})
    ]);
    return res.status(200).json({ success: true, message: 'Sessão limpa com sucesso.' });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}

export default {
  listMemorySessions,
  getSessionDetails,
  updateMemoryMessage,
  deleteMemoryMessage,
  clearSessionMemory
};