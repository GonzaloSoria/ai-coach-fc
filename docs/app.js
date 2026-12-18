import { ScreenCapture, DEFAULT_REGIONS } from "./capture.js";
import { CoachBrain, DEFAULT_LIVE_MODEL, DEFAULT_REPORT_MODEL } from "./brain.js";
import { historyRepo } from "./storage.js";

const $ = (id) => document.getElementById(id);
const STORE = "aicoachfc.v1";
const MAX_MOMENTS = 40;
const STATE_MAP = { verde: "green", amarillo: "yellow", rojo: "red" };

// ---------- Configuración persistente ----------
let defaultMeta = "{}";
const cfg = Object.assign(
  {
    key: "",
    liveModel: DEFAULT_LIVE_MODEL,
    reportModel: DEFAULT_REPORT_MODEL,
    interval: 15,
    cooldown: 25,
    voice: true,
    full: true,
    meta: "",
    regions: structuredClone(DEFAULT_REGIONS),
  },
  JSON.parse(localStorage.getItem(STORE) || "{}"),
);
const save = () => localStorage.setItem(STORE, JSON.stringify(cfg));

// ---------- Estado de la sesión ----------
const session = { moments: [], log: [], startedAt: 0, inFlight: false, lastSpeak: 0, analysisTimer: null };

// ---------- Módulos ----------
const brain = new CoachBrain({
  getKey: () => cfg.key.trim(),
  getLiveModel: () => cfg.liveModel?.trim() || DEFAULT_LIVE_MODEL,
  getReportModel: () => cfg.reportModel?.trim() || DEFAULT_REPORT_MODEL,
  getMeta: () => cfg.meta || defaultMeta,
});

const capture = new ScreenCapture({
  video: $("preview"),
  regions: cfg.regions,
  onTick: (frame, w, h) => {
    for (const name of Object.keys(cfg.regions)) {
      ScreenCapture.drawRegion(frame, w, h, cfg.regions[name], $(`crop-${name}`), 480);
    }
  },
  onEnded: () => stopCoach("Se dejó de compartir la pantalla."),
});

// ---------- Avatar y voz ----------
const avatar = $("avatar");
const STATE_LABEL = { idle: "En espera", green: "Vas bien", yellow: "Ajuste", red: "Alerta" };
function setAvatar(state, text) {
  avatar.dataset.state = state;
  avatar.querySelector(".avatar-label").textContent = STATE_LABEL[state] || STATE_LABEL.idle;
  if (text != null) $("avatarText").textContent = text;
  avatar.classList.remove("pulse"); void avatar.offsetWidth; avatar.classList.add("pulse");
}

let esVoice = null;
function pickVoice() {
  const voices = speechSynthesis.getVoices();
  esVoice = voices.find((v) => /es[-_](AR|UY)/i.test(v.lang)) ||
    voices.find((v) => /es[-_](419|MX|US)/i.test(v.lang)) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith("es")) || null;
}
if ("speechSynthesis" in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

function speak(text, priority = false) {
  if (!cfg.voice || !("speechSynthesis" in window) || !text) return;
  const now = Date.now();
  const minGap = (priority ? Math.min(10, cfg.cooldown) : cfg.cooldown) * 1000;
  if (now - session.lastSpeak < minGap) return;
  session.lastSpeak = now;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = esVoice?.lang || "es-AR";
  if (esVoice) u.voice = esVoice;
  u.rate = 1.12;
  speechSynthesis.speak(u);
}

// ---------- Feed ----------
const clock = () => {
  const s = Math.floor((Date.now() - (session.startedAt || Date.now())) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
function addFeed(state, title, detail = "") {
  const li = document.createElement("li");
  li.dataset.s = state;
  const t = document.createElement("span"); t.className = "t"; t.textContent = clock();
  const b = document.createElement("strong"); b.textContent = title;
  li.append(t, b);
  if (detail) { const d = document.createElement("span"); d.className = "d"; d.textContent = detail; li.append(d); }
  $("feed").prepend(li);
  while ($("feed").children.length > 100) $("feed").lastChild.remove();
}

// ---------- Regiones: dibujo y calibración ----------
const layer = $("regionsLayer");
const activeRegion = () => document.querySelector('input[name="region"]:checked').value;

function renderRegions() {
  layer.innerHTML = "";
  for (const [name, r] of Object.entries(cfg.regions)) {
    const d = document.createElement("div");
    d.className = "region-box" + (name === activeRegion() ? " active" : "") + (r.y < 0.06 ? " label-below" : "");
    d.dataset.r = name;
    const tag = document.createElement("span"); tag.textContent = name === "energia" ? "energía" : name;
    d.append(tag);
    Object.assign(d.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
    layer.append(d);
  }
}

let drag = null;
const rel = (e) => {
  const b = layer.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) };
};
layer.addEventListener("pointerdown", (e) => { drag = rel(e); layer.setPointerCapture(e.pointerId); });
layer.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const p = rel(e);
  const r = { x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) };
  if (r.w > 0.01 && r.h > 0.01) { cfg.regions[activeRegion()] = r; renderRegions(); }
});
layer.addEventListener("pointerup", () => { if (drag) { drag = null; save(); } });
document.querySelectorAll('input[name="region"]').forEach((i) => i.addEventListener("change", renderRegions));
$("btnResetRegions").onclick = () => { cfg.regions = structuredClone(DEFAULT_REGIONS); capture.regions = cfg.regions; save(); renderRegions(); };

