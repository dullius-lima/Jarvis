import 'dotenv/config';
import { pool, isPgVectorAvailable } from '../src/config/database.js';
import { generateEmbeddingDetailed } from '../src/services/ragService.js';

async function main() {
  const probe = await generateEmbeddingDetailed('Teste de conectividade semantica JARVIS', 'RETRIEVAL_DOCUMENT');
  console.log(`🧪 Teste unitário -> modelo=${probe.model} | dim=${probe.vector.length}`);
  if (probe.model === 'fnv1a_fallback' || probe.model === 'empty') {
    console.error('❌ Abortado: o motor ainda caiu em fallback. Verifique o aviso HTTP acima.');
    await pool.end();
    process.exit(1);
  }

  const hasVec = await isPgVectorAvailable();
  const res = await pool.query(`
    SELECT id, content, COALESCE(metadata, '{}'::jsonb) AS metadata
    FROM vector_documents
    WHERE COALESCE(category, '') <> 'contatos'
      AND (embedding IS NULL OR COALESCE(metadata->>'embedding_model', '') <> $1)
    ORDER BY id ASC;
  `, [probe.model]);

  console.log(`🔎 A reindexar ${res.rows.length} registo(s) de conhecimento (pgvector=${hasVec}, contatos ignorados)`);
  let okNeural = 0;
  let fallback = 0;

  for (const row of res.rows) {
    const emb = await generateEmbeddingDetailed(String(row.content || ''), 'RETRIEVAL_DOCUMENT');
    if (emb.model === 'fnv1a_fallback') {
      fallback++;
      if (fallback >= 3) {
        console.error('❌ 3 fallbacks seguidos (possível rate limit). A interromper para retomar depois.');
        break;
      }
      continue;
    }

    const newMeta = { ...(row.metadata || {}), embedding_model: emb.model, embedding_dim: emb.vector.length };
    const vecLit = `[${emb.vector.join(',')}]`;

    if (hasVec) {
      await pool.query(
        'UPDATE vector_documents SET embedding = $1::vector, metadata = $2::jsonb WHERE id = $3;',
        [vecLit, JSON.stringify(newMeta), row.id]
      );
    } else {
      await pool.query(
        'UPDATE vector_documents SET embedding = $1, metadata = $2::jsonb WHERE id = $3;',
        [JSON.stringify(emb.vector), JSON.stringify(newMeta), row.id]
      );
    }
    okNeural++;
    if (okNeural % 50 === 0) console.log(`   ... ${okNeural}/${res.rows.length} indexados`);
    await new Promise((r) => setTimeout(r, 180));
  }

  console.log(`✅ Reindexação concluída: ${okNeural} neurais | ${fallback} fallback`);
  await pool.end();
}

main().catch((e) => {
  console.error('❌ Erro:', e?.message || e);
  process.exit(1);
});
