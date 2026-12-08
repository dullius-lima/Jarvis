// src/services/vectorSearchService.ts
import {
  RAG_DEFAULT_THRESHOLD,
  cosineSimilarity,
  resolveTextEmbedding,
  searchVectorDocuments as hybridSearch
} from './ragService.js';

export interface SearchQueryPayload {
  queryText?: string;
  queryEmbedding?: number[];
  matchThreshold?: number;
  matchCount?: number;
  category?: string;
}

export const calculateCosineSimilarity = cosineSimilarity;
export const computeCosineSimilarity = cosineSimilarity;
export const generateEmbeddingVector = resolveTextEmbedding;

export async function searchVectorDocuments(params: SearchQueryPayload) {
  const matches = await hybridSearch({
    queryText: params.queryText || '',
    queryEmbedding: params.queryEmbedding,
    matchThreshold: params.matchThreshold ?? RAG_DEFAULT_THRESHOLD,
    matchCount: params.matchCount ?? 5,
    category: params.category
  });
  return { success: true, mode: 'hybrid_rag_rrf_v3', matches };
}
