// AI Coach FC · servidor mínimo (Cloudflare Worker).
//
// Guarda la API key de Gemini como secreto, así nadie tiene que configurar una key en la web:
//   POST /live-token  -> token temporal de un solo uso para la voz en vivo (Gemini Live).
//                        El navegador se conecta directo a Google con ese token; la key nunca sale de acá.
//   POST /generate    -> reenvía a Gemini los análisis de texto/imagen (en vivo, pre, post y videos).
//   GET  /health      -> estado del servidor.

const GEMINI = "https://generativelanguage.googleapis.com";

// Solo se aceptan estos modelos (evita que usen la key para otra cosa).
const LIVE_MODELS = [
  "gemini-3.1-flash-live-preview",
  "gemini-3.8-live",
  "gemini-4-live",
  "gemini-2.5-flash-native-audio-latest",
];
const TEXT_MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest"];

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 4096;
const TOKEN_TTL_MIN = 30;   // vida del token (y de la sesión de voz que abre)
const TOKEN_START_MIN = 1;  // tiempo para empezar a usarlo

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowed = isAllowedOrigin(origin, env);
    const cors = corsHeaders(allowed ? origin : "");

    if (request.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, keyConfigured: !!env.GEMINI_API_KEY, liveModels: LIVE_MODELS, textModels: TEXT_MODELS }, 200, cors);
    }
    if (request.method !== "POST") return error(405, "Método no permitido.", cors);
    if (!allowed) return error(403, "Origen no permitido.", cors);
    if (!env.GEMINI_API_KEY) return error(500, "El servidor no tiene configurada la GEMINI_API_KEY.", cors);

    const limiter = url.pathname === "/live-token" ? env.TOKEN_LIMITER : env.GENERATE_LIMITER;
    if (limiter) {
      const ip = request.headers.get("CF-Connecting-IP") || "anon";
      const { success } = await limiter.limit({ key: ip });
      if (!success) return error(429, "Demasiados pedidos seguidos: esperá un minuto.", cors);
    }

    let body;
    try {
      const raw = await request.arrayBuffer();
      if (raw.byteLength > MAX_BODY_BYTES) return error(413, "Pedido demasiado grande.", cors);
      body = JSON.parse(new TextDecoder().decode(raw) || "{}");
    } catch {
      return error(400, "JSON inválido.", cors);
    }

    try {
      if (url.pathname === "/live-token") return await liveToken(body, env, cors);
      if (url.pathname === "/generate") return await generate(body, env, cors);
    } catch (e) {
      return error(502, `No se pudo hablar con Gemini: ${e.message}`, cors);
    }
    return error(404, "Ruta desconocida.", cors);
  },
};

async function liveToken({ model }, env, cors) {
  if (!LIVE_MODELS.includes(model)) return error(400, `Modelo de voz no permitido: ${model}`, cors);
  const now = Date.now();
  const res = await fetch(`${GEMINI}/v1alpha/auth_tokens`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + TOKEN_TTL_MIN * 60e3).toISOString(),
      newSessionExpireTime: new Date(now + TOKEN_START_MIN * 60e3).toISOString(),
      // El token solo sirve para ese modelo; el resto de la configuración la manda la web.
      bidiGenerateContentSetup: { model: `models/${model}` },
      fieldMask: "model",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.name) return json(data.error ? { error: data.error } : { error: { message: "Gemini no devolvió el token." } }, res.ok ? 502 : res.status, cors);
  return json({ token: data.name, model, expiresInSec: TOKEN_TTL_MIN * 60 }, 200, cors);
}

async function generate({ model, request }, env, cors) {
  if (!TEXT_MODELS.includes(model)) return error(400, `Modelo no permitido: ${model}`, cors);
  if (!request || !Array.isArray(request.contents)) return error(400, "Falta 'request.contents'.", cors);
  const { systemInstruction, contents, generationConfig = {} } = request; // se descarta todo lo demás (tools, etc.)
  generationConfig.maxOutputTokens = Math.min(generationConfig.maxOutputTokens || MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
  const res = await fetch(`${GEMINI}/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({ systemInstruction, contents, generationConfig }),
  });
  return new Response(res.body, { status: res.status, headers: { ...cors, "Content-Type": "application/json" } });
}

function isAllowedOrigin(origin, env) {
  if (!origin) return false;
  const list = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes(origin);
}

function corsHeaders(origin) {
  const h = { Vary: "Origin" };
  if (origin) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function error(status, message, cors) {
  return json({ error: { code: status, message } }, status, cors);
}