// Mantener la proporción de la vista previa igual a la captura.
$("preview").addEventListener("loadedmetadata", (e) => {
  const v = e.target;
  if (v.videoWidth) $("previewWrap").style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
});

// ---------- Análisis en vivo ----------
function historyText() {
  return session.log.slice(-6).map((l) => `[${l.time}] ${l.estado}: ${l.frase}`).join("\n");
}

function storeMoment(image, marked = false) {
  if (!image) return;
  session.moments.push({ image, time: clock(), marked });
  if (session.moments.length > MAX_MOMENTS) {
    // Descartar el más viejo que no haya sido marcado a mano.
    const i = session.moments.findIndex((m) => !m.marked);
    session.moments.splice(i >= 0 ? i : 0, 1);
  }
  $("keyCount").textContent = session.moments.length;
}

async function analyzeLive() {
  if (!capture.lastFrame || session.inFlight) return;
  const full = capture.snapshot(null, 960, 0.7);
  if (!brain.ready) { storeMoment(full); return; }
  session.inFlight = true;
  avatar.classList.add("thinking");
  try {
    const images = [
      ["Marcador y reloj:", capture.snapshot(cfg.regions.marcador, 512)],
      ["Radar / minimapa:", capture.snapshot(cfg.regions.radar, 640, 0.85)],
      ["Zona del jugador controlado (barra de energía):", capture.snapshot(cfg.regions.energia, 640)],
    ];
    if (cfg.full) images.push(["Pantalla completa (reducida):", full]);
    const t0 = performance.now();
    const r = await brain.live({ images, history: historyText(), onFallback: fallbackNote });
    const state = STATE_MAP[r.estado] || "yellow";
    session.log.push({ time: clock(), estado: r.estado, frase: r.frase, detalle: r.detalle, minuto: r.minuto, marcador: r.marcador });
    updateScoreboard(r, performance.now() - t0);
    const tag = [r.minuto && `min ${r.minuto}`, r.marcador].filter(Boolean).join(" · ");
    setAvatar(state, r.frase);
    addFeed(state, r.frase, [r.detalle, tag && `(${tag})`].filter(Boolean).join(" "));
    speak(r.frase, state === "red");
    storeMoment(full, false);
  } catch (err) {
    addFeed("error", "Error del coach", err.message);
    setAvatar("idle", "No pude analizar");
  } finally {
    session.inFlight = false;
    avatar.classList.remove("thinking");
  }
}

