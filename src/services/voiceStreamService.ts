import { emitNeuroPulse } from './brainSocketService.js';
import { synthesizeWithRamTtsWorker, TtsSynthesizeOptions } from './ttsWorkerService.js';

export interface VoiceStreamChunkPayload {
  type: 'voice_stream_chunk';
  streamId: string;
  seq: number;
  text: string;
  audioBase64: string;
  mimeType: string;
  isFinal: boolean;
}

function sanitizeForSpeech(raw: string): string {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, 'bloco de código na tela.')
    .replace(/`[^`]+`/g, '')
    .replace(/https?:\/\/[^\s)]+/g, 'link na tela')
    .replace(/[*#_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSafeToSpeak(buffer: string): boolean {
  const trimmed = buffer.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('<tool')) {
    return false;
  }
  return true;
}

function stripId3Header(buf: Buffer): Buffer {
  if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const offset = 10 + size;
    if (offset < buf.length) return buf.subarray(offset);
  }
  return buf;
}

function broadcastVoiceChunk(chunk: VoiceStreamChunkPayload) {
  emitNeuroPulse({
    axon_id: `voice_stream_${chunk.streamId}_${chunk.seq}`,
    source_dendrite: 'jarvis_core',
    target_dendrite: 'voice_output',
    direction: 'BACKWARD',
    status: chunk.isFinal ? 'completed' : 'processing',
    neurotransmitter: 'SEROTONINA',
    intensity: 0.9,
    label: `Locução em stream #${chunk.seq + 1}`,
    metadata: chunk
  });
}

export function splitIntoSpeechSentences(fullText: string): string[] {
  const clean = sanitizeForSpeech(fullText);
  if (!clean || !isSafeToSpeak(clean)) return [];

  const rawParts = clean
    .replace(/\b(Sr|Sra|Dr|Dra|Prof|Profa|Ex|Obs|etc|Art|Min|Max|Vol|Cap)\./gi, '$1\u0000')
    .split(/(?<=[.!?])\s+/)
    .map((p) => p.replace(/\u0000/g, '.').trim())
    .filter(Boolean);

  // Quebra sentencas muito longas (>220 chars) em virgulas/ponto-e-virgula para manter baixa latencia
  const atomicParts: string[] = [];
  for (const part of rawParts) {
    if (part.length <= 220) {
      atomicParts.push(part);
      continue;
    }
    const sub = part.split(/(?<=[;,:])\s+/);
    let buf = '';
    for (const seg of sub) {
      if (buf && (buf.length + seg.length + 1) > 190) {
        atomicParts.push(buf.trim());
        buf = seg;
      } else {
        buf = buf ? `${buf} ${seg}` : seg;
      }
    }
    if (buf.trim()) atomicParts.push(buf.trim());
  }

  const sentences: string[] = [];
  let carry = '';
  for (const part of atomicParts) {
    const minLen = sentences.length === 0 ? 32 : 55;
    carry = carry ? `${carry} ${part}` : part;
    if (carry.length >= minLen) {
      sentences.push(carry);
      carry = '';
    }
  }
  if (carry) {
    if (sentences.length > 0 && (sentences[sentences.length - 1].length + carry.length) < 220) {
      sentences[sentences.length - 1] += ` ${carry}`;
    } else {
      sentences.push(carry);
    }
  }
  return sentences.slice(0, 16);
}

/**
 * Sintetiza frase a frase no Worker RAM residente, envia cada frase ao vivo no /ws
 * assim que fica pronta e devolve também o áudio combinado para clientes HTTP/Android.
 */
export async function streamTextSentencesToWs(
  fullText: string,
  streamId = `vs_${Date.now()}`,
  opts: TtsSynthesizeOptions = {}
): Promise<{ streamId: string; totalChunks: number; firstAudioBase64: string; combinedAudioBase64: string }> {
  const sentences = splitIntoSpeechSentences(fullText);
  if (sentences.length === 0) {
    return { streamId, totalChunks: 0, firstAudioBase64: '', combinedAudioBase64: '' };
  }

  let firstAudioBase64 = '';
  const mp3Parts: Buffer[] = [];

  for (let i = 0; i < sentences.length; i++) {
    const res = await synthesizeWithRamTtsWorker(sentences[i], opts).catch(() => ({ success: false, audioBase64: '' }));
    const audioBase64 = res?.success && res?.audioBase64 ? String(res.audioBase64) : '';
    if (audioBase64) {
      if (i === 0) firstAudioBase64 = audioBase64;
      const rawBuf = Buffer.from(audioBase64, 'base64');
      mp3Parts.push(i === 0 ? rawBuf : stripId3Header(rawBuf));
    }
    broadcastVoiceChunk({
      type: 'voice_stream_chunk',
      streamId,
      seq: i,
      text: sentences[i],
      audioBase64,
      mimeType: 'audio/mpeg',
      isFinal: i === sentences.length - 1
    });
  }

  const combinedAudioBase64 = mp3Parts.length === 1
    ? firstAudioBase64
    : (mp3Parts.length > 1 ? Buffer.concat(mp3Parts).toString('base64') : '');

  return { streamId, totalChunks: sentences.length, firstAudioBase64, combinedAudioBase64 };
}

export async function streamTokenIterableToVoiceWs(
  tokenStream: AsyncIterable<string>,
  streamId = `vs_${Date.now()}`
): Promise<{ fullText: string; streamId: string; totalChunks: number }> {
  let fullText = '';
  let sentenceBuffer = '';
  let safetyChecked = false;
  let abortedJson = false;
  let seq = 0;
  let chain = Promise.resolve();

  const enqueueSentence = (sentence: string, isFinal: boolean) => {
    const currentSeq = seq++;
    chain = chain.then(async () => {
      const res = await synthesizeWithRamTtsWorker(sentence).catch(() => ({ success: false, audioBase64: '' }));
      broadcastVoiceChunk({
        type: 'voice_stream_chunk',
        streamId,
        seq: currentSeq,
        text: sentence,
        audioBase64: res?.audioBase64 || '',
        mimeType: 'audio/mpeg',
        isFinal
      });
    });
  };

  for await (const delta of tokenStream) {
    if (!delta) continue;
    fullText += delta;
    if (abortedJson) continue;
    sentenceBuffer += delta;

    if (!safetyChecked && sentenceBuffer.trim().length >= 12) {
      safetyChecked = true;
      if (!isSafeToSpeak(sentenceBuffer)) {
        abortedJson = true;
        continue;
      }
    }

    const match = sentenceBuffer.match(/^([\s\S]{18,}?[.!?])(?:\s+|$)([\s\S]*)$/);
    if (match) {
      const ready = sanitizeForSpeech(match[1]);
      sentenceBuffer = match[2] || '';
      if (ready) enqueueSentence(ready, false);
    }
  }

  const tail = sanitizeForSpeech(sentenceBuffer);
  if (!abortedJson && tail && isSafeToSpeak(tail)) {
    enqueueSentence(tail, true);
  }
  await chain;
  return { fullText, streamId, totalChunks: seq };
}
