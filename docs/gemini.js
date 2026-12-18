// Conexión con Gemini. La web nunca guarda una API key:
//  - "server": usa el servidor del coach (worker/), que guarda la key y da tokens temporales.
//  - "dev":    solo para desarrollo (abrir la web con #dev); usa una key guardada en este navegador.

import { API_BASE } from "./config.js";

const GOOGLE = "https://generativelanguage.googleapis.com";
const WS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage";
const DEV_KEY = "aicoachfc.devkey";
const SERVER = API_BASE.replace(/\/+$/, "");

export const devKey = {
  get: () => localStorage.getItem(DEV_KEY) || "",
  set: (k) => (k ? localStorage.setItem(DEV_KEY, k) : localStorage.removeItem(DEV_KEY)),
};

export const connectionMode = () => (SERVER ? "server" : devKey.get() ? "dev" : "none");
export const isConnected = () => connectionMode() !== "none";

const NOT_CONNECTED = "El coach todavía no está conectado a su servidor (ver README → Servidor del coach).";

// generateContent: devuelve el Response tal cual (mismo formato que la API de Google).
export function generate(model, request, { signal } = {}) {
  const mode = connectionMode();
  if (mode === "server") {
    return fetch(`${SERVER}/generate`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, request }),
    });
  }
  if (mode === "dev") {
    return fetch(`${GOOGLE}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": devKey.get() },
      body: JSON.stringify(request),
    });
  }
  return Promise.reject(Object.assign(new Error(NOT_CONNECTED), { status: 0 }));
}

// URL del WebSocket de Gemini Live para una sesión de voz nueva.
export async function liveSocketUrl(model) {
  const mode = connectionMode();
  if (mode === "server") {
    const res = await fetch(`${SERVER}/live-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      throw Object.assign(new Error(data.error?.message || `El servidor no dio el token de voz (${res.status}).`), { status: res.status });
    }
    return `${WS}.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(data.token)}`;
  }
  if (mode === "dev") return `${WS}.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(devKey.get())}`;
  throw new Error(NOT_CONNECTED);
}
