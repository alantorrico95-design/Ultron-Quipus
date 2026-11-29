#!/usr/bin/env python3
"""
ULTRÓN — Indexador Persistente de Biblioteca Científica (SQLite 3 + Embeddings Locales SVD/LSA + BM25)
Usa EXCLUSIVAMENTE librerías ya instaladas en el sistema: sqlite3 (stdlib), numpy y scikit-learn.
- Cero descargas, cero instalaciones, cero APIs de pago.
- Separa y excluye estrictamente los materiales restringidos del índice de recuperación RAG.
- Re-ejecutable en cualquier momento para actualizar la base científica permanente:
    python knowledge/build_rag_index.py
"""

import hashlib
import json
import math
import os
import re
import sqlite3
import unicodedata
from datetime import datetime, timezone

import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SOURCE_JSON = os.path.join(BASE_DIR, "khipu_knowledge_v1_1.json")
SQLITE_PATH = os.path.join(BASE_DIR, "ultron_knowledge.sqlite")
INDEX_JSON = os.path.join(BASE_DIR, "rag_index.json")

SPANISH_STOPWORDS = {
    "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al", "a",
    "en", "con", "por", "para", "sin", "sobre", "entre", "hasta", "desde", "hacia",
    "y", "o", "u", "e", "ni", "que", "cual", "cuales", "como", "cuando", "donde",
    "es", "son", "fue", "fueron", "era", "eran", "ser", "esta", "estan", "este",
    "esta", "estos", "estas", "ese", "esa", "esos", "esas", "su", "sus", "se",
    "le", "les", "lo", "me", "te", "nos", "mas", "pero", "sino", "tambien", "muy",
    "ya", "si", "no", "algunos", "algunas", "todo", "toda", "todos", "todas",
    "the", "of", "and", "in", "to", "for", "on", "with", "from", "by", "as", "an"
}

SYNONYM_MAP = {
    "khipu": "quipu",
    "khipus": "quipus",
    "khipukamayuq": "quipucamayoc",
    "khipukamayuqs": "quipucamayoc",
    "quipucamayo": "quipucamayoc",
    "huaranga": "waranqa",
    "huarangas": "waranqas",
    "pachaca": "pachaka",
    "pachacas": "pachakas",
    "inkawasi": "incahuasi",
    "huari": "wari",
    "inka": "inca",
    "inkas": "incas",
    "tawantinsuyu": "tahuantinsuyo",
    "colca": "qollqa",
    "colcas": "qollqas",
    "qollqas": "qollqa",
    "cumbi": "qumpi",
    "cumbicos": "qumpi",
    "mita": "mit_a",
    "mit'a": "mit_a",
}


def strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def normalize_text(text: str) -> str:
    s = strip_accents(str(text or "")).lower()
    s = s.replace("mit'a", "mit_a").replace("mit’a", "mit_a")
    s = re.sub(r"[^a-z0-9_.\-/:]+", " ", s)
    tokens = []
    for tok in s.split():
        clean = tok.strip(".-:/")
        if not clean:
            continue
        tokens.append(SYNONYM_MAP.get(clean, clean))
    return " ".join(tokens)


def tokenize_bm25(text: str) -> list[str]:
    norm = normalize_text(text)
    toks = re.findall(r"[a-z0-9_]+", norm)
    return [t for t in toks if len(t) >= 2 and t not in SPANISH_STOPWORDS]


def build_chunk_full_text(ch: dict) -> str:
    parts = [
        f"Categoría {ch['category_num']:02d}: {ch['category_title']}",
        f"Tema: {ch['title']}",
        f"Autores: {', '.join(ch.get('authors', []))}",
        f"Años: {', '.join(ch.get('years', []))}",
        f"Palabras clave: {', '.join(ch.get('keywords', []))}",
        f"Resultados observados: {ch.get('observed_facts', '')}",
        f"Interpretaciones académicas: {ch.get('author_interpretations', '')}",
        f"Hipótesis no verificadas: {ch.get('unverified_hypotheses', '')}",
        f"Fuentes: {'; '.join(ch.get('sources', []))}",
        f"DOIs/Enlaces: {', '.join(ch.get('dois_urls', []))}",
    ]
    return "\n".join(p for p in parts if p.strip())


