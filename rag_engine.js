'use strict';
/**
 * rag_engine.js — Motor RAG Híbrido Local y Persistente para ULTRÓN (Zero External Dependencies)
 *
 * - Lee la biblioteca científica persistente del Documento Maestro v1.1 (SQLite + índice SVD/LSA + BM25).
 * - Búsqueda híbrida: Similitud semántica coseno (embeddings locales palabra + char_wb 3-5 -> SVD)
 *   + relevancia léxica BM25 + refuerzo de entidades/autores/códigos.
 * - Separación estricta de licencias: SOLO recupera fragmentos con license_status === 'authorized'.
 * - Guardia de materiales restringidos: verifica primero si existe una fuente independiente autorizada;
 *   de lo contrario, informa la limitación sin recuperar ni fabricar contenido restringido.
 * - No afecta conversaciones generales de propósito general.
 */

const fs = require('fs');
const path = require('path');

const KNOWLEDGE_DIR = path.join(__dirname, 'knowledge');
const SQLITE_PATH = path.join(KNOWLEDGE_DIR, 'ultron_knowledge.sqlite');
const INDEX_PATH = path.join(KNOWLEDGE_DIR, 'rag_index.json');

const SPANISH_STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a',
  'en', 'con', 'por', 'para', 'sin', 'sobre', 'entre', 'hasta', 'desde', 'hacia',
  'y', 'o', 'u', 'e', 'ni', 'que', 'cual', 'cuales', 'como', 'cuando', 'donde',
  'es', 'son', 'fue', 'fueron', 'era', 'eran', 'ser', 'esta', 'estan', 'este',
  'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'su', 'sus', 'se',
  'le', 'les', 'lo', 'me', 'te', 'nos', 'mas', 'pero', 'sino', 'tambien', 'muy',
  'ya', 'si', 'no', 'algunos', 'algunas', 'todo', 'toda', 'todos', 'todas',
  'the', 'of', 'and', 'in', 'to', 'for', 'on', 'with', 'from', 'by', 'as', 'an'
]);

const SYNONYM_MAP = {
  khipu: 'quipu',
  khipus: 'quipus',
  khipukamayuq: 'quipucamayoc',
  khipukamayuqs: 'quipucamayoc',
  quipucamayo: 'quipucamayoc',
  huaranga: 'waranqa',
  huarangas: 'waranqas',
  pachaca: 'pachaka',
  pachacas: 'pachakas',
  inkawasi: 'incahuasi',
  huari: 'wari',
  inka: 'inca',
  inkas: 'incas',
  tawantinsuyu: 'tahuantinsuyo',
  colca: 'qollqa',
  colcas: 'qollqas',
  qollqas: 'qollqa',
  cumbi: 'qumpi',
  cumbicos: 'qumpi',
  mita: 'mit_a',
  "mit'a": 'mit_a'
};

const KHIPU_TOPIC_REGEX = new RegExp(
  '\\b(' +
  [
    'quipu', 'quipus', 'khipu', 'khipus', 'khipukamayuq', 'quipucamayoc',
    'huanuco', 'chupaycho', 'chupaychu', 'qu1001', 'qu10001', 'qu0001', 'qu0291',
    'puruchuco', 'incahuasi', 'inkawasi', 'leymebamba', 'paracas', 'ullujalla', 'collata', 'rapaz', 'tupicocha',
    'valle del santa', 'santa valley', 'revisita', '1670', '1549', '1562',
    'wari', 'huari', 'yupana', 'waranqa', 'huaranga', 'pachaka', 'pachaca', 'hunu', 'qollqa', 'puysu', 'qumpi',
    'ascher', 'urton', 'brezine', 'murra', 'locke', 'hyland', 'medrano', 'clindaniel', 'khosla',
    'alejo rojas', 'pereyra', 'conklin', 'splitstoser', 'salomon', 'brokaw', 'wassen', 'pasquale',
    'milillo', 'segura', 'guaman poma', 'garcilaso', 'calancha', 'cobo', 'acosta', 'xagua', 'lupaqa', 'wanka',
    'okr', 'open quipu', 'khipu field guide', 'iscc', 'top cord', 'top cords', 'subsidiaria', 'subsidiarias',
    'nudo', 'nudos', 'cuerda', 'cuerdas', 'torsion', 'anclaje', 'tahuantinsuyo', 'tawantinsuyu',
    'kh0\\d{2,3}', '18395875', '10472429', '18025748', '10023/33486', 'pmc12346260',
    'presentation\\.pdf', 'guia-reconstruir-un-quipu', '4\\.?000.*3\\.?880', '3\\.?880',
    'significado.*colores', 'hipotesis.*demostradas', 'fuentes.*respuestas', 'tus fuentes',
    'sistema decimal', 'base 10', 'base diez', 'desciframiento', 'mit.?a'
  ].join('|') +
  ')',
  'i'
);

