import { callMcpServer, listMcpServerTools } from './mcpClientService.js';
// src/services/mcpHfService.ts

export interface HuggingFaceRequestPayload {
  model: string;
  apiKey?: string;
  prompt: string;
  parameters?: Record<string, any>;
  timeoutMs?: number;
}

export interface McpServerRequestPayload {
  serverUrl: string; // Ex: http://localhost:8000/mcp ou http://127.0.0.1:3001/rpc
  toolName?: string;
  method?: string;
  params?: Record<string, any>;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Executa inferência em modelos hospedados no Hugging Face Hub
 */
export async function queryHuggingFaceModel({
  model,
  apiKey,
  prompt,
  parameters = {},
  timeoutMs = 30000
}: HuggingFaceRequestPayload): Promise<string> {
  const token = apiKey || process.env.HUGGINGFACE_API_KEY || process.env.HF_TOKEN || '';
  const url = `https://api-inference.huggingface.co/models/${model}`;

  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-wait-for-model': 'true' // Garante que a API aguarde o carregamento se o modelo estiver em cold start
  };

  if (token) {
    requestHeaders.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify({
      inputs: prompt,
      parameters: {
        max_new_tokens: 500,
        temperature: 0.3,
        return_full_text: false,
        ...parameters
      }
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`[Hugging Face Error] Status ${response.status}: ${errorText}`);
  }

  const result = await response.json();

  // Tratamento dos diferentes formatos de retorno do Hub Hugging Face
  if (Array.isArray(result) && result[0]?.generated_text) {
    return result[0].generated_text.trim();
  }

  if (result && typeof result === 'object' && 'generated_text' in result) {
    return String(result.generated_text).trim();
  }

  return typeof result === 'string' ? result.trim() : JSON.stringify(result);
}

export async function executeMcpToolCall(payload: McpServerRequestPayload): Promise<any> {
  return await callMcpServer(payload);
}

export async function listMcpTools(serverUrl: string, headers: Record<string, string> = {}): Promise<any[]> {
  return await listMcpServerTools(serverUrl, headers, 10000);
}
