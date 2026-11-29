# ULTRON Khipu AI — Análisis Reproducible y Visor 3D del Corpus Quipu (OKR 2.1.0)

Proyecto desarrollado para la **Hackatón Global del Quipu 2026** (*Descifrando el Quipu con la Inteligencia Artificial*, Cusco). Combina auditoría computacional reproducible sobre los **619 quipus** del **Open Khipu Repository (OKR 2.1.0, licencia MIT)**, reconstrucción holográfica **3D interactiva**, validación estadística por permutaciones en vivo, cerebro cognitivo con memoria persistente y síntesis de voz neuronal sincronizada con **Web Audio API (`AnalyserNode`)**.

---

## 1. Respuesta a las 3 Preguntas Centrales del Reto

### 01 · Patrones
> *¿Qué quipus del corpus presentan patrones estructurales, numéricos y cromáticos compatibles con el modelo etnohistórico?*

- Corpus auditado (**OKR 2.1.0 Large**): **619 quipus**, **54,403 cuerdas**, **110,677 nudos decimales base-10** (`S`, `L`, `E`) y **64 códigos de color ISCC-NBS** (63 Ascher + `PK` Urton + operadores `:`, `-`, `%`).
- Enfoque en las **3 variables estructurales clave** (pasos 7–9 de los 10 pasos constructivos):
  1. **Posición, formato y espaciado relativo** entre grupos desde el ***puysu*** (borla inicial).
  2. **Valor numérico decimal** base-10.
  3. **Patrón abstracto de color** (`C1..C6`, analizando bandeado y seriación sin imponer significados semánticos fijos).
- **Resultados verificados**:
  - **404** quipus cumplen el patrón estructural (agrupación en bloques con subsidiarias o *Top Cords*).
  - **556** quipus cumplen el patrón numérico decimal base-10.
  - **564** quipus cumplen el patrón cromático policromo/estructurado.
  - **386 quipus (63.07%)** cumplen **simultáneamente los 3 patrones**.
- **Patrón de 6 grupos locales (modelo Huánuco 1549)**: **25 quipus** presentan exactamente `6` clusters, **58** compatibles `3/3` presentan múltiplos exactos de `6` clusters y **337** presentan `≥ 6` clusters.

### 02 · Cinco Quipus Arqueológicos
> *¿Cuáles son los cinco quipus arqueológicos del corpus que mejor representan el género del modelo etnohistórico y qué evidencias sustentan su selección?*

| Puesto | Código (Alias) | Procedencia | Métricas clave (`validar_corpus.js`) | Evidencia principal |
| :--- | :--- | :--- | :--- | :--- |
| **1.º** | `KH0301` (`UR064`) | Huaquerones / Puruchuco (Lima) | 74c · 10g · 3s · 8 col · 111 nudos | Jerarquía contable estatal de 3 niveles (*Science*, 2005). |
| **2.º** | `KH0240` (`UR004`) | Laguna de los Cóndores, Leymebamba | 573c · 158g · 10 Top · 89s · 22 col · 929 nudos | Contrapeso no costeño *in situ* (21/22 compatibles en Leymebamba). |
| **3.º** | `KH0359` (`UR119`) | Paracas (Costa Sur) | 304c · 124g · **24 Top** · 131s · 22 col · 968 nudos | Alta densidad de *Top Cords* + par gemelo con `KH0358`. |
| **4.º** | `KH0389` (`UR149`) | Ullujalla y Callengo / Valle de Ica | 266c · 122g · 17 Top · **118s (44.4%)** · 22 col · 441 nudos | Máxima ramificación subsidiaria combinada con 17 *Top Cords*. |
| **5.º** | `KH0491` / `KH0506` | Qollqas de Incahuasi (Cañete) | `KH0491`: 90c, 279n · `KH0506`: 330c, **1,580 nudos** | Excavados *in situ* en qollqas junto a cultivos almacenados (*Latin American Antiquity*, 2015). |