// ---------- Tablero de datos ----------
function updateScoreboard(r, latencyMs) {
  if (r?.marcador) $("statScore").textContent = r.marcador.replace(/\s*-\s*/, " : ").toUpperCase();
  if (r?.minuto) {
    const m = parseInt(r.minuto, 10);
    $("statMinute").textContent = Number.isFinite(m) ? `${m}'` : r.minuto;
  }
  $("statTips").textContent = session.log.length;
  const reds = session.log.filter((l) => l.estado === "rojo").length;
  $("statAlerts").textContent = reds;
  $("statAlerts").classList.toggle("hot", reds > 0);
  if (latencyMs != null) $("statLatency").textContent = `${(latencyMs / 1000).toFixed(1)} s`;
}
function resetScoreboard() {
  $("statScore").textContent = "— : —";
  $("statMinute").textContent = "—";
  $("statLatency").textContent = "—";
  $("statFps").textContent = "—";
  updateScoreboard(null);
}

function fallbackNote(model) {
  addFeed("yellow", "Modelo saturado", `${model} no respondió; reintentando con ${DEFAULT_LIVE_MODEL}.`);
}

// Temporizador de análisis (también en un worker para que no se frene en segundo plano).
function startAnalysisLoop() {
  stopAnalysisLoop();
  if (!$("chkAuto").checked) return;
  const src = `let id;onmessage=e=>{clearInterval(id);if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}`;
  const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
  const w = new Worker(url);
  w.onmessage = analyzeLive;
  w.postMessage(Math.max(5, cfg.interval) * 1000);
  session.analysisTimer = { w, url };
}
function stopAnalysisLoop() {
  if (!session.analysisTimer) return;
  session.analysisTimer.w.terminate();
  URL.revokeObjectURL(session.analysisTimer.url);
  session.analysisTimer = null;
}

// ---------- Iniciar / detener ----------
let statsTimer = null;
async function startCoach() {
  try {
    await capture.start(2);
  } catch (err) {
    if (err.name !== "NotAllowedError") addFeed("error", "No se pudo capturar", err.message);
    return;
  }
  session.startedAt = Date.now();
  if (session.reported) {
    // El partido anterior ya tiene reporte: arrancamos uno nuevo.
    session.log = [];
    session.moments = [];
    session.reported = false;
    $("keyCount").textContent = 0;
    resetScoreboard();
  }
  document.body.classList.add("is-live");
  $("previewEmpty").hidden = true;
  $("btnStart").hidden = true;
  $("btnStop").hidden = false;
  $("statusBadge").textContent = "Capturando";
  $("statusBadge").classList.add("on");
  if (brain.ready) {
    setAvatar("green", "Coach activo. ¡A jugar!");
    addFeed("green", "Coach iniciado", `Análisis cada ${cfg.interval} s con ${brain.getLiveModel()}.`);
  } else {
    setAvatar("yellow", "Solo captura: falta la API key");
    addFeed("yellow", "Modo solo captura", "Cargá tu API key de Gemini en Configuración para activar los consejos.");
  }
  startAnalysisLoop();
  statsTimer = setInterval(() => {
    const s = capture.stats;
    $("stats").textContent = `${s.fps.toFixed(1)} fps · ${s.ms.toFixed(1)} ms · ${s.width}x${s.height}`;
    $("statFps").textContent = `${s.fps.toFixed(1)} fps`;
  }, 1000);
}

function stopCoach(reason) {
  stopAnalysisLoop();
  clearInterval(statsTimer);
  if (capture.active) capture.stop();
  document.body.classList.remove("is-live");
  $("statFps").textContent = "—";
  $("previewEmpty").hidden = false;
  $("btnStart").hidden = false;
  $("btnStop").hidden = true;
  $("statusBadge").textContent = "Detenido";
  $("statusBadge").classList.remove("on");
  $("stats").textContent = "— fps · — ms · —";
  setAvatar("idle", "Coach detenido");
  addFeed("idle", "Coach detenido", reason || `${session.moments.length} momentos guardados para el reporte.`);
}

