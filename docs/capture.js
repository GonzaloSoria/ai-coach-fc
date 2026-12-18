// Módulo de captura: compartir pantalla pasivo (getDisplayMedia) + recortes por zonas.
// No toca el proceso del juego: es lo mismo que compartir pantalla en Meet o Discord.

export const DEFAULT_REGIONS = {
  marcador: { x: 0.02, y: 0.02, w: 0.22, h: 0.07 },
  radar:    { x: 0.36, y: 0.80, w: 0.28, h: 0.18 },
  energia:  { x: 0.30, y: 0.55, w: 0.40, h: 0.30 },
};

// Temporizador en un Web Worker: el navegador frena mucho menos los timers de un worker
// cuando la pestaña queda en segundo plano (mientras jugás).
function createWorkerTimer() {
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
  constructor({ video, regions, onTick, onEnded }) {
    this.video = video;
    this.regions = regions;
    this.onTick = onTick;
    this.onEnded = onEnded;
    this.stream = null;
    this.track = null;
    this.imageCapture = null;
    this.timer = null;
    this.busy = false;
    this.lastFrame = null; // ImageBitmap o el elemento <video>
    this.stats = { fps: 0, ms: 0, width: 0, height: 0 };
    this._ticks = [];
  }

  get active() { return !!this.track && this.track.readyState === "live"; }

  async start(fps = 2) {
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
    // ImageCapture sigue entregando frames aunque la pestaña no esté visible.
    if ("ImageCapture" in window) this.imageCapture = new ImageCapture(this.track);

    this.timer = createWorkerTimer();
    this.timer.start(Math.round(1000 / fps), () => this._tick());
  }

  stop() {
    this.timer?.stop(); this.timer?.destroy(); this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.track = null; this.imageCapture = null;
    this.video.srcObject = null;
    if (this.lastFrame?.close) this.lastFrame.close();
    this.lastFrame = null;
  }

  async _grab() {
    if (this.imageCapture) {
      try { return await this.imageCapture.grabFrame(); } catch { /* cae al video */ }
    }
    return this.video.videoWidth ? this.video : null;
  }

  async _tick() {
    if (this.busy || !this.active) return;
    this.busy = true;
    const t0 = performance.now();
    try {
      const frame = await this._grab();
      if (!frame) return;
      if (this.lastFrame?.close && this.lastFrame !== frame) this.lastFrame.close();
      this.lastFrame = frame;
      const w = frame.width || frame.videoWidth;
      const h = frame.height || frame.videoHeight;
      this.stats.width = w; this.stats.height = h;
      this.onTick?.(frame, w, h);
    } finally {
      const now = performance.now();
      this.stats.ms = now - t0;
      this._ticks.push(now);
      while (this._ticks.length && now - this._ticks[0] > 3000) this._ticks.shift();
      this.stats.fps = this._ticks.length / 3;
      this.busy = false;
    }
  }

  // Dibuja una zona del frame en un canvas (tamaño máximo maxW).
  static drawRegion(frame, fw, fh, r, canvas, maxW = 640) {
    const sx = Math.round(r.x * fw), sy = Math.round(r.y * fh);
    const sw = Math.max(1, Math.round(r.w * fw)), sh = Math.max(1, Math.round(r.h * fh));
    const scale = Math.min(1, maxW / sw);
    const dw = Math.round(sw * scale), dh = Math.round(sh * scale);
    if (canvas.width !== dw || canvas.height !== dh) { canvas.width = dw; canvas.height = dh; }
    canvas.getContext("2d").drawImage(frame, sx, sy, sw, sh, 0, 0, dw, dh);
    return canvas;
  }

  // Devuelve un JPEG en base64 (sin el prefijo data:) de una zona o del frame completo.
  snapshot(region = null, maxW = 768, quality = 0.75) {
    const f = this.lastFrame;
    if (!f) return null;
    const fw = f.width || f.videoWidth, fh = f.height || f.videoHeight;
    const r = region || { x: 0, y: 0, w: 1, h: 1 };
    const c = document.createElement("canvas");
    ScreenCapture.drawRegion(f, fw, fh, r, c, maxW);
    return c.toDataURL("image/jpeg", quality).split(",")[1];
  }
}