- **Desempate 5.º vs 6.º (`KH0491/0506` vs `KH0358`)**: aunque `KH0358` (Paracas, 321c, 129g, 22 Top, 154s, 27 col, 1,002 nudos) tiene conteo bruto mayor, quedó **6.º** porque es el **par gemelo de `KH0359` (#3)** (evitando duplicar el mismo archivo) y porque **Incahuasi** aporta contexto estratigráfico *in situ* directamente comparable con el modelo de Huánuco 1549.

### 03 · Evidencia (No Coincidencia)
> *¿Cómo demostrar que las correspondencias identificadas responden a una regularidad verificable y no a una coincidencia?*

- **Validación por mezclas (orden original vs. permutaciones aleatorias)**: mezcla las cuerdas reales dentro de cada ejemplar `500` veces en vivo en la app (y `1,000` veces de forma determinista con semilla fija `20261129` en `validar_corpus.js`), evaluando la misma regla de coherencia estructural-cromática.
- **Resultado reproducible (`node validar_corpus.js`)**: coherencia original **`92.57%`** frente a **`64.80% ± 2.93%`** del azar (**`Z = +9.49σ`**, `0 / 1,000` mezclas lo superan, **`p = 0.0010 < 0.001`**), acompañado por proyección UMAP 3D de los 619 quipus.

### 04 · Biblioteca Científica Permanente (SQLite + RAG Híbrido Local)
- Base persistente en `knowledge/ultron_knowledge.sqlite` + `knowledge/rag_index.json` + `rag_engine.js` con **25 categorías científicas** y **28 fragmentos autorizados** (Documento Maestro Consolidado v1.1, embeddings locales SVD/LSA + BM25, cero APIs externas para RAG).
- **Separación estricta de licencias:** los materiales restringidos o embargados (archivos exclusivos del evento, tesis de Milillo 2026 embargada hasta 2030, código de Segura 2026 pendiente de verificación de `LICENSE` y reutilización comercial de `PMC12346260`) están excluidos del índice RAG y resguardados por un verificador que prioriza fuentes independientes autorizadas.

---

## 2. Reglas Metodológicas Estrictas Respetadas

1. **Modelo Base de Huánuco (1549 · 4 waranqas = 4,000 tributarios · `1% = 40`)**:
   - **Servicios Estatales**: `(800 + 700) + 500 = 2,000`
   - **Servicios Locales**: `(800 + 580) + 500 = 1,880`
   - **No se fuerza simetría**: la diferencia real (`580` frente a `700`) se preserva explícitamente sin forzar coincidencia.
2. **Regla `NULL ≠ 0`**:
   - Los campos vacíos (`220` sin procedencia, `18` sin color, `27` sin nudos) y las cuerdas fragmentadas (`≤ 3 cm`) **nunca se convierten en cero** al puntuar o comparar.
3. **Sesgo tafonómico reconocido**:
   - Las estadísticas (`386/619`) describen la muestra arqueológica preservada (predominantemente costa árida peruana), no la totalidad histórica del Tahuantinsuyo.

---

## 3. Reproducibilidad y Ejecución Local

Requisitos: **Node.js 20+** (cero `npm install`, cero dependencias pesadas, mínimo uso de RAM/CPU/GPU).

### A. Reproducir todos los resultados en consola (sin IA, determinista)
```bash
node validar_corpus.js
```

### B. Ejecutar el asistente interactivo 3D (OpenRouter `:free` + Fish Audio `s2.1-pro-free`)
1. Copia `.env.example` a `.env` y coloca tus claves:
   ```env
   FISH_API_KEY=TU_CLAVE_FISH_AUDIO
   FISH_VOICE_ID=a728b3e3bda3425799f0555792b463ff
   FISH_MODEL=s2.1-pro-free
   OPENROUTER_API_KEY=TU_CLAVE_OPENROUTER
   OPENROUTER_MODEL=openrouter/free
   PORT=8765
   ```
2. En Windows haz doble clic en **`Iniciar_Ultron_Con_Microfono.bat`** (o ejecuta `node server.js` y abre `http://localhost:8765`).

> **Seguridad**: `.env` y `ultron_memory.json` están excluidos en `.gitignore` y bloqueados con HTTP `403` en `server.js`. Todos los modelos de pago están bloqueados desde el código.

---

## 4. Transparencia en el Uso de IA y Límites Honestos

| Dimensión | Declaración transparente |
| :--- | :--- |
| **Cómo se usó la IA** | Asistencia en programación web/Canvas 3D, capa conversacional anclada a cálculos locales auditables sobre OKR 2.1.0, análisis visual asistido de fotos y síntesis vocal (`Fish Audio s2.1-pro-free`). |
| **Qué SÍ comprobamos** | `386/619` quipus compatibles `3/3`, auditoría `NULL ≠ 0`, asimetría de Huánuco (`2,000` vs `1,880`), `25` quipus de `6` grupos exactos y orden real > 1,000 permutaciones aleatorias (`p < 0.001`). |
| **Qué NO pudimos comprobar** | Lectura fonética o traducción lingüística literal de quipus; torsión/anclaje físico en fichas sin ese metadato original; valores perdidos en cuerdas físicamente rotas (`≤ 3 cm`); identidad física definitiva solo a partir de fotos 2D. |

---

## 5. Créditos y Licencias
- **Dataset**: Open Khipu Repository (OKR 2.1.0), licencia **MIT**.
- **Referentes bibliográficos**: Marcia & Robert Ascher, Gary Urton, Hugo Pereyra, John Murra, Catherine Julien, Ashok Khosla & Karen Thompson (*Khipu Field Guide*).
