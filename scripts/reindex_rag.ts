import 'dotenv/config';
import { pool, isPgVectorAvailable } from '../src/config/database.js';
import { generateEmbeddingDetailed, vectorizeEpisodicMemory } from '../src/services/ragService.js';
import { vectorizeKnowledgeNode } from '../src/services/knowledgeGraphService.js';

async function main() {
  const probe = await generateEmbeddingDetailed('Teste de conectividade semantica JARVIS', 'RETRIEVAL_DOCUMENT');
  console.log(`🧪 Teste unitário -> modelo=${probe.model} | dim=${probe.vector.length}`);
  if (probe.model === 'fnv1a_fallback' || probe.model === 'empty') {
    console.error('❌ Abortado: o motor ainda caiu em fallback. Verifique a chave Gemini.');
    await pool.end();
    process.exit(1);
  }

  const hasVec = await isPgVectorAvailable();

  const ragRes = await pool.query(
    `SELECT id, content, COALESCE(metadata, '{}'::jsonb) AS metadata
     FROM vector_documents
     WHERE COALESCE(category, '') <> 'contatos'
       AND (embedding IS NULL OR COALESCE(metadata->>'embedding_model', '') <> $1)
     ORDER BY id ASC;`,
    [probe.model]
  );

  console.log(`📚 [RAG] ${ragRes.rows.length} registo(s) pendentes (pgvector=${hasVec})`);
  let ragOk = 0;
  let fallbacks = 0;

  for (const row of ragRes.rows) {
    const emb = await generateEmbeddingDetailed(String(row.content || ''), 'RETRIEVAL_DOCUMENT');
    if (emb.model === 'fnv1a_fallback') {
      fallbacks++;
      if (fallbacks >= 3) break;
      continue;
    }
    const newMeta = { ...(row.metadata || {}), embedding_model: emb.model, embedding_dim: emb.vector.length };
    const vecLit = `[${emb.vector.join(',')}]`;
    if (hasVec) {
      await pool.query('UPDATE vector_documents SET embedding = $1::vector, metadata = $2::jsonb WHERE id = $3;', [
        vecLit,
        JSON.stringify(newMeta),
        row.id
      ]);
    } else {
      await pool.query('UPDATE vector_documents SET embedding = $1, metadata = $2::jsonb WHERE id = $3;', [
        JSON.stringify(emb.vector),
        JSON.stringify(newMeta),
        row.id
      ]);
    }
    ragOk++;
    if (ragOk % 50 === 0) console.log(`   ... RAG ${ragOk}/${ragRes.rows.length}`);
    await new Promise((r) => setTimeout(r, 150));
  }

  const epRes = await pool.query(
    `SELECT id, titulo, conteudo
     FROM jarvis_episodic_memory
     WHERE (expires_at IS NULL OR expires_at > NOW())
       AND (embedding IS NULL OR COALESCE(metadata->>'embedding_model', '') <> $1)
     ORDER BY id ASC;`,
    [probe.model]
  );

  console.log(`⏳ [Médio Prazo] ${epRes.rows.length} memória(s) episódicas para vetorizar`);
  let epOk = 0;
  for (const row of epRes.rows) {
    const modelUsed = await vectorizeEpisodicMemory(Number(row.id), String(row.titulo || ''), String(row.conteudo || ''));
    if (modelUsed === probe.model) epOk++;
    await new Promise((r) => setTimeout(r, 150));
  }

  const kgRes = await pool.query(
    `SELECT entity_key, label, entity_type, COALESCE(properties, '{}'::jsonb) AS properties
     FROM knowledge_nodes
     WHERE embedding IS NULL OR COALESCE(embedding_model, '') <> $1
     ORDER BY id ASC;`,
    [probe.model]
  );

  console.log(`🕸️ [Grafo] ${kgRes.rows.length} nó(s) relacionais para vetorizar`);
  let kgOk = 0;
  for (const row of kgRes.rows) {
    const modelUsed = await vectorizeKnowledgeNode(
      String(row.entity_key),
      String(row.label || row.entity_key),
      String(row.entity_type || 'geral'),
      row.properties || {}
    );
    if (modelUsed === probe.model) kgOk++;
    await new Promise((r) => setTimeout(r, 150));
  }

  console.log(`✅ Reindexação Unificada concluída -> RAG: ${ragOk} | Médio Prazo: ${epOk} | Grafo: ${kgOk} | Fallbacks: ${fallbacks}`);
  await pool.end();
}

main().catch((e) => {
  console.error('❌ Erro:', e?.message || e);
  process.exit(1);
});
