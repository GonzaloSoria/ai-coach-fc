// Módulo de captura: compartir pantalla pasivo (getDisplayMedia) de la pantalla completa.
// No toca el proceso del juego: es lo mismo que compartir pantalla en Meet o Discord.
//
// Toma 1 fotograma por segundo de TODA la pantalla, lo reduce y lo guarda en un búfer
// circular. El coach analiza mini-clips con los últimos fotogramas para ver el movimiento.

// Temporizador en un Web Worker: el navegador frena mucho menos los timers de un worker
// cuando la pestaña queda en segundo plano (mientras jugás).
export function createWorkerTimer() {
  const src = `let id=null;onmessage=e=>{clearInterval(id);if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}`;
  const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
  const worker = new Worker(url);
  return {
    start(ms, fn) { worker.onmessage = fn; worker.postMessage(ms); },
    stop() { worker.postMessage(0); },
    destroy() { worker.terminate(); URL.revokeObjectURL(url); },
  };
}

export class ScreenCapture {
  constructor({ video, frameWidth = 960, quality = 0.6, bufferSize = 30, onFrame, onEnded }) {
    this.video = video;
    this.frameWidth = frameWidth;
    this.quality = quality;
    this.bufferSize = bufferSize;
    this.onFrame = onFrame;
    this.onEnded = onEnded;
    this.stream = null;
    this.track = null;
    this.imageCapture = null;
    this.timer = null;
    this.busy = false;
    this.buffer = []; // [{ t, b64 }]
    this.canvas = document.createElement("canvas");
    this.stats = { fps: 0, ms: 0, width: 0, height: 0 };
    this._ticks = [];
  }

  get active() { return !!this.track && this.track.readyState === "live"; }

  async start(fps = 1) {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error("Este navegador no permite capturar la pantalla. Usá Chrome o Edge en la PC.");
    }
    this.stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 } },
      audio: false,
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
    });
    this.track = this.stream.getVideoTracks()[0];
    this.track.addEventListener("ended", () => { this.stop(); this.onEnded?.(); });
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});
    // ImageCapture sigue entregando fotogramas aunque la pestaña no esté visible.
    if ("ImageCapture" in window) this.imageCapture = new ImageCapture(this.track);
    this.buffer = [];
    this.timer = createWorkerTimer();
    this.timer.start(Math.round(1000 / fps), () => this._tick());
    this._tick();
  }

  stop() {
    this.timer?.stop(); this.timer?.destroy(); this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.track = null; this.imageCapture = null;
    this.video.srcObject = null;
  }

  async _grab() {
    if (this.imageCapture) {
      try { return await this.imageCapture.grabFrame(); } catch { /* cae al video */ }
    }
    return this.video.videoWidth ? this.video : null;
  }

  // Dibuja el fotograma completo reducido a maxW y devuelve JPEG en base64 (sin "data:").
  _encode(frame, maxW, quality) {
    const fw = frame.width || frame.videoWidth, fh = frame.height || frame.videoHeight;
    const scale = Math.min(1, maxW / fw);
    const w = Math.round(fw * scale), h = Math.round(fh * scale);
    const c = this.canvas;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    c.getContext("2d").drawImage(frame, 0, 0, w, h);
    return c.toDataURL("image/jpeg", quality).split(",")[1];
  }

  async _tick() {
    if (this.busy || !this.active) return;
    this.busy = true;
    const t0 = performance.now();
    try {
      const frame = await this._grab();
      if (!frame) return;
      this.stats.width = frame.width || frame.videoWidth;
      this.stats.height = frame.height || frame.videoHeight;
      const b64 = this._encode(frame, this.frameWidth, this.quality);
      this._lastFrame?.close?.();
      this._lastFrame = frame;
      this.buffer.push({ t: Date.now(), b64 });
      if (this.buffer.length > this.bufferSize) this.buffer.shift();
      this.onFrame?.(this.buffer[this.buffer.length - 1]);
    } finally {
      const now = performance.now();
      this.stats.ms = now - t0;
      this._ticks.push(now);
      while (this._ticks.length && now - this._ticks[0] > 5000) this._ticks.shift();
      this.stats.fps = this._ticks.length / 5;
      this.busy = false;
    }
  }

  // Devuelve hasta n fotogramas repartidos en los últimos spanMs (del más viejo al más nuevo).
  clip(n = 4, spanMs = 6000) {
    const now = Date.now();
    const recent = this.buffer.filter((f) => now - f.t <= spanMs + 500);
    if (recent.length <= n) return recent;
    const out = [];
    for (let i = 0; i < n; i++) out.push(recent[Math.round((i * (recent.length - 1)) / (n - 1))]);
    return out;
  }

  latest() { return this.buffer[this.buffer.length - 1] || null; }

  // Fotograma actual a mayor resolución (para pre-partido o momentos marcados).
  snapshot(maxW = 1280, quality = 0.8) {
    const f = this._lastFrame;
    if (!f) return this.latest()?.b64 || null;
    try { return this._encode(f, maxW, quality); } catch { return this.latest()?.b64 || null; }
  }
}
