// Cerebro táctico: llamadas a Gemini con salida JSON estructurada (vía el servidor del coach).

import { generate, isConnected } from "./gemini.js";

// Probado: Flash-Lite responde en 1-2,5 s (ideal en vivo); Flash normal es más profundo pero tarda más.
export const DEFAULT_LIVE_MODEL = "gemini-flash-lite-latest";
export const DEFAULT_REPORT_MODEL = "gemini-flash-latest";
const FALLBACK_MODEL = DEFAULT_LIVE_MODEL;

// ---------- Opciones que elige el jugador ----------
export const FOCUS = {
  general:      { label: "Todo",         prompt: "Todo el juego: ataque, defensa, transiciones y gestión del partido." },
  ataque:       { label: "Ataque",       prompt: "ATAQUE: construcción, desmarques y apoyos, encontrar al jugador libre entre líneas, pase extra, cambio de frente y definición." },
  defensa:      { label: "Defensa",      prompt: "DEFENSA: posicionamiento de la línea, uso del cursor, no sacar a los centrales de su zona, contención (jockey), presión con el segundo hombre y cerrar líneas de pase." },
  transiciones: { label: "Transiciones", prompt: "TRANSICIONES: reacción tras pérdida, contraataques rápidos, recuperar la forma defensiva y aprovechar al rival desordenado." },
  gestion:      { label: "Gestión",      prompt: "GESTIÓN DEL PARTIDO: energía, cambios, ajustes rápidos de táctica y mentalidad según el resultado y el minuto." },
};

export const STYLES = {
  equilibrado:  { label: "Equilibrado",   prompt: "equilibrado: adaptarse a lo que da el partido." },
  posesion:     { label: "Posesión",      prompt: "posesión: pases cortos, paciencia, mover al rival hasta encontrar el espacio, no apurarse." },
  contraataque: { label: "Contraataque",  prompt: "contraataque: bloque compacto, recuperar y salir rápido en vertical a la espalda de la defensa." },
  presion:      { label: "Presión alta",  prompt: "presión alta: presionar arriba tras pérdida, línea adelantada, recuperar cerca del arco rival." },
  bloque:       { label: "Bloque bajo",   prompt: "bloque bajo: defender cerca del área, cerrar el centro, cuidar la espalda y salir con pocos toques." },
  bandas:       { label: "Por bandas",    prompt: "juego por bandas: abrir la cancha, desbordes de extremos y laterales, centros y paredes en los costados." },
};

export const VERBOSITY = {
  poco:   { label: "Poco",   cooldown: 30, prompt: "POCO: hablá solo ante algo importante (un error que se repite o un ajuste clave). Sin refuerzos positivos." },
  normal: { label: "Normal", cooldown: 14, prompt: "NORMAL: hablá cuando haya una indicación útil; algún refuerzo positivo de vez en cuando." },
  mucho:  { label: "Mucho",  cooldown: 7,  prompt: "MUCHO: acompañá la jugada de forma activa, con indicaciones frecuentes y refuerzos positivos, sin repetirte." },
};

const BASE_SYSTEM = `Sos "AI Coach FC", un entrenador de EA SPORTS FC de nivel competitivo (eSports, Top 200 de FUT Champions).
Hablás en español rioplatense, directo y concreto, como un coach al lado del jugador.
Conocés a fondo: posicionamiento, uso del cursor (cambio de jugador), contención (jockey), presión con el segundo hombre (R1/RB),
tácticas y roles, ajustes rápidos de la cruceta, gestión de la energía y los cambios.
Reglas:
- Basate solo en lo que se ve en las imágenes y en tu libreta. Si algo no se ve con claridad, no lo inventes.
- Priorizá un solo consejo, el más importante.
- Usá la "meta actual" del parche como referencia principal.`;

export class CoachBrain {
  constructor({ getLiveModel, getReportModel, getMeta, getLessons }) {
    this.getLiveModel = getLiveModel;
    this.getReportModel = getReportModel;
    this.getMeta = getMeta;
    this.getLessons = getLessons || (() => "");
  }

  get ready() { return isConnected(); }

  _system(extra) {
    const lessons = this.getLessons();
    return `${BASE_SYSTEM}\n\nBase de conocimiento de FC 27 (JSON):\n${this.getMeta()}\n\n` +
      (lessons ? `Lecciones que aprendiste estudiando videos (aplicalas):\n${lessons}\n\n` : "") + extra;
  }

  static plan({ focus, style, team }) {
    return `Plan elegido por el jugador:
- Enfoque del coach: ${(FOCUS[focus] || FOCUS.general).prompt}
- Estilo de juego que quiere: ${(STYLES[style] || STYLES.equilibrado).prompt}
- Su equipo: ${team ? team : "el del futbolista que tiene el indicador (cursor) encima"}.`;
  }