def build():
    with open(SOURCE_JSON, "r", encoding="utf-8") as f:
        raw_bytes = f.read()
    data = json.loads(raw_bytes)
    source_sha256 = hashlib.sha256(raw_bytes.encode("utf-8")).hexdigest()

    categories = data.get("categories", [])
    raw_chunks = data.get("authorized_chunks", [])
    restricted = data.get("restricted_materials", [])

    # Enforce strict license separation: ONLY license_status == 'authorized' enters RAG!
    authorized_chunks = [c for c in raw_chunks if c.get("license_status") == "authorized"]
    excluded_from_chunks = len(raw_chunks) - len(authorized_chunks)
    if excluded_from_chunks > 0:
        print(f"[POLICY] Excluded {excluded_from_chunks} non-authorized chunks from index.")

    full_texts = [build_chunk_full_text(c) for c in authorized_chunks]
    norm_texts = [normalize_text(t) for t in full_texts]

    # 1. Local multilingual hybrid semantic embeddings (Word 1-2 grams + Char-WB 3-5 grams -> TruncatedSVD)
    word_vec = TfidfVectorizer(
        analyzer="word",
        token_pattern=r"[a-z0-9_]{2,}",
        ngram_range=(1, 2),
        sublinear_tf=True,
        max_features=2200,
    )
    char_vec = TfidfVectorizer(
        analyzer="char_wb",
        ngram_range=(3, 5),
        sublinear_tf=True,
        max_features=3200,
    )

    X_word = word_vec.fit_transform(norm_texts)
    X_char = char_vec.fit_transform(norm_texts)

    # Combine word (weight 1.0) and char_wb (weight 0.65) representations
    from scipy.sparse import hstack

    X_combined = hstack([X_word * 1.0, X_char * 0.65]).tocsr()
    X_combined = normalize(X_combined, norm="l2")

    n_docs = len(authorized_chunks)
    svd_dim = min(24, max(2, n_docs - 1))
    svd = TruncatedSVD(n_components=svd_dim, random_state=20261128)
    dense_vecs = svd.fit_transform(X_combined)
    dense_vecs = normalize(dense_vecs, norm="l2")

    # 2. BM25 statistics (pure lexical complement)
    doc_tokens = [tokenize_bm25(t) for t in full_texts]
    doc_lens = [len(t) for t in doc_tokens]
    avgdl = sum(doc_lens) / max(1, len(doc_lens))
    df = {}
    doc_tfs = []
    for toks in doc_tokens:
        tf = {}
        for t in toks:
            tf[t] = tf.get(t, 0) + 1
        doc_tfs.append(tf)
        for t in tf.keys():
            df[t] = df.get(t, 0) + 1
    bm25_idf = {
        t: round(math.log((n_docs - freq + 0.5) / (freq + 0.5) + 1.0), 6)
        for t, freq in df.items()
    }

    # 3. Persist normalized relational SQLite 3 database
    if os.path.exists(SQLITE_PATH):
        os.remove(SQLITE_PATH)

    conn = sqlite3.connect(SQLITE_PATH)
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE categories (
            num INTEGER PRIMARY KEY,
            code TEXT NOT NULL,
            title TEXT NOT NULL
        );
        CREATE TABLE chunks (
            id TEXT PRIMARY KEY,
            category_num INTEGER NOT NULL,
            category_title TEXT NOT NULL,
            title TEXT NOT NULL,
            license_status TEXT NOT NULL,
            license_type TEXT NOT NULL,
            verification_status TEXT NOT NULL,
            epistemic_tags_json TEXT NOT NULL,
            authors_json TEXT NOT NULL,
            years_json TEXT NOT NULL,
            sources_json TEXT NOT NULL,
            dois_json TEXT NOT NULL,
            keywords_json TEXT NOT NULL,
            observed_facts TEXT NOT NULL,
            author_interpretations TEXT NOT NULL,
            unverified_hypotheses TEXT NOT NULL,
            full_text TEXT NOT NULL,
            FOREIGN KEY(category_num) REFERENCES categories(num)
        );
        CREATE TABLE chunk_embeddings (
            chunk_id TEXT PRIMARY KEY,
            dim INTEGER NOT NULL,
            vector_json TEXT NOT NULL,
            FOREIGN KEY(chunk_id) REFERENCES chunks(id)
        );
        CREATE TABLE restricted_materials (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            license_status TEXT NOT NULL,
            license TEXT NOT NULL,
            doi_url TEXT,
            source_url TEXT,
            match_patterns_json TEXT NOT NULL,
            independent_chunk_ids_json TEXT NOT NULL,
            restriction_message TEXT NOT NULL
        );
        """
    )

    built_at = datetime.now(timezone.utc).isoformat()
    meta_rows = [
        ("schema_version", str(data.get("schema_version", "1.1"))),
        ("document_title", str(data.get("document_title", ""))),
        ("compiled_date", str(data.get("compiled_date", ""))),
        ("built_at_utc", built_at),
        ("source_sha256", source_sha256),
        ("categories_count", str(len(categories))),
        ("authorized_chunks_count", str(len(authorized_chunks))),
        ("restricted_materials_count", str(len(restricted))),
        ("embedding_model", f"local-multilingual-tfidf-word+char_wb-svd-{svd_dim}d"),
        ("embedding_dim", str(svd_dim)),
        ("explained_variance_ratio_sum", f"{float(svd.explained_variance_ratio_.sum()):.4f}"),
    ]
    cur.executemany("INSERT INTO metadata(key, value) VALUES (?, ?)", meta_rows)

    for cat in categories:
        cur.execute(
            "INSERT INTO categories(num, code, title) VALUES (?, ?, ?)",
            (cat["num"], cat["code"], cat["title"]),
        )

    for idx, ch in enumerate(authorized_chunks):
        cur.execute(
            """
            INSERT INTO chunks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ch["id"],
                ch["category_num"],
                ch["category_title"],
                ch["title"],
                ch["license_status"],
                ch["license_type"],
                ch["verification_status"],
                json.dumps(ch.get("epistemic_tags", []), ensure_ascii=False),
                json.dumps(ch.get("authors", []), ensure_ascii=False),
                json.dumps(ch.get("years", []), ensure_ascii=False),
                json.dumps(ch.get("sources", []), ensure_ascii=False),
                json.dumps(ch.get("dois_urls", []), ensure_ascii=False),
                json.dumps(ch.get("keywords", []), ensure_ascii=False),
                ch.get("observed_facts", ""),
                ch.get("author_interpretations", ""),
                ch.get("unverified_hypotheses", ""),
                full_texts[idx],
            ),
        )
        vec_list = [round(float(x), 6) for x in dense_vecs[idx]]
        cur.execute(
            "INSERT INTO chunk_embeddings(chunk_id, dim, vector_json) VALUES (?, ?, ?)",
            (ch["id"], svd_dim, json.dumps(vec_list)),
        )

    for r in restricted:
        cur.execute(
            "INSERT INTO restricted_materials VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                r["id"],
                r["title"],
                r["license_status"],
                r["license"],
                r.get("doi_url", ""),
                r.get("source_url", ""),
                json.dumps(r.get("match_patterns", []), ensure_ascii=False),
                json.dumps(r.get("independent_authorized_chunk_ids", []), ensure_ascii=False),
                r["restriction_message"],
            ),
        )

    conn.commit()
    conn.close()

    # 4. Export compact precomputed runtime index for zero-dependency Node.js retrieval (~1-2 ms latency!)
    n_word_feats = len(word_vec.vocabulary_)
    svd_components = np.round(svd.components_, 5)  # shape: (svd_dim, n_word + n_char)

    # Store sparse-friendly column projections for fast pure-JS dot products
    word_vocab = {}
    for term, col_idx in word_vec.vocabulary_.items():
        idf_val = round(float(word_vec.idf_[col_idx]), 5)
        proj = [round(float(svd_components[d, col_idx]), 5) for d in range(svd_dim)]
        word_vocab[term] = [idf_val, proj]

    char_vocab = {}
    for term, col_idx in char_vec.vocabulary_.items():
        idf_val = round(float(char_vec.idf_[col_idx]), 5)
        full_col = n_word_feats + col_idx
        proj = [round(float(svd_components[d, full_col]), 5) for d in range(svd_dim)]
        char_vocab[term] = [idf_val, proj]

    runtime_index = {
        "meta": dict(meta_rows),
        "categories": categories,
        "bm25": {
            "avgdl": round(avgdl, 4),
            "idf": bm25_idf,
        },
        "embedding": {
            "dim": svd_dim,
            "char_weight": 0.65,
            "word_vocab": word_vocab,
            "char_vocab": char_vocab,
        },
        "chunks": [
            {
                "id": ch["id"],
                "category_num": ch["category_num"],
                "category_title": ch["category_title"],
                "title": ch["title"],
                "license_status": ch["license_status"],
                "license_type": ch["license_type"],
                "verification_status": ch["verification_status"],
                "epistemic_tags": ch.get("epistemic_tags", []),
                "authors": ch.get("authors", []),
                "years": ch.get("years", []),
                "sources": ch.get("sources", []),
                "dois_urls": ch.get("dois_urls", []),
                "keywords": ch.get("keywords", []),
                "observed_facts": ch.get("observed_facts", ""),
                "author_interpretations": ch.get("author_interpretations", ""),
                "unverified_hypotheses": ch.get("unverified_hypotheses", ""),
                "doc_len": doc_lens[idx],
                "tf": doc_tfs[idx],
                "vec": [round(float(x), 6) for x in dense_vecs[idx]],
            }
            for idx, ch in enumerate(authorized_chunks)
        ],
        "restricted_materials": restricted,
    }

    with open(INDEX_JSON, "w", encoding="utf-8") as f:
        json.dump(runtime_index, f, ensure_ascii=False, separators=(",", ":"))

    sq_kb = os.path.getsize(SQLITE_PATH) / 1024
    ix_kb = os.path.getsize(INDEX_JSON) / 1024
    print(
        f"RAG_INDEX_BUILT OK | categories={len(categories)} | authorized_chunks={len(authorized_chunks)} | "
        f"restricted_excluded={len(restricted)} | svd_dim={svd_dim} | "
        f"word_feats={len(word_vocab)} | char_feats={len(char_vocab)} | "
        f"sqlite={sq_kb:.1f}KB | runtime_index={ix_kb:.1f}KB"
    )


if __name__ == "__main__":
    build()