let indexData = null;
let loadError = null;
let loadedAt = null;

function stripAccents(str) {
  return String(str || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function normalizeText(text) {
  let s = stripAccents(text).toLowerCase();
  s = s.replace(/mit['’]a/g, 'mit_a');
  s = s.replace(/[^a-z0-9_.\-/:]+/g, ' ');
  const out = [];
  for (const raw of s.split(/\s+/)) {
    const clean = raw.replace(/^[.\-:/]+|[.\-:/]+$/g, '');
    if (!clean) continue;
    out.push(SYNONYM_MAP[clean] || clean);
  }
  return out.join(' ');
}

function tokenizeBm25(text) {
  const norm = normalizeText(text);
  const toks = norm.match(/[a-z0-9_]+/g) || [];
  return toks.filter(t => t.length >= 2 && !SPANISH_STOPWORDS.has(t));
}

function extractWordNgrams(normText) {
  const toks = normText.match(/[a-z0-9_]{2,}/g) || [];
  const counts = Object.create(null);
  for (let i = 0; i < toks.length; i++) {
    const u = toks[i];
    counts[u] = (counts[u] || 0) + 1;
    if (i + 1 < toks.length) {
      const bi = u + ' ' + toks[i + 1];
      counts[bi] = (counts[bi] || 0) + 1;
    }
  }
  return counts;
}

function extractCharWbNgrams(normText) {
  const counts = Object.create(null);
  const words = normText.split(/\s+/).filter(Boolean);
  for (const w of words) {
    const padded = ' ' + w + ' ';
    const L = padded.length;
    for (let n = 3; n <= 5; n++) {
      if (L < n) continue;
      for (let i = 0; i <= L - n; i++) {
        const ng = padded.slice(i, i + n);
        counts[ng] = (counts[ng] || 0) + 1;
      }
    }
  }
  return counts;
}

function embedQueryLocal(queryText) {
  if (!indexData || !indexData.embedding) return null;
  const { dim, char_weight, word_vocab, char_vocab } = indexData.embedding;
  const norm = normalizeText(queryText);

  // Build sublinear TF-IDF weights matching scikit-learn TfidfVectorizer(sublinear_tf=True, norm='l2')
  const wordCounts = extractWordNgrams(norm);
  const wordVals = [];
  let wordSq = 0;
  for (const term of Object.keys(wordCounts)) {
    const entry = word_vocab[term];
    if (!entry) continue;
    const w = (1 + Math.log(wordCounts[term])) * entry[0];
    wordVals.push([entry[1], w]);
    wordSq += w * w;
  }
  const wordNorm = Math.sqrt(wordSq) || 1;

  const charCounts = extractCharWbNgrams(norm);
  const charVals = [];
  let charSq = 0;
  for (const term of Object.keys(charCounts)) {
    const entry = char_vocab[term];
    if (!entry) continue;
    const w = (1 + Math.log(charCounts[term])) * entry[0];
    charVals.push([entry[1], w]);
    charSq += w * w;
  }
  const charNorm = Math.sqrt(charSq) || 1;

  // Combine with exact char_weight and L2 normalize in combined TF-IDF space, then project via SVD
  const combNorm = Math.sqrt((wordSq > 0 ? 1 : 0) + (charSq > 0 ? char_weight * char_weight : 0)) || 1;
  const dense = new Float64Array(dim);

  for (const [proj, w] of wordVals) {
    const scaled = (w / wordNorm) / combNorm;
    for (let d = 0; d < dim; d++) dense[d] += scaled * proj[d];
  }
  for (const [proj, w] of charVals) {
    const scaled = ((w / charNorm) * char_weight) / combNorm;
    for (let d = 0; d < dim; d++) dense[d] += scaled * proj[d];
  }

  let dSq = 0;
  for (let d = 0; d < dim; d++) dSq += dense[d] * dense[d];
  const dNorm = Math.sqrt(dSq);
  if (dNorm > 1e-12) {
    for (let d = 0; d < dim; d++) dense[d] /= dNorm;
  }
  return dense;
}

function cosineDot(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function scoreBm25(queryTokens, chunk, bm25Cfg) {
  if (!queryTokens.length || !chunk.tf) return 0;
  const k1 = 1.5;
  const b = 0.75;
  const avgdl = bm25Cfg.avgdl || 120;
  const idfMap = bm25Cfg.idf || {};
  const dl = chunk.doc_len || avgdl;
  let score = 0;
  for (const tok of queryTokens) {
    const tf = chunk.tf[tok];
    if (!tf) continue;
    const idf = idfMap[tok] || 0.5;
    score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl))));
  }
  return score;
}

function computeEntityBoost(normQuery, rawQuery, chunk) {
  let boost = 0;
  const rawLow = stripAccents(rawQuery).toLowerCase();
  for (const kw of (chunk.keywords || [])) {
    const kn = stripAccents(kw).toLowerCase();
    if (!kn) continue;
    if (rawLow.includes(kn) || normQuery.includes(normalizeText(kn))) {
      boost += kn.includes(' ') ? 0.42 : 0.22;
    }
  }
  for (const auth of (chunk.authors || [])) {
    const parts = stripAccents(auth).toLowerCase().split(/\s+/).filter(p => p.length >= 4);
    const surname = parts[parts.length - 1];
    if (surname && rawLow.includes(surname)) boost += 0.28;
  }
  const catNorm = stripAccents(chunk.category_title || '').toLowerCase();
  if (catNorm && rawLow.includes(catNorm)) boost += 0.35;
  return Math.min(1.5, boost);
}

function reload() {
  try {
    if (!fs.existsSync(INDEX_PATH)) {
      indexData = null;
      loadError = `Falta ${INDEX_PATH}. Ejecute: python knowledge/build_rag_index.py`;
      return false;
    }
    const raw = fs.readFileSync(INDEX_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    // Double-check license guard at load time: strip any chunk not explicitly authorized
    parsed.chunks = (parsed.chunks || []).filter(c => c.license_status === 'authorized');
    indexData = parsed;
    loadError = null;
    loadedAt = new Date().toISOString();
    return true;
  } catch (err) {
    indexData = null;
    loadError = err && err.message ? err.message : 'Error cargando rag_index.json';
    return false;
  }
}

function getStatus() {
  const sqliteExists = fs.existsSync(SQLITE_PATH);
  const indexExists = fs.existsSync(INDEX_PATH);
  return {
    ready: !!indexData,
    persistent: sqliteExists && indexExists,
    error: loadError,
    loadedAt,
    schemaVersion: indexData && indexData.meta ? indexData.meta.schema_version : null,
    documentTitle: indexData && indexData.meta ? indexData.meta.document_title : null,
    categoriesCount: indexData && indexData.categories ? indexData.categories.length : 0,
    authorizedChunksCount: indexData && indexData.chunks ? indexData.chunks.length : 0,
    restrictedExcludedCount: indexData && indexData.restricted_materials ? indexData.restricted_materials.length : 0,
    embeddingModel: indexData && indexData.meta ? indexData.meta.embedding_model : null,
    embeddingDim: indexData && indexData.embedding ? indexData.embedding.dim : 0,
    sqlitePath: 'knowledge/ultron_knowledge.sqlite',
    sqliteBytes: sqliteExists ? fs.statSync(SQLITE_PATH).size : 0,
    indexBytes: indexExists ? fs.statSync(INDEX_PATH).size : 0,
    builtAtUtc: indexData && indexData.meta ? indexData.meta.built_at_utc : null
  };
}

function isKhipuQuery(query) {
  const clean = stripAccents(query || '').toLowerCase();
  if (!clean.trim()) return false;
  return KHIPU_TOPIC_REGEX.test(clean);
}

function checkRestrictedMaterials(query) {
  if (!indexData || !Array.isArray(indexData.restricted_materials)) return [];
  const low = stripAccents(query || '').toLowerCase();
  const hits = [];
  for (const item of indexData.restricted_materials) {
    const patterns = item.match_patterns || [];
    const matched = patterns.some(pat => {
      try { return new RegExp(pat, 'i').test(low); } catch (_) { return false; }
    });
    if (matched) {
      const indepIds = item.independent_authorized_chunk_ids || [];
      const indepChunks = (indexData.chunks || []).filter(c => indepIds.includes(c.id));
      hits.push({
        id: item.id,
        title: item.title,
        license: item.license,
        doi_url: item.doi_url || '',
        source_url: item.source_url || '',
        restriction_message: item.restriction_message,
        hasIndependentAuthorizedSource: indepChunks.length > 0,
        independentSources: indepChunks.map(c => ({ id: c.id, title: c.title, sources: c.sources }))
      });
    }
  }
  return hits;
}

function retrieve(query, options = {}) {
  if (!indexData) reload();
  const topK = Math.max(1, Math.min(8, Number(options.topK) || 4));
  const q = String(query || '').trim();
  const domainMatch = isKhipuQuery(q);
  const restrictedHits = checkRestrictedMaterials(q);

  if (!indexData || !q) {
    return {
      ok: !!indexData,
      isKhipuTopic: domainMatch || restrictedHits.length > 0,
      query: q,
      restrictedHits,
      hits: [],
      promptContext: ''
    };
  }

  // If clearly general conversation (not khipu-related and not restricted), skip RAG injection
  if (!domainMatch && restrictedHits.length === 0 && !options.force) {
    return {
      ok: true,
      isKhipuTopic: false,
      query: q,
      restrictedHits: [],
      hits: [],
      promptContext: ''
    };
  }

  const normQ = normalizeText(q);
  const qTokens = tokenizeBm25(q);
  const qVec = embedQueryLocal(q);

  // Score ONLY authorized chunks
  const rawScored = indexData.chunks.map(chunk => {
    const sem = qVec ? Math.max(0, cosineDot(qVec, chunk.vec)) : 0;
    const bm25Raw = scoreBm25(qTokens, chunk, indexData.bm25);
    const ent = computeEntityBoost(normQ, q, chunk);
    return { chunk, sem, bm25Raw, ent };
  });

  const maxBm25 = rawScored.reduce((m, r) => Math.max(m, r.bm25Raw), 0) || 1;
  const scored = rawScored.map(r => {
    const bm25Norm = r.bm25Raw / maxBm25;
    const entNorm = Math.min(1, r.ent / 1.0);
    const total = (0.42 * r.sem) + (0.38 * bm25Norm) + (0.20 * entNorm);
    return {
      id: r.chunk.id,
      category_num: r.chunk.category_num,
      category_title: r.chunk.category_title,
      title: r.chunk.title,
      score: Number(total.toFixed(4)),
      semantic_score: Number(r.sem.toFixed(4)),
      bm25_score: Number(bm25Norm.toFixed(4)),
      entity_boost: Number(entNorm.toFixed(4)),
      license_status: r.chunk.license_status,
      license_type: r.chunk.license_type,
      verification_status: r.chunk.verification_status,
      epistemic_tags: r.chunk.epistemic_tags,
      authors: r.chunk.authors,
      years: r.chunk.years,
      sources: r.chunk.sources,
      dois_urls: r.chunk.dois_urls,
      observed_facts: r.chunk.observed_facts,
      author_interpretations: r.chunk.author_interpretations,
      unverified_hypotheses: r.chunk.unverified_hypotheses
    };
  });

  scored.sort((a, b) => b.score - a.score);

  // Ensure any independent authorized chunks referenced by a restricted hit are included at top
  const selected = [];
  const seen = new Set();
  for (const rh of restrictedHits) {
    for (const ind of (rh.independentSources || [])) {
      const found = scored.find(s => s.id === ind.id);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        selected.push(found);
      }
    }
  }
  for (const item of scored) {
    if (selected.length >= topK) break;
    if (!seen.has(item.id) && (item.score >= 0.14 || selected.length < 2)) {
      seen.add(item.id);
      selected.push(item);
    }
  }

  const promptContext = buildPromptContext(selected, restrictedHits);
  return {
    ok: true,
    isKhipuTopic: true,
    query: q,
    restrictedHits,
    hits: selected,
    promptContext
  };
}

function buildPromptContext(hits, restrictedHits) {
  const lines = [];
  lines.push('BIBLIOTECA CIENTÍFICA PERMANENTE DE ULTRÓN (Documento Maestro v1.1 · 25 Categorías · SOLO FUENTES AUTORIZADAS):');
  lines.push('REGLA EPISTEMOLÓGICA OBLIGATORIA: En tu respuesta distingue claramente entre (a) resultados observados respaldados por fuentes, (b) interpretaciones de los investigadores y (c) hipótesis aún no demostradas. Cita las fuentes/autores recuperados abajo. Si no hay evidencia suficiente, indícalo sin inventar.');

  if (restrictedHits && restrictedHits.length) {
    lines.push('AVISO ESTRICTO DE MATERIAL RESTRINGIDO / EMBARGADO:');
    for (const r of restrictedHits) {
      lines.push(`- [${r.id}] ${r.title} (${r.license}): ${r.restriction_message}`);
    }
    lines.push('- INSTRUCCIÓN: Informa explícitamente esta restricción/embargo sin recuperar ni fabricar contenido restringido; utiliza solo las fuentes independientes autorizadas si figuran abajo.');
  }

  if (hits && hits.length) {
    lines.push('FRAGMENTOS CIENTÍFICOS AUTORIZADOS RECUPERADOS:');
    for (const h of hits) {
      lines.push(
        `[${h.id} · Cat.${String(h.category_num).padStart(2, '0')} ${h.category_title} · score=${h.score}] ${h.title}\n` +
        `  - Resultado observado: ${h.observed_facts}\n` +
        `  - Interpretación académica: ${h.author_interpretations}\n` +
        `  - Hipótesis no verificada / límites: ${h.unverified_hypotheses}\n` +
        `  - Fuentes: ${(h.sources || []).join('; ')}` +
        ((h.dois_urls && h.dois_urls.length) ? ` | Enlaces/DOI: ${h.dois_urls.slice(0, 3).join(', ')}` : '')
      );
    }
  }
  return lines.join('\n');
}

function synthesizeGroundedAnswer(query, result, sirTitle = 'señor') {
  if (!result || !result.isKhipuTopic) return null;
  const parts = [];

  if (result.restrictedHits && result.restrictedHits.length) {
    const r = result.restrictedHits[0];
    parts.push(`Con todo respeto, ${sirTitle}, debo señalar una restricción de acceso y licencia: ${r.restriction_message}`);
    if (result.hits && result.hits.length) {
      const h = result.hits[0];
      parts.push(`Desde nuestra fuente independiente autorizada (${(h.sources || []).slice(0, 2).join('; ')}): ${h.observed_facts}`);
    }
    return parts.join(' ');
  }

  if (!result.hits || !result.hits.length) {
    return `Con todo respeto, ${sirTitle}, no dispongo de evidencia suficiente verificada en mi biblioteca científica permanente para responder esa consulta específica sin especular.`;
  }

  const top = result.hits[0];
  parts.push(`Con todo respeto, ${sirTitle}, basándome en mi biblioteca científica permanente (Categoría ${String(top.category_num).padStart(2, '0')}: ${top.category_title}):`);
  if (top.observed_facts) {
    parts.push(`Como resultado observado respaldado por fuentes: ${top.observed_facts}`);
  }
  if (top.author_interpretations) {
    parts.push(`Como interpretación académica: ${top.author_interpretations}`);
  }
  if (top.unverified_hypotheses) {
    parts.push(`Como hipótesis aún no demostrada o límite vigente: ${top.unverified_hypotheses}`);
  }
  const srcList = (top.sources || []).slice(0, 3).join('; ');
  if (srcList) {
    parts.push(`Fuentes consultadas: ${srcList}.`);
  }
  return parts.join(' ').replace(/\(\)/g, '');
}

// Initial load on require()
reload();

module.exports = {
  reload,
  getStatus,
  isKhipuQuery,
  checkRestrictedMaterials,
  retrieve,
  buildPromptContext,
  synthesizeGroundedAnswer,
  SQLITE_PATH,
  INDEX_PATH
};
