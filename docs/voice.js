// Voz del coach con Gemini Live (audio nativo, ~0,5-0,9 s hasta que empieza a hablar).
// El cerebro decide QUÉ decir; acá se le pasa la indicación (y el último fotograma) a una sesión
// de Gemini Live, que la dice con voz natural. El audio llega como PCM 16 bits a 24 kHz.

import { liveSocketUrl } from "./gemini.js";

export const DEFAULT_VOICE_MODEL = "gemini-3.1-flash-live-preview";
export const VOICE_MODELS = {
  "gemini-3.1-flash-live-preview": "Flash Live (el más rápido)",
  "gemini-4-live": "Gemini 4 Live",
  "gemini-3.8-live": "Gemini 3.8 Live",
};
export const VOICES = {
  Puck: "Puck · enérgico",
  Fenrir: "Fenrir · intenso",
  Charon: "Charon · grave",
  Orus: "Orus · firme",
  Kore: "Kore · voz femenina",
  Aoede: "Aoede · voz femenina suave",
};

const OUT_RATE = 24000;
const CONNECT_TIMEOUT_MS = 12000;
const TURN_TIMEOUT_MS = 20000;
const RETRY_AFTER_FAIL_MS = 45000;

export class CoachVoice {
  constructor({ getModel, getVoice, getSystem, getRaf, onTurn, onSpeaking, onLevel, onStatus }) {
    Object.assign(this, { getModel, getVoice, getSystem, onTurn, onSpeaking, onLevel, onStatus });
    this.getRaf = getRaf || (() => window.requestAnimationFrame.bind(window));
    this.ws = null;
    this.ready = false;
    this.connecting = null;
    this.handle = null;        // para reanudar la sesión si Google corta la conexión
    this.turn = null;          // lo que está diciendo ahora
    this.pending = null;       // próxima indicación (si llega mientras habla)
    this.sources = new Set();
    this.playhead = 0;
    this.speaking = false;
    this.failedUntil = 0;
  }