$("btnStart").onclick = startCoach;
$("btnStop").onclick = () => stopCoach();
$("btnAnalyzeNow").onclick = () => { if (capture.active) analyzeLive(); else addFeed("yellow", "Primero iniciá el coach"); };
$("btnMark").onclick = () => {
  if (!capture.active) return addFeed("yellow", "Primero iniciá el coach");
  storeMoment(capture.snapshot(null, 1280, 0.8), true);
  addFeed("yellow", "★ Momento marcado", "Se va a revisar en el reporte post-partido.");
};
$("chkAuto").onchange = () => { if (capture.active) startAnalysisLoop(); };

// ---------- Pestañas ----------
document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
  document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = p.dataset.panel !== t.dataset.tab));
}));

// ---------- Reportes ----------
function el(tag, text, cls) { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
function list(items) { const ul = el("ul"); (items || []).forEach((i) => ul.append(el("li", i))); return ul; }
function section(box, title, content) { box.append(el("h3", title)); box.append(typeof content === "string" ? el("p", content) : content); }

async function withBusy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = "Analizando…";
  try { await fn(); } catch (err) { addFeed("error", "Error del coach", err.message); }
  finally { btn.disabled = false; btn.textContent = label; }
}

$("btnPre").onclick = () => withBusy($("btnPre"), async () => {
  if (!capture.active) throw new Error("Iniciá el coach y mostrá la plantilla rival en pantalla.");
  const r = await brain.pre({ image: capture.snapshot(null, 1280, 0.85), onFallback: fallbackNote });
  const box = $("preReport"); box.innerHTML = "";
  section(box, "Rival", r.rival);
  if (r.amenazas?.length) section(box, "Amenazas", list(r.amenazas));
  if (r.debilidades?.length) section(box, "Debilidades", list(r.debilidades));
  section(box, "Formación sugerida", r.formacion_sugerida);
  section(box, "Plan de juego", r.plan_de_juego);
  if (r.ajustes_cruceta?.length) section(box, "Ajustes de cruceta", list(r.ajustes_cruceta));
  setAvatar("yellow", "Plan listo. Revisalo antes de arrancar.");
});

$("btnPost").onclick = () => withBusy($("btnPost"), async () => {
  if (!session.moments.length) throw new Error("No hay momentos guardados todavía.");
  // Hasta 12 imágenes: todas las marcadas + muestras parejas del resto.
  const marked = session.moments.filter((m) => m.marked).slice(-8);
  const rest = session.moments.filter((m) => !m.marked);
  const n = Math.max(0, 12 - marked.length);
  const step = rest.length / Math.max(1, n);
  const sampled = Array.from({ length: Math.min(n, rest.length) }, (_, i) => rest[Math.floor(i * step)]);
  const moments = [...sampled, ...marked].sort((a, b) => a.time.localeCompare(b.time));
  const log = session.log.map((l) => `[${l.time}] ${l.estado}: ${l.frase} — ${l.detalle}`).join("\n");
  const r = await brain.post({ moments, log, onFallback: fallbackNote });
  const box = $("postReport"); box.innerHTML = "";
  const goal = el("div", null, "goal");
  goal.append(el("b", "🎯 Objetivo para el próximo partido: "), document.createTextNode(r.objetivo_proximo_partido || "—"));
  box.append(goal);
  section(box, "Resumen", r.resumen);
  (r.momentos || []).forEach((m) => {
    const d = el("div", null, "moment");
    d.append(el("b", m.momento), el("p", `Qué pasó: ${m.que_paso}`), el("p", `Error / acierto: ${m.error_o_acierto}`), el("p", `Cómo lo resuelve un pro: ${m.como_lo_resuelve_un_pro}`));
    box.append(d);
  });
  section(box, "Prioridades para entrenar", list(r.prioridades));
  await historyRepo.add({
    date: new Date().toISOString(),
    result: r.resultado || "",
    summary: r.resumen,
    goal: r.objetivo_proximo_partido || "",
    priorities: r.prioridades || [],
    alerts: session.log.filter((l) => l.estado === "rojo").length,
    tips: session.log.length,
  });
  session.reported = true;
  renderHistory();
  setAvatar("green", "Reporte listo. Guardado en el historial.");
});

