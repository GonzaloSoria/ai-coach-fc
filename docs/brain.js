// Cerebro táctico: llamadas a la API de Gemini con salida JSON estructurada.

const API = "https://generativelanguage.googleapis.com/v1beta/models";

// Probado: Flash-Lite responde en 1-2,5 s (ideal en vivo); Flash normal es más profundo pero tarda más.
export const DEFAULT_LIVE_MODEL = "gemini-flash-lite-latest";
export const DEFAULT_REPORT_MODEL = "gemini-flash-latest";
const FALLBACK_MODEL = DEFAULT_LIVE_MODEL;

const BASE_SYSTEM = `Sos "AI Coach FC", un entrenador de EA Sports FC de nivel competitivo (eSports, Top 200 de FUT Champions).
Hablás en español rioplatense, directo y concreto, como un coach al lado del jugador.
Conocés a fondo: posicionamiento, uso del cursor (cambio de jugador), contención (jockey), presión con el segundo hombre (R1/RB),
tácticas y roles, ajustes rápidos de la cruceta, gestión de la energía y los cambios, y lectura del radar.
Reglas:
- Basate solo en lo que se ve en las imágenes y en el historial. Si algo no se ve con claridad, no lo inventes.
- Priorizá un solo consejo, el más importante. Nada de listas largas.
- Usá la "meta actual" del parche que te pasan como referencia principal.`;

export class CoachBrain {
  constructor({ getKey, getLiveModel, getReportModel, getMeta }) {
    this.getKey = getKey;
    this.getLiveModel = getLiveModel;
    this.getReportModel = getReportModel;
    this.getMeta = getMeta;
  }

  get ready() { return !!this.getKey(); }

  _system(extra) {
    return `${BASE_SYSTEM}\n\nMeta actual del parche (JSON):\n${this.getMeta()}\n\n${extra}`;
  }

  // Si el modelo elegido está saturado (503/429/500), reintenta una vez con Flash-Lite.
  async _call(opts) {
    const model = opts.model;
    try {
      return await this._request({ ...opts, model });
    } catch (err) {
      if (err.retryable && model !== FALLBACK_MODEL) {
        opts.onFallback?.(model);
        return this._request({ ...opts, model: FALLBACK_MODEL });
      }
      throw err;
    }
  }