  // Llamar desde un click: los navegadores no dejan reproducir audio sin interacción.
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.gain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
  }

  get live() { return !!(this.ws && this.ready); }

  async connect() {
    if (this.live) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        await this._open();
      } catch (err) {
        if (!this.handle) throw err;
        this.handle = null; // la sesión anterior ya no se puede reanudar: empezar una nueva
        await this._open();
      }
    })().finally(() => (this.connecting = null));
    return this.connecting;
  }

  async _open() {
    const model = this.getModel();
    const url = await liveSocketUrl(model);
    const t0 = performance.now();
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        try { ws.close(); } catch {}
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error("Gemini Live no respondió a tiempo.")), CONNECT_TIMEOUT_MS);
      ws.onopen = () => ws.send(JSON.stringify({
        setup: {
          model: `models/${model}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.getVoice() } } },
          },
          systemInstruction: { parts: [{ text: this.getSystem() }] },
          outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: this.handle ? { handle: this.handle } : {},
        },
      }));
      ws.onmessage = (ev) => {
        const msg = parse(ev.data);
        if (!msg) return;
        if (!settled && msg.setupComplete) {
          settled = true; clearTimeout(timer);
          this.ws = ws; this.ready = true;
          this.onStatus?.("live", `${model} · conectado en ${Math.round(performance.now() - t0)} ms`);
          resolve();
          return;
        }
        if (this.ws === ws) this._onMessage(msg);
      };
      ws.onclose = (e) => {
        if (!settled) return fail(new Error(`Gemini Live cerró la conexión (${e.code}${e.reason ? `: ${e.reason}` : ""}).`));
        if (this.ws !== ws) return;
        this.ws = null; this.ready = false;
        this.pending = null; // una indicación vieja ya no sirve; la próxima abre otra sesión
        this._endTurn();
        this.onStatus?.("closed", e.reason || "");
      };
    });
  }

  // Dice una indicación. Devuelve false si la voz de Gemini no está disponible (usar otra voz).
  async say(text, { frame, priority = false, meta } = {}) {
    if (Date.now() < this.failedUntil) return false;
    try {
      await this.connect();
    } catch (err) {
      this.failedUntil = Date.now() + RETRY_AFTER_FAIL_MS;
      this.onStatus?.("error", err.message);
      return false;
    }
    const item = { text, frame, meta };
    if (priority) this._flush();
    if (this.turn) {
      // Está generando otra frase: si es urgente se corta la actual; la nueva sale apenas termine.
      if (priority) this.turn.muted = true;
      this.pending = item;
      return true;
    }
    this._send(item);
    return true;
  }

  _send({ text, frame, meta }) {
    this.turn = { text: "", chunks: [], meta, sentAt: performance.now(), firstAudioMs: null, muted: false };
    clearTimeout(this.turnTimer);
    this.turnTimer = setTimeout(() => this._endTurn(), TURN_TIMEOUT_MS);
    if (frame) this.ws.send(JSON.stringify({ realtimeInput: { video: { mimeType: "image/jpeg", data: frame } } }));
    this.ws.send(JSON.stringify({ realtimeInput: { text } }));
  }

  _onMessage(msg) {
    const upd = msg.sessionResumptionUpdate;
    if (upd?.resumable && upd.newHandle) this.handle = upd.newHandle;
    if (msg.goAway) this.reconnectSoon = true; // Google avisa que va a cortar: reconectar al terminar la frase
    const sc = msg.serverContent;
    if (!sc) return;
    for (const part of sc.modelTurn?.parts || []) {
      const d = part.inlineData;
      if (d?.data && (!d.mimeType || d.mimeType.startsWith("audio/pcm"))) this._audio(d.data);
    }
    if (sc.outputTranscription?.text && this.turn) this.turn.text += sc.outputTranscription.text;
    if (sc.turnComplete || sc.interrupted) this._endTurn();
  }

  _audio(b64) {
    const t = this.turn;
    if (!t || t.muted) return;
    const bin = atob(b64);
    const n = bin.length >> 1;
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (s >= 0x8000) s -= 0x10000;
      f[i] = s / 32768;
    }
    if (t.firstAudioMs == null) t.firstAudioMs = Math.round(performance.now() - t.sentAt);
    t.chunks.push(f);
    this._play(f);
  }

  _endTurn() {
    clearTimeout(this.turnTimer);
    const t = this.turn;
    this.turn = null;
    if (t && !t.muted && t.chunks.length) {
      const len = t.chunks.reduce((a, c) => a + c.length, 0);
      const audio = new Float32Array(len);
      let o = 0;
      for (const c of t.chunks) { audio.set(c, o); o += c.length; }
      this.onTurn?.({ text: t.text.trim(), audio, duration: len / OUT_RATE, firstAudioMs: t.firstAudioMs, meta: t.meta });
    }
    if (this.pending && this.live) {
      const next = this.pending;
      this.pending = null;
      this._send(next);
    } else if (this.reconnectSoon && this.live) {
      this.reconnectSoon = false;
      const old = this.ws;
      this.ws = null; this.ready = false;
      try { old.close(); } catch {}
      this.connect().catch(() => {});
    }
  }

  // ---------- Audio ----------
  _play(samples) {
    const ctx = this.ctx;
    if (!ctx) return;
    const buf = ctx.createBuffer(1, samples.length, OUT_RATE);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain);
    const at = Math.max(ctx.currentTime + 0.03, this.playhead);
    src.start(at);
    this.playhead = at + buf.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      if (!this.sources.size) this._setSpeaking(false);
    };
    this._setSpeaking(true);
  }

  _flush() {
    for (const s of [...this.sources]) { try { s.stop(); } catch {} }
    this.sources.clear();
    this.playhead = 0;
    this._setSpeaking(false);
  }

  // Vuelve a reproducir una frase ya dicha (no gasta la API).
  replay(audio) {
    this.unlock();
    this._flush();
    this._play(audio);
  }

  _setSpeaking(on) {
    if (on === this.speaking) return;
    this.speaking = on;
    this.onSpeaking?.(on);
    if (on) this._meter();
    else this.onLevel?.(0);
  }

  _meter() {
    if (!this.speaking || !this.analyser) return;
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    this.onLevel?.(Math.min(1, Math.sqrt(sum / data.length) * 4));
    this.getRaf()(() => this._meter());
  }

  // ---------- Ciclo de vida ----------
  // Cambió el plan, la voz o el modelo: la próxima frase abre una sesión nueva con esa configuración.
  reset() {
    this.handle = null;
    this._close();
  }

  stop() {
    this._flush();
    this.pending = null;
    this._close();
  }

  _close() {
    const ws = this.ws;
    this.ws = null; this.ready = false;
    this.turn = null;
    this.reconnectSoon = false;
    clearTimeout(this.turnTimer);
    try { ws?.close(); } catch {}
  }
}

function parse(data) {
  try {
    return JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
  } catch {
    return null;
  }
}
