'use strict';
/**
 * ULTRON Khipu AI — Lightweight Zero-Dependency Backend Server (Node.js 22+)
 * - Streams Fish Audio TTS (STRICTLY s2.1-pro-free) directly to client with ZERO disk storage
 * - Proxies OpenRouter Chat/Vision (STRICTLY openrouter/free or *:free) with .env key isolation
 * - Never exposes API keys in HTML, client JS, responses, or console logs
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const ragEngine = require('./rag_engine');

const ROOT_DIR = __dirname;
const ENV_PATH = path.join(ROOT_DIR, '.env');
const ALLOWED_FISH_MODEL = 's2.1-pro-free';
const DEFAULT_FISH_VOICE_ID = 'a728b3e3bda3425799f0555792b463ff';
const FISH_ENDPOINT = 'https://api.fish.audio/v1/tts';
const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_MODELS_ENDPOINT = 'https://openrouter.ai/api/v1/models';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

// Files that must NEVER be served over HTTP
const BLOCKED_FILES = new Set(['.env', '.env.local', '.gitignore', 'server.js', 'rag_engine.js', 'ultron_memory.json']);
const MEMORY_PATH = path.join(ROOT_DIR, 'ultron_memory.json');

function readMemoryFile() {
  const empty = { userName: '', learnedFacts: [], recentHistory: [], lastQuipus: [], updatedAt: null };
  try {
    if (!fs.existsSync(MEMORY_PATH)) return empty;
    const p = JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
    return {
      userName: String(p.userName || '').slice(0, 80),
      learnedFacts: Array.isArray(p.learnedFacts) ? p.learnedFacts.slice(-80) : [],
      recentHistory: Array.isArray(p.recentHistory) ? p.recentHistory.slice(-24) : [],
      lastQuipus: Array.isArray(p.lastQuipus) ? p.lastQuipus.slice(-6) : [],
      updatedAt: p.updatedAt || null
    };
  } catch (_) {
    return empty;
  }
}

function writeMemoryFile(mem) {
  const safe = {
    userName: String((mem && mem.userName) || '').slice(0, 80),
    learnedFacts: Array.isArray(mem && mem.learnedFacts) ? mem.learnedFacts.slice(-80) : [],
    recentHistory: Array.isArray(mem && mem.recentHistory) ? mem.recentHistory.slice(-24) : [],
    lastQuipus: Array.isArray(mem && mem.lastQuipus) ? mem.lastQuipus.slice(-6) : [],
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(MEMORY_PATH, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

function loadEnvConfig() {
  const cfg = {
    FISH_API_KEY: process.env.FISH_API_KEY || '',
    FISH_VOICE_ID: process.env.FISH_VOICE_ID || DEFAULT_FISH_VOICE_ID,
    FISH_MODEL: process.env.FISH_MODEL || ALLOWED_FISH_MODEL,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || '',
    OPENROUTER_MODEL: process.env.OPENROUTER_MODEL || 'openrouter/free',
    PORT: Number(process.env.PORT) || 8765
  };
  try {
    if (fs.existsSync(ENV_PATH)) {
      const raw = fs.readFileSync(ENV_PATH, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key in cfg) {
          if (key === 'PORT') { if (!process.env.PORT) cfg.PORT = Number(val) || 8765; }
          else cfg[key] = val;
        }
      }
    }
  } catch (_) {}
  return cfg;
}

function isPlaceholderKey(val) {
  const v = String(val || '').trim();
  return !v || /^COLOCAR_/i.test(v) || /^YOUR_/i.test(v) || v.length < 10;
}

function isStrictFreeOpenRouterModel(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  return id === 'openrouter/free' || id.endsWith(':free');
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const str = Buffer.concat(chunks).toString('utf8');
        resolve(str ? JSON.parse(str) : {});
      } catch (_) {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

// ==================== LIVE :FREE CATALOG CACHE FOR OPENROUTER ====================
let catalogCache = { ts: 0, free: [], freeVision: [] };
let cachedWorkingFree = '';
let cachedWorkingVision = '';

async function fetchFreeOpenRouterModels(signal) {
  const now = Date.now();
  if (catalogCache.ts && (now - catalogCache.ts) < 600000 && catalogCache.free.length) {
    return catalogCache;
  }
  try {
    const r = await fetch(OPENROUTER_MODELS_ENDPOINT, { signal });
    if (!r.ok) return catalogCache;
    const j = await r.json();
    const list = (j && Array.isArray(j.data)) ? j.data : [];
    const score = (id) => {
      const l = id.toLowerCase();
      if (l.includes('r1') || l.includes('thinking') || l.includes('reason') || l.includes('qwq')) return 5;
      if (l.includes('gemini-2.5-flash') || l.includes('gemini-2.0-flash')) return 100;
      if (l.includes('llama-3.3') || l.includes('llama-4')) return 94;
      if (l.includes('gemma-3')) return 90;
      if (l.includes('mistral')) return 86;
      if (l.includes('qwen') && !l.includes('vl')) return 82;
      if (l.includes('llama-3')) return 78;
      if (l.includes('deepseek')) return 70;
      return 50;
    };
    const isAllowed = (m) => {
      const id = (m && m.id) || '';
      if (!id || /embed|whisper|tts|flux|moderation|guard|image-gen|dall-e|imagen/i.test(id)) return false;
      return isStrictFreeOpenRouterModel(id);
    };
    const hasVision = (m) => {
      const id = ((m && m.id) || '').toLowerCase();
      const arch = (m && m.architecture) || {};
      const mods = Array.isArray(arch.input_modalities) ? arch.input_modalities : [];
      if (mods.includes('image')) return true;
      if (typeof arch.modality === 'string' && arch.modality.toLowerCase().includes('image')) return true;
      return /gemini-2|gemini-1\.5|gemma-3|vl|vision|mistral-small-3\.1|llama-4|pixtral/i.test(id);
    };
    const free = list.filter(isAllowed).sort((a, b) => score(b.id) - score(a.id)).map(m => m.id);
    const freeVision = list.filter(m => isAllowed(m) && hasVision(m)).sort((a, b) => score(b.id) - score(a.id)).map(m => m.id);
    catalogCache = { ts: now, free: free.slice(0, 14), freeVision: freeVision.slice(0, 10) };
  } catch (_) {}
  return catalogCache;
}

// ==================== POST /api/tts (FISH AUDIO STREAMING · STRICTLY s2.1-pro-free) ====================
async function handleFishTts(req, res) {
  const env = loadEnvConfig();

  // Hard security lock: NEVER switch to paid Fish Audio models!
  const configuredModel = String(env.FISH_MODEL || '').trim();
  if (configuredModel !== ALLOWED_FISH_MODEL) {
    return sendJson(res, 403, {
      error: true,
      code: 'PAID_MODEL_BLOCKED',
      message: `Bloqueado por seguridad: FISH_MODEL debe ser exclusivamente "${ALLOWED_FISH_MODEL}". No se permiten modelos de pago.`
    });
  }

  if (isPlaceholderKey(env.FISH_API_KEY)) {
    return sendJson(res, 503, {
      error: true,
      code: 'NO_FISH_KEY',
      message: 'Configure FISH_API_KEY en el archivo .env para activar la voz de Fish Audio (s2.1-pro-free).'
    });
  }

  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (e) {
    return sendJson(res, 400, { error: true, code: e.message, message: 'Solicitud TTS inválida.' });
  }

  const rawText = String(body.text || '').trim();
  if (!rawText) {
    return sendJson(res, 400, { error: true, code: 'EMPTY_TEXT', message: 'Texto vacío para síntesis de voz.' });
  }

  // Normalize text cleanly for Spanish pronunciation (never spell out ULTRON)
  const cleanText = rawText
    .replace(/U\s*\.\s*L\s*\.\s*T\s*\.\s*R\s*\.\s*O\s*\.\s*N\.?/gi, 'Ultron')
    .replace(/\bULTRON\b/g, 'Ultron')
    .slice(0, 2400);

  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), 30000);
  req.on('close', () => { if (!res.writableEnded) ac.abort(); });

  try {
    const upstream = await fetch(FISH_ENDPOINT, {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Authorization': `Bearer ${env.FISH_API_KEY}`,
        'Content-Type': 'application/json',
        'model': ALLOWED_FISH_MODEL
      },
      body: JSON.stringify({
        text: cleanText,
        reference_id: env.FISH_VOICE_ID || DEFAULT_FISH_VOICE_ID,
        format: 'mp3',
        mp3_bitrate: 128,
        latency: 'balanced'
      })
    });
    clearTimeout(timeout);

    if (!upstream.ok) {
      let detail = '';
      try {
        const txt = await upstream.text();
        detail = txt.slice(0, 220);
      } catch (_) {}

      if (upstream.status === 401 || upstream.status === 403) {
        return sendJson(res, 401, {
          error: true,
          code: 'FISH_AUTH_ERROR',
          status: upstream.status,
          message: 'Error 401: API Key de Fish Audio inválida o sin permisos. Revise FISH_API_KEY en .env.'
        });
      }
      if (upstream.status === 402) {
        return sendJson(res, 402, {
          error: true,
          code: 'FISH_FREE_UNAVAILABLE',
          status: 402,
          message: 'El modelo gratuito s2.1-pro-free de Fish Audio no está disponible o agotó su cuota gratuita (402). No se cambiará a modelos de pago.'
        });
      }
      if (upstream.status === 429) {
        return sendJson(res, 429, {
          error: true,
          code: 'FISH_RATE_LIMIT',
          status: 429,
          message: 'Límite de solicitudes de Fish Audio alcanzado (429). Espere unos segundos antes de volver a hablar.'
        });
      }
      return sendJson(res, upstream.status >= 500 ? 502 : upstream.status, {
        error: true,
        code: 'FISH_UPSTREAM_ERROR',
        status: upstream.status,
        message: `Fish Audio devolvió HTTP ${upstream.status}. El modelo gratuito (${ALLOWED_FISH_MODEL}) podría no estar disponible temporalmente.` + (detail ? ` (${detail})` : '')
      });
    }

    // Stream MP3 bytes directly from Fish Audio to browser — ZERO audio files saved to disk!
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-store',
      'X-Fish-Model': ALLOWED_FISH_MODEL,
      'X-Content-Type-Options': 'nosniff'
    });

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on('error', () => { if (!res.writableEnded) res.end(); });
      req.on('close', () => { try { nodeStream.destroy(); } catch (_) {} });
      nodeStream.pipe(res);
    } else {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
    }
  } catch (err) {
    clearTimeout(timeout);
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    const isAbort = err && err.name === 'AbortError';
    return sendJson(res, isAbort ? 504 : 503, {
      error: true,
      code: isAbort ? 'FISH_TIMEOUT' : 'FISH_NETWORK_ERROR',
      message: isAbort
        ? 'Tiempo de espera agotado al conectar con Fish Audio.'
        : 'No se pudo conectar con Fish Audio. Verifique su conexión a internet.'
    });
  }
}

// ==================== POST /api/chat (OPENROUTER BACKEND PROXY · STRICTLY :free ONLY) ====================
async function handleOpenRouterChat(req, res) {
  const env = loadEnvConfig();
  if (isPlaceholderKey(env.OPENROUTER_API_KEY)) {
    return sendJson(res, 503, {
      error: true,
      code: 'NO_OPENROUTER_KEY',
      message: 'OPENROUTER_API_KEY no configurada en .env.'
    });
  }

  let body;
  try {
    body = await readJsonBody(req, 6 * 1024 * 1024);
  } catch (e) {
    return sendJson(res, 400, { error: true, code: e.message, message: 'Solicitud de chat inválida.' });
  }

  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages || !messages.length) {
    return sendJson(res, 400, { error: true, code: 'EMPTY_MESSAGES', message: 'Mensajes vacíos.' });
  }

  // Server-side RAG enrichment safety net (compatible with all :free models, zero duplication if already injected)
  let enrichedMessages = messages;
  try {
    const sysMsg = messages.find(m => m && m.role === 'system' && typeof m.content === 'string');
    const alreadyInjected = sysMsg && sysMsg.content.includes('BIBLIOTECA CIENTÍFICA PERMANENTE DE ULTRÓN');
    if (!alreadyInjected) {
      const lastUser = [...messages].reverse().find(m => m && m.role === 'user');
      let userText = '';
      if (lastUser) {
        if (typeof lastUser.content === 'string') userText = lastUser.content;
        else if (Array.isArray(lastUser.content)) {
          userText = lastUser.content.filter(p => p && p.type === 'text').map(p => p.text).join(' ');
        }
      }
      if (userText) {
        const ragRes = ragEngine.retrieve(userText, { topK: 4 });
        if (ragRes && ragRes.isKhipuTopic && ragRes.promptContext) {
          enrichedMessages = messages.map((m, idx) => {
            if (idx === 0 && m && m.role === 'system' && typeof m.content === 'string') {
              return { ...m, content: m.content + '\n\n' + ragRes.promptContext };
            }
            return m;
          });
          if (!sysMsg) {
            enrichedMessages = [{ role: 'system', content: ragRes.promptContext }, ...messages];
          }
        }
      }
    }
  } catch (_) {}

  const needsVision = !!body.needsVision;
  const reqModel = String(body.model || env.OPENROUTER_MODEL || '__auto__').trim();
  if (reqModel !== '__auto__' && !isStrictFreeOpenRouterModel(reqModel)) {
    return sendJson(res, 403, {
      error: true,
      code: 'PAID_MODEL_BLOCKED',
      message: `Bloqueado por seguridad: "${reqModel}" es de pago. Solo se permiten openrouter/free o modelos :free.`
    });
  }

  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), needsVision ? 26000 : 18000);

  try {
    const candidates = [];
    const add = (m) => { if (m && isStrictFreeOpenRouterModel(m) && !candidates.includes(m)) candidates.push(m); };
    const live = await fetchFreeOpenRouterModels(ac.signal);

    if (needsVision) {
      if (cachedWorkingVision) add(cachedWorkingVision);
      if (reqModel !== '__auto__') add(reqModel);
      live.freeVision.slice(0, 8).forEach(add);
      add('openrouter/free');
      ['google/gemma-3-27b-it:free', 'qwen/qwen2.5-vl-72b-instruct:free', 'mistralai/mistral-small-3.1-24b-instruct:free'].forEach(add);
    } else {
      if (reqModel !== '__auto__') add(reqModel);
      if (cachedWorkingFree) add(cachedWorkingFree);
      add('openrouter/free');
      live.free.slice(0, 8).forEach(add);
      ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-3-27b-it:free'].forEach(add);
    }

    let lastStatus = 502;
    let lastError = 'Sin respuesta de modelos :free.';
    let ratelimitRem = null;
    let ratelimitLim = null;

    for (const modelId of candidates.slice(0, 8)) {
      if (!isStrictFreeOpenRouterModel(modelId)) continue;
      const upstream = await fetch(OPENROUTER_ENDPOINT, {
        method: 'POST',
        signal: ac.signal,
        headers: {
          'Authorization': `Bearer ${env.OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': `http://localhost:${env.PORT}`,
          'X-Title': 'ULTRON Khipu AI 2026'
        },
        body: JSON.stringify({
          model: modelId,
          messages: enrichedMessages,
          temperature: 0.35,
          max_tokens: 1800
        })
      });

      const rem = upstream.headers.get('x-ratelimit-remaining');
      const lim = upstream.headers.get('x-ratelimit-limit');
      if (rem !== null && !isNaN(Number(rem))) ratelimitRem = Number(rem);
      if (lim !== null && !isNaN(Number(lim))) ratelimitLim = Number(lim);

      let data = null;
      try { data = await upstream.json(); } catch (_) {}

      if (!upstream.ok) {
        lastStatus = upstream.status;
        lastError = (data && data.error && data.error.message) ? data.error.message : `HTTP ${upstream.status}`;
        if (upstream.status === 401) break;
        continue;
      }

      const choice = data && data.choices && data.choices[0];
      const rawText = choice && choice.message && choice.message.content;
      const finishReason = choice && choice.finish_reason;
      const usedModel = (data && data.model) || modelId;
      if (rawText && typeof rawText === 'string') {
        const clean = rawText
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .replace(/\*\*/g, '')
          .replace(/[#`*_]/g, '')
          .replace(/\s+\n/g, '\n')
          .trim();
        // Reject mid-word truncated outputs (e.g. reasoning models that hit max_tokens)
        const cutMidSentence = finishReason === 'length' && !/[.!?»"]$/.test(clean);
        if (clean && !cutMidSentence) {
          clearTimeout(timeout);
          if (needsVision) cachedWorkingVision = modelId;
          else cachedWorkingFree = modelId;
          return sendJson(res, 200, {
            ok: true,
            text: clean,
            model: usedModel,
            ratelimitRemaining: ratelimitRem,
            ratelimitLimit: ratelimitLim
          });
        }
        if (cutMidSentence) {
          lastError = `Respuesta truncada en ${usedModel}, probando otro modelo :free`;
          continue;
        }
      }
      lastError = `Respuesta vacía de ${usedModel}`;
    }

    clearTimeout(timeout);
    return sendJson(res, lastStatus === 401 || lastStatus === 429 ? lastStatus : 502, {
      error: true,
      code: lastStatus === 401 ? 'OR_AUTH_ERROR' : (lastStatus === 429 ? 'OR_RATE_LIMIT' : 'OR_UNAVAILABLE'),
      status: lastStatus,
      message: lastError,
      ratelimitRemaining: ratelimitRem,
      ratelimitLimit: ratelimitLim
    });
  } catch (err) {
    clearTimeout(timeout);
    const isAbort = err && err.name === 'AbortError';
    return sendJson(res, isAbort ? 504 : 503, {
      error: true,
      code: isAbort ? 'OR_TIMEOUT' : 'OR_NETWORK_ERROR',
      message: isAbort ? 'Tiempo de espera agotado en OpenRouter.' : 'Error de red al conectar con OpenRouter.'
    });
  }
}

