// src/services/documentLoaderService.ts
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { KNOWLEDGE_VAULT_DIR } from './trainingDatasetService.js';
import { ingestDocument } from './ragService.js';
import { pool } from '../config/database.js';

export interface DocumentUploadPayload {
  fileName: string;
  fileType?: 'pdf' | 'csv' | 'docx' | 'pptx' | 'txt' | 'md' | 'json' | 'html' | string;
  contentBase64?: string;
  rawText?: string;
  category?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  replaceExisting?: boolean;
}

function decodeXmlEntities(text: string): string {
  return (text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Divide um texto longo em blocos menores (chunks) com sobreposição (overlap)
 */

function sanitizeVaultSlug(raw: string): string {
  return String(raw || 'geral')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'geral';
}

function saveDocumentToVault(fileName: string, category: string, rawBuf: Buffer, cleanText: string) {
  const safeCat = sanitizeVaultSlug(category || 'geral');
  const safeName = sanitizeVaultSlug(fileName || 'documento.txt');
  const catDir = path.join(KNOWLEDGE_VAULT_DIR, safeCat);
  fs.mkdirSync(catDir, { recursive: true });
  const sha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
  const rawPath = path.join(catDir, safeName);
  const cleanPath = path.join(catDir, `${safeName}.clean.md`);
  fs.writeFileSync(rawPath, rawBuf);
  fs.writeFileSync(cleanPath, `# ${fileName}\nCategoria: ${category}\nSHA256: ${sha256}\n\n${cleanText}`, 'utf8');
  return {
    sha256,
    vaultRawPath: `${safeCat}/${safeName}`,
    vaultCleanPath: `${safeCat}/${safeName}.clean.md`
  };
}

function detectSectionHeading(chunk: string, fallback: string): string {
  const lines = String(chunk || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const line of lines.slice(0, 4)) {
    if (/^#{1,4}\s+.{3,90}$/.test(line)) return line.replace(/^#+\s*/, '').trim();
    if (/^(cap[ií]tulo|se[cç][aã]o|parte|m[oó]dulo|unidade|\d+\.\s+[A-ZÀ-Ý]).{2,90}$/i.test(line)) return line.slice(0, 90);
    if (line.length >= 4 && line.length <= 75 && line === line.toUpperCase() && /[A-ZÀ-Ý]{3,}/.test(line) && !/^[\d\W]+$/.test(line)) return line;
  }
  return fallback;
}

export function splitTextIntoChunks(
  text: string,
  chunkSize = 1000,
  chunkOverlap = 150
): string[] {
  const cleanText = (text || '').replace(/\r\n/g, '\n').trim();
  if (!cleanText) return [];
  if (cleanText.length <= chunkSize) return [cleanText];

  const chunks: string[] = [];
  let startIndex = 0;
  const safeOverlap = Math.min(chunkOverlap, Math.floor(chunkSize / 2));

  while (startIndex < cleanText.length) {
    let endIndex = startIndex + chunkSize;

    if (endIndex < cleanText.length) {
      const nextParagraph = cleanText.lastIndexOf('\n\n', endIndex);
      const nextLine = cleanText.lastIndexOf('\n', endIndex);
      const nextPeriod = cleanText.lastIndexOf('. ', endIndex);
      const nextSpace = cleanText.lastIndexOf(' ', endIndex);

      if (nextParagraph > startIndex + chunkSize * 0.5) {
        endIndex = nextParagraph + 2;
      } else if (nextLine > startIndex + chunkSize * 0.5) {
        endIndex = nextLine + 1;
      } else if (nextPeriod > startIndex + chunkSize * 0.5) {
        endIndex = nextPeriod + 2;
      } else if (nextSpace > startIndex + chunkSize * 0.5) {
        endIndex = nextSpace + 1;
      }
    }

    const chunk = cleanText.slice(startIndex, endIndex).trim();
    if (chunk) chunks.push(chunk);

    startIndex = endIndex - safeOverlap;
    if (startIndex >= cleanText.length || endIndex >= cleanText.length) break;
  }

  return chunks;
}

/**
 * Parser CSV compatível com campos entre aspas (RFC-4180)
 */
function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

/**
 * Converte CSV em blocos semânticos "Coluna: Valor | Coluna2: Valor2"
 */
export function parseCsvToSemanticText(csvContent: string, fileName: string): string {
  const lines = (csvContent || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return '';

  const firstLine = lines[0];
  const delimiter = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
  const headers = splitCsvLine(firstLine, delimiter).map((h) => h.replace(/^["']|["']$/g, '').trim());
  const semanticRows: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = splitCsvLine(lines[i], delimiter).map((v) => v.replace(/^["']|["']$/g, '').trim());
    const pairs: string[] = [];

    for (let j = 0; j < headers.length; j++) {
      const colName = headers[j] || `Coluna_${j + 1}`;
      const colVal = values[j] ?? '';
      if (colVal !== '') pairs.push(`${colName}: ${colVal}`);
    }

    if (pairs.length > 0) {
      semanticRows.push(`[Planilha ${fileName} - Linha ${i}] ${pairs.join(' | ')}`);
    }
  }

  return semanticRows.join('\n');
}

/**
 * Leitor ZIP nativo via zlib (usado por .docx e .pptx sem dependências externas)
 */
function readZipXmlEntries(
  buf: Buffer,
  filterFn: (entryName: string) => boolean
): Array<{ name: string; xml: string }> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Arquivo Office/ZIP inválido (EOCD não encontrado).');

  let cur = buf.readUInt32LE(eocd + 16);
  const entries = buf.readUInt16LE(eocd + 10);
  const found: Array<{ name: string; xml: string }> = [];

  for (let i = 0; i < entries && cur + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cur) !== 0x02014b50) break;
    const comp = buf.readUInt16LE(cur + 10);
    const cSize = buf.readUInt32LE(cur + 20);
    const fnLen = buf.readUInt16LE(cur + 28);
    const exLen = buf.readUInt16LE(cur + 30);
    const cmLen = buf.readUInt16LE(cur + 32);
    const lOff = buf.readUInt32LE(cur + 42);
    const name = buf.toString('utf8', cur + 46, cur + 46 + fnLen);

    if (filterFn(name)) {
      const start = lOff + 30 + buf.readUInt16LE(lOff + 26) + buf.readUInt16LE(lOff + 28);
      const slice = buf.subarray(start, start + cSize);
      const xml = comp === 0 ? slice.toString('utf8') : zlib.inflateRawSync(slice).toString('utf8');
      found.push({ name, xml });
    }
    cur += 46 + fnLen + exLen + cmLen;
  }

  return found;
}

function extractDocxXml(buf: Buffer): string {
  const entries = readZipXmlEntries(buf, (n) => n === 'word/document.xml');
  if (entries.length === 0) throw new Error('Texto não encontrado em word/document.xml do DOCX.');
  return decodeXmlEntities(
    entries[0].xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:tc>/g, ' | ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractPptxXml(buf: Buffer): string {
  const entries = readZipXmlEntries(buf, (n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n));
  if (entries.length === 0) throw new Error('Nenhum slide encontrado dentro do PPTX.');

  entries.sort((a, b) => {
    const na = Number(a.name.match(/slide(\d+)\.xml/i)?.[1] || 0);
    const nb = Number(b.name.match(/slide(\d+)\.xml/i)?.[1] || 0);
    return na - nb;
  });

  return entries
    .map((entry, idx) => {
      const slideNum = entry.name.match(/slide(\d+)\.xml/i)?.[1] || String(idx + 1);
      const clean = decodeXmlEntities(
        entry.xml
          .replace(/<\/a:p>/g, '\n')
          .replace(/<[^>]+>/g, '')
      )
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return clean ? `[Slide ${slideNum}]\n${clean}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function extractHtmlText(rawHtml: string): string {
  return decodeXmlEntities(
    (rawHtml || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(p|div|h[1-6]|li|tr|br)\s*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extrai texto de um Buffer PDF com suporte total a pdf-parse v2 (PDFParse) e v1
 */
async function extractTextFromPdfBuffer(buffer: Buffer): Promise<string> {
  try {
    const pdfMod: any = await import('pdf-parse');
    const PDFParseClass = pdfMod?.PDFParse || pdfMod?.default?.PDFParse;

    // 1. pdf-parse v2.x (API de classe)
    if (typeof PDFParseClass === 'function') {
      const parser = new PDFParseClass({ data: buffer });
      try {
        const res = await parser.getText();
        const txt = String(res?.text || '').trim();
        if (txt.length > 0) return txt;
      } finally {
        if (typeof parser.destroy === 'function') {
          await parser.destroy().catch(() => {});
        }
      }
    }

    // 2. pdf-parse v1.x (API de função)
    const legacyFn = typeof pdfMod?.default === 'function' ? pdfMod.default : typeof pdfMod === 'function' ? pdfMod : null;
    if (legacyFn) {
      const data = await legacyFn(buffer);
      const txt = String(data?.text || '').trim();
      if (txt.length > 0) return txt;
    }
  } catch (err: any) {
    console.warn(`⚠️ [DocumentLoader] Falha no pdf-parse: ${err?.message || err}`);
  }

  // 3. Fallback nativo de streams de texto PDF não comprimidos
  const rawLatin1 = buffer.toString('latin1');
  const matches = rawLatin1.match(/\(([^()]+)\)/g) || [];
  const extracted = matches
    .map((m) => m.slice(1, -1))
    .filter((str) => /[a-zA-ZÀ-ÿ0-9]{2,}/.test(str))
    .join(' ');

  if (extracted.trim().length > 20) return extracted;

  throw new Error(
    'Não foi possível extrair texto do PDF. Se for um PDF escaneado (imagem), converta com OCR antes de enviar.'
  );
}

/**
 * Processa o arquivo (PDF, DOCX, PPTX, CSV, TXT, MD, JSON, HTML, código), divide em chunks e salva no RAG
 */
export async function processAndIngestDocument(payload: DocumentUploadPayload) {
  const {
    fileName,
    fileType,
    contentBase64,
    rawText,
    category = 'geral',
    chunkSize = 1000,
    chunkOverlap = 150,
    replaceExisting = true
  } = payload;

  const ext = (fileType || fileName.split('.').pop() || 'txt').toLowerCase().replace('.', '');
  let extractedText = '';

  if (rawText && rawText.trim().length > 0) {
    extractedText =
      ext === 'csv'
        ? parseCsvToSemanticText(rawText, fileName)
        : ext === 'html' || ext === 'htm'
          ? extractHtmlText(rawText)
          : rawText;
  } else if (contentBase64) {
    const cleanBase64 = contentBase64.replace(/^data:.*?;base64,/, '');
    const fileBuffer = Buffer.from(cleanBase64, 'base64');

    if (ext === 'pdf') {
      extractedText = await extractTextFromPdfBuffer(fileBuffer);
    } else if (ext === 'docx') {
      extractedText = extractDocxXml(fileBuffer);
    } else if (ext === 'pptx') {
      extractedText = extractPptxXml(fileBuffer);
    } else if (ext === 'csv') {
      extractedText = parseCsvToSemanticText(fileBuffer.toString('utf8'), fileName);
    } else if (ext === 'html' || ext === 'htm') {
      extractedText = extractHtmlText(fileBuffer.toString('utf8'));
    } else if (ext === 'json') {
      const jsonRaw = fileBuffer.toString('utf8');
      try {
        extractedText = JSON.stringify(JSON.parse(jsonRaw), null, 2);
      } catch {
        extractedText = jsonRaw;
      }
    } else {
      extractedText = fileBuffer.toString('utf8');
    }
  } else {
    throw new Error('Nenhum conteúdo (contentBase64 ou rawText) foi enviado para processamento.');
  }

  if (!extractedText || extractedText.trim().length === 0) {
    throw new Error(`Não foi possível extrair texto legível do arquivo "${fileName}".`);
  }

  // Substituição limpa: remove chunks antigos do mesmo arquivo antes de reindexar
  let replacedChunks = 0;
  if (replaceExisting) {
    const delRes = await pool
      .query("DELETE FROM vector_documents WHERE metadata->>'fileName' = $1;", [fileName])
      .catch(() => ({ rowCount: 0 }));
    replacedChunks = delRes.rowCount || 0;
  }

  const rawVaultBuf = contentBase64
    ? Buffer.from(contentBase64.replace(/^data:.*?;base64,/, ''), 'base64')
    : Buffer.from(rawText || extractedText, 'utf8');
  const vaultMeta = saveDocumentToVault(fileName, category, rawVaultBuf, extractedText);

  const chunks = splitTextIntoChunks(extractedText, chunkSize, chunkOverlap);
  const ingestedIds: number[] = [];
  let storageMode = 'pgvector';
  let embeddingModel = 'unknown';
  let currentSection = 'Início';

  for (let i = 0; i < chunks.length; i++) {
    currentSection = detectSectionHeading(chunks[i], currentSection);
    const chunkContent = `[Documento: ${fileName} | Seção: ${currentSection} | Parte ${i + 1}/${chunks.length}]\n${chunks[i]}`;
    const result: any = await ingestDocument({
      content: chunkContent,
      metadata: {
        source: 'document_loader',
        title: `${fileName} (${i + 1}/${chunks.length})`,
        fileName,
        fileType: ext,
        category,
        section: currentSection,
        sha256: vaultMeta.sha256,
        vaultRawPath: vaultMeta.vaultRawPath,
        vaultCleanPath: vaultMeta.vaultCleanPath,
        chunkIndex: i + 1,
        totalChunks: chunks.length,
        uploadedAt: new Date().toISOString()
      }
    });

    const docId = result?.id ?? result?.documentId;
    if (docId) ingestedIds.push(Number(docId));
    if (result?.mode) storageMode = result.mode;
    if (result?.embeddingModel) embeddingModel = result.embeddingModel;
  }

  return {
    success: true,
    fileName,
    fileType: ext,
    category,
    replacedChunks,
    totalCharacters: extractedText.length,
    totalChunks: chunks.length,
    ingestedDocumentIds: ingestedIds,
    storageMode,
    embeddingModel
  };
}

export async function listIngestedDocuments(limit = 50) {
  const result = await pool.query(
    `SELECT id, title, category, LEFT(content, 220) AS preview, metadata, created_at
     FROM vector_documents
     ORDER BY id DESC
     LIMIT $1;`,
    [limit]
  );
  return result.rows;
}

export async function deleteIngestedDocument(id: number) {
  await pool.query('DELETE FROM vector_documents WHERE id = $1;', [id]);
  return { success: true, deletedId: id };
}

export async function deleteIngestedDocumentByFileName(fileName: string) {
  const res = await pool.query("DELETE FROM vector_documents WHERE metadata->>'fileName' = $1;", [fileName]);
  return { success: true, fileName, deletedChunks: res.rowCount || 0 };
}