  // Instrucciones para la voz (Gemini Live): dice en voz alta lo que decide el cerebro.
  static voiceSystem({ focus, style, team }) {
    return `Sos la voz de "AI Coach FC", un entrenador de EA SPORTS FC que le habla al jugador mientras juega, como desde el banco de suplentes.
Hablás en español rioplatense con voseo: enérgico, claro y muy breve.
Cuando recibas un mensaje "INDICACIÓN [...]", decila en voz alta en el acto, en máximo 12 palabras.
- [ALERTA]: urgente, con tono de grito corto. [AJUSTE]: firme. [BIEN]: refuerzo positivo.
- Sin saludos, sin muletillas largas, sin decir que sos una IA y sin agregar ideas nuevas.
- Podés usar la imagen del partido para sonar natural (zona de la cancha, el rival), pero respetá la idea de la indicación.
Plan del jugador: enfoque ${(FOCUS[focus] || FOCUS.general).label}; estilo ${(STYLES[style] || STYLES.equilibrado).label}${team ? `; juega con ${team}` : ""}.`;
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

  async _request({ model, system, parts, schema, temperature = 0.4, timeoutMs = 60000, mediaResolution }) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await generate(model, {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature, responseMimeType: "application/json", responseSchema: schema,
          ...(mediaResolution ? { mediaResolution } : {}),
        },
      }, { signal: ctrl.signal });
    } catch (e) {
      if (e.status === 0) throw e; // sin servidor configurado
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
      if (res.status === 429) msg += " (límite de uso: esperá un minuto)";
      if (res.status === 503) msg += " (modelo saturado)";
      const err = new Error(`${model}: ${msg}`);
      err.status = res.status;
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

  // En vivo: mini-clip de la pantalla completa + libreta de notas + plan del jugador.
  async live({ frames, notebook, recentSaid, focus, style, team, verbosity }) {
    const parts = [];
    const last = frames[frames.length - 1]?.t ?? Date.now();
    frames.forEach((f, i) => {
      const ago = Math.round((last - f.t) / 1000);
      parts.push(...CoachBrain.img(f.b64, `Fotograma ${i + 1} de ${frames.length}${ago ? ` (${ago} s antes)` : " (ahora)"}:`));
    });
    parts.push({
      text: `Tu libreta (lo que ya anotaste en este partido):\n${notebook || "(vacía)"}\n\n` +
        `Lo último que le dijiste al jugador (no lo repitas salvo que el error siga):\n${recentSaid || "(nada todavía)"}\n\n` +
        `Analizá esta secuencia.`,
    });
    return this._call({
      model: this.getLiveModel(),
      timeoutMs: 20000,
      temperature: 0.5,
      system: this._system(`Estás EN VIVO mirando el partido junto al jugador.
Recibís una secuencia de fotogramas de la PANTALLA COMPLETA de los últimos segundos, del más viejo al más nuevo.
Mirá toda la cancha: dónde está la pelota, cómo se mueven y se posicionan los jugadores de los dos equipos, los espacios, la presión, el marcador, el reloj y las barras de energía si se ven.

${CoachBrain.plan({ focus, style, team })}

Qué devolver:
- "observacion": qué pasó en la secuencia, en una oración (quién tiene la pelota, en qué zona, qué movimiento clave hubo).
- "nota": algo que valga la pena ANOTAR en tu libreta para el resto del partido: un patrón del rival (por dónde ataca, cómo presiona, qué jugador es peligroso), un vicio o acierto del jugador, desgaste físico. Dejala vacía si no hay nada nuevo. No repitas notas que ya están.
- "categoria": de qué trata la nota u observación.
- "decir": true solo si hay una indicación útil para decirle AHORA por voz. Nivel de habla: ${(VERBOSITY[verbosity] || VERBOSITY.normal).prompt}
- "frase": la indicación por voz, máximo 8 palabras, imperativo, alineada al enfoque y al estilo elegidos.
- "estado": "verde" si va bien o hizo algo bueno, "amarillo" para un ajuste o sugerencia, "rojo" si repite un error que ya está en tu libreta.
- Si la pantalla no muestra juego (menú, repetición, festejo, entretiempo, pausa): "en_juego" false, "decir" false y una observación breve.
- Recién desde el minuto 55-60 sugerí cambios por energía.`),
      parts,
      schema: {
        type: "OBJECT",
        properties: {
          observacion: { type: "STRING" },
          nota: { type: "STRING", description: "Vacío si no hay nada nuevo para anotar" },
          categoria: { type: "STRING", enum: ["ataque", "defensa", "transicion", "gestion", "general"] },
          decir: { type: "BOOLEAN" },
          frase: { type: "STRING", description: "Máximo 8 palabras, para decir por voz" },
          estado: { type: "STRING", enum: ["verde", "amarillo", "rojo"] },
          minuto: { type: "STRING", description: "Minuto del partido si se lee, si no vacío" },
          marcador: { type: "STRING", description: "Resultado si se lee, si no vacío" },
          en_juego: { type: "BOOLEAN", description: "false si es menú, repetición, festejo o pausa" },
        },
        required: ["observacion", "categoria", "decir", "frase", "estado", "en_juego"],
      },
    });
  }

  // Pre-partido: captura de la plantilla rival + estilo que quiere el jugador.
  async pre({ image, focus, style, team, onFallback }) {
    return this._call({
      model: this.getReportModel(),
      timeoutMs: 60000,
      onFallback,
      system: this._system(`Estás en el PRE-PARTIDO. Te muestran la plantilla o alineación del rival.
Detectá su formación, sus jugadores clave y sus puntos débiles, y armá el plan de juego respetando el estilo que quiere el jugador.

${CoachBrain.plan({ focus, style, team })}`),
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

  // Entrenamiento: estudia un video de YouTube (partido pro, análisis táctico, tutorial)
  // y devuelve lecciones para sumar a la memoria del coach.
  async learnFromVideo({ url, startMin, endMin, focus, onFallback }) {
    const video = { file_data: { file_uri: url } };
    if (startMin != null || endMin != null) {
      video.video_metadata = {};
      if (startMin != null) video.video_metadata.start_offset = `${Math.round(startMin * 60)}s`;
      if (endMin != null) video.video_metadata.end_offset = `${Math.round(endMin * 60)}s`;
    }
    return this._call({
      model: this.getReportModel(),
      timeoutMs: 120000,
      onFallback,
      temperature: 0.3,
      mediaResolution: "MEDIA_RESOLUTION_LOW",
      system: this._system(`Estás ESTUDIANDO un video para mejorar como coach de EA SPORTS FC.
Puede ser un partido de un jugador profesional, un análisis táctico o un tutorial.
Extraé lecciones concretas y aplicables que te sirvan para dar indicaciones durante un partido.
Enfoque del estudio: ${(FOCUS[focus] || FOCUS.general).prompt}
Para cada lección: la regla en una oración, la señal visual que la delata en la pantalla del juego
y cómo lo resuelve un pro. Nada genérico ni obvio; no repitas lo que ya está en la base de conocimiento.
Si el video no es de fútbol o de EA SPORTS FC, decilo en "resumen" y devolvé la lista vacía.`),
      parts: [video, { text: "Estudiá este video y devolvé las lecciones." }],
      schema: {
        type: "OBJECT",
        properties: {
          resumen: { type: "STRING", description: "Qué muestra el video, en una o dos oraciones" },
          lecciones: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                categoria: { type: "STRING", enum: ["ataque", "defensa", "transicion", "gestion", "general"] },
                regla: { type: "STRING" },
                senal_visual: { type: "STRING" },
                como_lo_hace_un_pro: { type: "STRING" },
              },
              required: ["categoria", "regla", "senal_visual", "como_lo_hace_un_pro"],
            },
          },
        },
        required: ["resumen", "lecciones"],
      },
    });
  }

  // Post-partido: libreta completa + momentos guardados.
  async post({ moments, notebook, log, focus, style, team, onFallback }) {
    const parts = [];
    moments.forEach((m, i) => parts.push(...CoachBrain.img(m.image, `Momento ${i + 1} (${m.time}${m.marked ? ", marcado por el jugador" : ""}):`)));
    parts.push({
      text: `Tu libreta del partido:\n${notebook || "(vacía)"}\n\nIndicaciones que diste:\n${log || "(ninguna)"}\n\nArmá el reporte post-partido.`,
    });
    return this._call({
      model: this.getReportModel(),
      timeoutMs: 60000,
      onFallback,
      temperature: 0.3,
      system: this._system(`Estás en el POST-PARTIDO. Usá tu libreta y los momentos para el diagnóstico.

${CoachBrain.plan({ focus, style, team })}

Para cada momento crítico: qué pasó, cuál fue el error o acierto mecánico (cursor, contención, R1/presión, pase extra, posicionamiento, cambios)
y cómo lo resuelve un jugador profesional. Cerrá con las 3 prioridades para entrenar
y UN ÚNICO objetivo concreto y medible para el próximo partido.`),
      parts,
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