  async _request({ model, system, parts, schema, temperature = 0.4, timeoutMs = 60000 }) {
    const key = this.getKey();
    if (!key) throw new Error("Falta la API key de Gemini (Configuración).");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
      signal: ctrl.signal,
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts }],
        generationConfig: { temperature, responseMimeType: "application/json", responseSchema: schema },
      }),
    });
    } catch (e) {
      const err = new Error(e.name === "AbortError" ? `${model} tardó demasiado en responder` : `Sin conexión con Gemini (${e.message})`);
      err.retryable = true;
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let msg = `${res.status}`;
      try { msg += ` · ${(await res.json()).error?.message ?? ""}`; } catch {}
      if (res.status === 404) msg += " (revisá el nombre del modelo)";
      if (res.status === 429) msg += " (límite de uso: subí el intervalo)";
      if (res.status === 403) msg += " (revisá la API key)";
      if (res.status === 503) msg += " (modelo saturado)";
      const err = new Error(`${model}: ${msg}`);
      err.retryable = [429, 500, 503].includes(res.status);
      throw err;
    }
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text) throw new Error("La IA no devolvió respuesta (puede haber sido bloqueada).");
    return JSON.parse(text);
  }

  static img(b64, label) {
    return [{ text: label }, { inline_data: { mime_type: "image/jpeg", data: b64 } }];
  }

  // En vivo: radar + marcador + energía (+ pantalla completa opcional) e historial reciente.
  async live({ images, history, onFallback }) {
    const parts = [];
    for (const [label, b64] of images) if (b64) parts.push(...CoachBrain.img(b64, label));
    parts.push({
      text: `Historial reciente (lo que ya dijiste, no lo repitas salvo que el error siga):\n${history || "(sin historial)"}\n\n` +
        `Analizá el momento actual y devolvé el consejo más útil ahora mismo.`,
    });
    return this._call({
      model: this.getLiveModel(),
      timeoutMs: 20000,
      onFallback,
      system: this._system(`Estás EN VIVO. El jugador está jugando y no puede leer: la "frase" se le dice por voz.
- estado "verde": va bien o hizo un buen ajuste. "amarillo": sugerencia de cambio, táctica o ajuste de cruceta. "rojo": vicio o error que se repite.
- Recién desde el minuto 55-60 sugerí cambios por energía.
- "frase": máximo 8 palabras, imperativo, sin explicaciones.
- "detalle": una o dos oraciones con el porqué, para leer después.`),
      parts,
      schema: {
        type: "OBJECT",
        properties: {
          estado: { type: "STRING", enum: ["verde", "amarillo", "rojo"] },
          frase: { type: "STRING", description: "Máximo 8 palabras, para decir por voz" },
          detalle: { type: "STRING" },
          minuto: { type: "STRING", description: "Minuto del partido si se lee en el marcador, si no vacío" },
          marcador: { type: "STRING", description: "Resultado si se lee, si no vacío" },
        },
        required: ["estado", "frase", "detalle"],
      },
    });
  }

  // Pre-partido: captura de la plantilla rival.
  async pre({ image, onFallback }) {
    return this._call({
      model: this.getReportModel(),
      timeoutMs: 60000,
      onFallback,
      system: this._system(`Estás en el PRE-PARTIDO. Te muestran la plantilla o alineación del rival.
Detectá su formación, sus jugadores clave y sus puntos débiles, y armá el plan de juego.`),
      parts: [...CoachBrain.img(image, "Plantilla rival:"), { text: "Armá el plan para este partido." }],
      schema: {
        type: "OBJECT",
        properties: {
          rival: { type: "STRING", description: "Formación y estilo probable del rival" },
          amenazas: { type: "ARRAY", items: { type: "STRING" } },
          debilidades: { type: "ARRAY", items: { type: "STRING" } },
          formacion_sugerida: { type: "STRING" },
          plan_de_juego: { type: "STRING" },
          ajustes_cruceta: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: ["rival", "plan_de_juego", "formacion_sugerida"],
      },
    });
  }

  // Post-partido: momentos guardados + historial completo.
  async post({ moments, log, onFallback }) {
    const parts = [];
    moments.forEach((m, i) => parts.push(...CoachBrain.img(m.image, `Momento ${i + 1} (${m.time}${m.marked ? ", marcado por el jugador" : ""}):`)));
    parts.push({ text: `Historial de consejos durante el partido:\n${log || "(vacío)"}\n\nArmá el reporte post-partido.` });
    return this._call({
      model: this.getReportModel(),
      timeoutMs: 60000,
      onFallback,
      system: this._system(`Estás en el POST-PARTIDO. Revisá los momentos críticos.
Para cada momento: qué pasó, cuál fue el error o acierto mecánico (cursor, contención, R1/presión, pase extra, posicionamiento, cambios)
y cómo lo resuelve un jugador profesional. Cerrá con las 3 prioridades para entrenar
y UN ÚNICO objetivo concreto y medible para el próximo partido.`),
      parts,
      temperature: 0.3,
      schema: {
        type: "OBJECT",
        properties: {
          resumen: { type: "STRING" },
          momentos: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                momento: { type: "STRING" },
                que_paso: { type: "STRING" },
                error_o_acierto: { type: "STRING" },
                como_lo_resuelve_un_pro: { type: "STRING" },
              },
              required: ["momento", "que_paso", "error_o_acierto", "como_lo_resuelve_un_pro"],
            },
          },
          prioridades: { type: "ARRAY", items: { type: "STRING" } },
          objetivo_proximo_partido: { type: "STRING" },
          resultado: { type: "STRING", description: "Resultado final si se ve, si no vacío" },
        },
        required: ["resumen", "momentos", "prioridades", "objetivo_proximo_partido"],
      },
    });
  }
}
