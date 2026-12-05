import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { pool } from '../config/database.js';

const execFileAsync = promisify(execFile);

function getPythonBinary(): string {
  const venvPy = path.resolve(process.cwd(), 'whisper-env', 'bin', 'python3');
  return fs.existsSync(venvPy) ? venvPy : 'python3';
}

export async function transcribeLongMeetingAudio(audioBase64: string, titulo = 'Reunião / Consulta', ext = 'm4a') {
  if (!audioBase64 || audioBase64.length < 100) {
    return { success: false, error: 'Áudio Base64 vazio ou muito curto.' };
  }

  const cleanB64 = audioBase64.replace(/^data:audio\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'm4a';
  const tempPath = path.join(os.tmpdir(), `jarvis_meeting_${Date.now()}.${safeExt}`);

  try {
    await fs.promises.writeFile(tempPath, Buffer.from(cleanB64, 'base64'));
    const pyBin = getPythonBinary();
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'transcribe_meeting.py');
    const modelSize = process.env.WHISPER_MODEL_SIZE || 'base';

    const { stdout } = await execFileAsync(pyBin, [scriptPath, tempPath, modelSize], {
      timeout: 300000,
      maxBuffer: 15 * 1024 * 1024
    });

    const parsed = JSON.parse(String(stdout || '{}').trim().split('\n').pop() || '{}');
    if (!parsed.success) {
      return { success: false, error: parsed.error || 'Falha na transcrição da reunião.' };
    }

    const ins = await pool.query(
      `INSERT INTO reunioes_atas (titulo, duracao_segundos, transcricao, resumo_executivo, decisoes, prazos)
       VALUES ($1, $2, $3, $4, '[]'::jsonb, '[]'::jsonb)
       RETURNING id, titulo, duracao_segundos, created_at;`,
      [titulo, Math.round(parsed.durationSec || 0), parsed.transcript || '', 'Transcrição salva — pronta para resumo executivo.']
    );

    return {
      success: true,
      meetingId: ins.rows[0]?.id,
      titulo,
      durationSec: parsed.durationSec || 0,
      transcript: parsed.transcript || ''
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro ao processar áudio de reunião.' };
  } finally {
    try { if (fs.existsSync(tempPath)) await fs.promises.unlink(tempPath); } catch {}
  }
}