// ==================== STATIC FILE SERVER + ROUTES ====================
function handleStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'IA_Presentador_3_Preguntas_Quipus.html' : pathname.replace(/^\/+/, '');
  const baseName = path.basename(rel).toLowerCase();
  if (BLOCKED_FILES.has(baseName) || rel.includes('..') || baseName.startsWith('.env')) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Acceso denegado');
  }
  const fullPath = path.join(ROOT_DIR, rel);
  if (!fullPath.startsWith(ROOT_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('No encontrado');
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(fullPath).pipe(res);
}

const initialEnv = loadEnvConfig();
const PORT = initialEnv.PORT || 8765;

const server = http.createServer((req, res) => {
  // Allow clean local access whether opened from localhost:8765, Live Server (:5500), or file://
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = decodeURIComponent(urlObj.pathname);

  if (pathname === '/api/memory') {
    if (req.method === 'GET') {
      return sendJson(res, 200, { ok: true, memory: readMemoryFile() });
    }
    if (req.method === 'POST') {
      return readJsonBody(req, 256 * 1024)
        .then(body => sendJson(res, 200, { ok: true, memory: writeMemoryFile(body) }))
        .catch(() => sendJson(res, 400, { error: true, message: 'Memoria JSON inválida.' }));
    }
    if (req.method === 'DELETE') {
      try { if (fs.existsSync(MEMORY_PATH)) fs.unlinkSync(MEMORY_PATH); } catch (_) {}
      return sendJson(res, 200, { ok: true, memory: readMemoryFile() });
    }
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    const env = loadEnvConfig();
    const ragSt = ragEngine.getStatus();
    return sendJson(res, 200, {
      ok: true,
      fishConfigured: !isPlaceholderKey(env.FISH_API_KEY),
      fishModel: ALLOWED_FISH_MODEL,
      fishModelLocked: env.FISH_MODEL === ALLOWED_FISH_MODEL,
      fishVoiceId: env.FISH_VOICE_ID || DEFAULT_FISH_VOICE_ID,
      openrouterConfigured: !isPlaceholderKey(env.OPENROUTER_API_KEY),
      openrouterFreeOnly: true,
      ragReady: ragSt.ready,
      ragPersistent: ragSt.persistent,
      ragCategories: ragSt.categoriesCount,
      ragChunks: ragSt.authorizedChunksCount,
      ragRestrictedExcluded: ragSt.restrictedExcludedCount
    });
  }

  if (req.method === 'GET' && pathname === '/api/rag/status') {
    return sendJson(res, 200, { ok: true, rag: ragEngine.getStatus() });
  }

  if (req.method === 'POST' && pathname === '/api/rag/reload') {
    const ok = ragEngine.reload();
    return sendJson(res, ok ? 200 : 500, { ok, rag: ragEngine.getStatus() });
  }

  if (req.method === 'POST' && pathname === '/api/rag/query') {
    return readJsonBody(req, 64 * 1024)
      .then(body => {
        const q = String((body && body.query) || '').trim();
        const topK = Number((body && body.topK) || 4);
        const sirTitle = String((body && body.sirTitle) || 'señor');
        const force = !!(body && body.force);
        const result = ragEngine.retrieve(q, { topK, force });
        const groundedAnswer = result.isKhipuTopic
          ? ragEngine.synthesizeGroundedAnswer(q, result, sirTitle)
          : null;
        return sendJson(res, 200, {
          ok: result.ok,
          isKhipuTopic: result.isKhipuTopic,
          restrictedHits: result.restrictedHits,
          hits: result.hits,
          promptContext: result.promptContext,
          groundedAnswer,
          status: ragEngine.getStatus()
        });
      })
      .catch(() => sendJson(res, 400, { error: true, message: 'Solicitud RAG inválida.' }));
  }

  if (req.method === 'POST' && pathname === '/api/tts') {
    return handleFishTts(req, res);
  }

  if (req.method === 'POST' && pathname === '/api/chat') {
    return handleOpenRouterChat(req, res);
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return handleStatic(req, res, pathname);
  }

  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Método no permitido');
});

server.listen(PORT, '127.0.0.1', () => {
  const env = loadEnvConfig();
  const ragSt = ragEngine.getStatus();
  console.log('============================================================');
  console.log(`  ULTRON AI // SERVIDOR ACTIVO EN http://localhost:${PORT}`);
  console.log(`  Fish Audio TTS : ${!isPlaceholderKey(env.FISH_API_KEY) ? 'LISTO' : 'FALTA FISH_API_KEY EN .env'} (modelo: ${ALLOWED_FISH_MODEL})`);
  console.log(`  OpenRouter IA  : ${!isPlaceholderKey(env.OPENROUTER_API_KEY) ? 'LISTO (.env)' : 'OPCIONAL (.env o bóveda)'} (solo :free)`);
  console.log(`  RAG Científico : ${ragSt.ready ? `LISTO (${ragSt.categoriesCount} cat. · ${ragSt.authorizedChunksCount} frag. autorizados · ${ragSt.restrictedExcludedCount} excluidos)` : 'NO INDEXADO'}`);
  console.log('============================================================');
});
