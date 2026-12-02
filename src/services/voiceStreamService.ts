import { emitNeuroPulse } from './brainSocketService.js';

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
  // Bloqueia JSON cru ou chamadas de ferramentas não filtradas
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('<tool')) {
    return false;
  }
  return true;
}

async function synthesizeSentenceViaLocalApi(sentence: string): Promise<string> {
  const clean = sanitizeForSpeech(sentence);
  if (!clean || !isSafeToSpeak(clean)) return '';
  const port = Number(process.env.PORT || 3333);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/v1/audio/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: clean, mode: 'auto' }),
      signal: AbortSignal.timeout(8000)
    });
    if (!resp.ok) return '';
    const data: any = await resp.json();
    return data?.success && data?.audioBase64 ? String(data.audioBase64) : '';
  } catch {
    return '';
  }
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

/**
 * Divide uma resposta final (já validada após contexto/tools) em sentenças
 * e dispara a síntese + envio via WebSocket /ws frase a frase sem esperar o texto inteiro.
 */
export async function streamTextSentencesToWs(
  fullText: string,
  streamId = `vs_${Date.now()}`
): Promise<{ streamId: string; totalChunks: number; firstAudioBase64: string }> {
  const clean = sanitizeForSpeech(fullText);
  if (!clean || !isSafeToSpeak(clean)) {
    return { streamId, totalChunks: 0, firstAudioBase64: '' };
  }

  // Separa sentenças respeitando abreviações comuns (Sr., Dr., Prof., etc.)
  const rawParts = clean
    .replace(/\b(Sr|Sra|Dr|Dra|Prof|Profa|Ex|Obs|etc)\./gi, '$1\u0000')
    .split(/(?<=[.!?])\s+/)
    .map((p) => p.replace(/\u0000/g, '.').trim())
    .filter(Boolean);

  // Agrupa fragmentos muito curtos (< 14 chars) à frase seguinte para naturalidade
  const sentences: string[] = [];
  let carry = '';
  for (const part of rawParts) {
    carry = carry ? `${carry} ${part}` : part;
    if (carry.length >= 14) {
      sentences.push(carry);
      carry = '';
    }
  }
  if (carry) {
    if (sentences.length > 0) {
      sentences[sentences.length - 1] += ` ${carry}`;
    } else {
      sentences.push(carry);
    }
  }

  const limited = sentences.slice(0, 8);
  let firstAudioBase64 = '';

  // Dispara síntese em paralelo, mas publica no /ws estritamente em ordem (0, 1, 2...)
  const synthesisPromises = limited.map((s) => synthesizeSentenceViaLocalApi(s));

  for (let i = 0; i < limited.length; i++) {
    const audioBase64 = await synthesisPromises[i];
    if (i === 0) firstAudioBase64 = audioBase64;
    broadcastVoiceChunk({
      type: 'voice_stream_chunk',
      streamId,
      seq: i,
      text: limited[i],
      audioBase64,
      mimeType: 'audio/mpeg',
      isFinal: i === limited.length - 1
    });
  }

  return { streamId, totalChunks: limited.length, firstAudioBase64 };
}

/**
 * Consome um AsyncIterable de tokens (OpenAI/Groq/DeepSeek stream: true),
 * segura os primeiros ~20 chars contra JSON/tool_call e sintetiza cada sentença ao vivo.
 */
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
      const audioBase64 = await synthesizeSentenceViaLocalApi(sentence);
      broadcastVoiceChunk({
        type: 'voice_stream_chunk',
        streamId,
        seq: currentSeq,
        text: sentence,
        audioBase64,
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

    // Buffer de segurança inicial (~20 chars) contra JSON ou tags de sistema
    if (!safetyChecked) {
      if (sentenceBuffer.trim().length < 20) continue;
      safetyChecked = true;
      if (!isSafeToSpeak(sentenceBuffer)) {
        abortedJson = true;
        continue;
      }
    }

    // Detecta fim de sentença para despacho imediato ao TTS
    const match = sentenceBuffer.match(/^([\s\S]{14,}?[.!?])(?:\s+([\s\S]*))?$/);
    if (match) {
      const readySentence = match[1].trim();
      sentenceBuffer = match[2] || '';
      enqueueSentence(readySentence, false);
    }
  }

  const tail = sentenceBuffer.trim();
  if (!abortedJson && tail && isSafeToSpeak(tail)) {
    enqueueSentence(tail, true);
  } else if (!abortedJson && seq > 0) {
    broadcastVoiceChunk({
      type: 'voice_stream_chunk',
      streamId,
      seq,
      text: '',
      audioBase64: '',
      mimeType: 'audio/mpeg',
      isFinal: true
    });
  }

  await chain;
  return { fullText, streamId, totalChunks: seq };
}