// ---------- Historial ----------
async function renderHistory() {
  const items = await historyRepo.list();
  const ul = $("history"); ul.innerHTML = "";
  if (!items.length) { ul.append(el("li", "Todavía no hay partidos. Generá un reporte post-partido para guardar el primero.", "muted")); return; }
  for (const m of items) {
    const li = el("li");
    const date = new Date(m.date).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
    li.append(el("span", `${date}${m.result ? " · " + m.result : ""} · ${m.tips} consejos · ${m.alerts} alertas rojas`, "h-date"));
    li.append(el("span", `🎯 ${m.goal || "—"}`, "h-goal"));
    li.append(el("span", m.summary || ""));
    ul.append(li);
  }
}
$("btnClearHistory").onclick = async () => {
  if (!confirm("¿Borrar todo el historial de partidos?")) return;
  await historyRepo.clear();
  renderHistory();
};

// ---------- Avatar flotante (Document Picture-in-Picture) ----------
$("btnPip").onclick = async () => {
  if (!("documentPictureInPicture" in window)) {
    addFeed("yellow", "Avatar flotante no disponible", "Necesita Chrome o Edge actualizado en la PC.");
    return;
  }
  if (documentPictureInPicture.window) { documentPictureInPicture.window.close(); return; }
  const pip = await documentPictureInPicture.requestWindow({ width: 280, height: 210 });
  const link = pip.document.createElement("link");
  link.rel = "stylesheet"; link.href = new URL("styles.css", location.href).href;
  pip.document.head.append(link);
  pip.document.body.className = "pip";
  pip.document.body.append(avatar);
  pip.addEventListener("pagehide", () => $("avatarSlot").append(avatar));
};

// ---------- Diálogo de configuración ----------
const dlg = $("settings");
function fillSettings() {
  $("cfgKey").value = cfg.key;
  $("cfgLiveModel").value = brain.getLiveModel();
  $("cfgReportModel").value = brain.getReportModel();
  $("cfgInterval").value = cfg.interval;
  $("cfgCooldown").value = cfg.cooldown;
  $("cfgVoice").checked = cfg.voice;
  $("cfgFull").checked = cfg.full;
  $("cfgMeta").value = cfg.meta || defaultMeta;
  $("metaError").textContent = "";
}
$("btnSettings").onclick = () => { fillSettings(); dlg.showModal(); };
$("btnMetaReset").onclick = () => { $("cfgMeta").value = defaultMeta; };
$("btnTestVoice").onclick = () => { const v = cfg.voice; cfg.voice = true; session.lastSpeak = 0; speak("Cuidado con sacar a los centrales"); cfg.voice = v; };
$("btnSave").onclick = (e) => {
  try { JSON.parse($("cfgMeta").value); } catch { e.preventDefault(); $("metaError").textContent = "El JSON de la meta no es válido."; return; }
  cfg.key = $("cfgKey").value.trim();
  cfg.liveModel = $("cfgLiveModel").value.trim() || DEFAULT_LIVE_MODEL;
  cfg.reportModel = $("cfgReportModel").value.trim() || DEFAULT_REPORT_MODEL;
  cfg.interval = Math.min(120, Math.max(5, +$("cfgInterval").value || 15));
  cfg.cooldown = Math.min(120, Math.max(5, +$("cfgCooldown").value || 25));
  cfg.voice = $("cfgVoice").checked;
  cfg.full = $("cfgFull").checked;
  cfg.meta = $("cfgMeta").value.trim() === defaultMeta.trim() ? "" : $("cfgMeta").value;
  save();
  if (capture.active) startAnalysisLoop();
  addFeed("green", "Configuración guardada", brain.ready ? "Consejos con IA activados." : "Sin API key: solo captura.");
};

// ---------- Inicio ----------
(async () => {
  try { defaultMeta = JSON.stringify(await (await fetch("meta_actual.json")).json(), null, 2); } catch {}
  delete cfg.model; // configuración vieja de un solo modelo
  renderRegions();
  renderHistory();
  if (!brain.ready) addFeed("yellow", "Configurá tu API key", "Tocá ⚙ Configuración para pegar tu API key de Gemini. Sin key igual podés probar la captura.");
})();
