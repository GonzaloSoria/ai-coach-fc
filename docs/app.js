import { ScreenCapture, createWorkerTimer } from "./capture.js";
import { CoachBrain, DEFAULT_LIVE_MODEL, DEFAULT_REPORT_MODEL, FOCUS, STYLES, VERBOSITY } from "./brain.js";
import { historyRepo, lessonsRepo } from "./storage.js";
import { connectionMode, devKey } from "./gemini.js";
import { CoachVoice, DEFAULT_VOICE_MODEL, VOICE_MODELS, VOICES } from "./voice.js";

const $ = (id) => document.getElementById(id);
const STORE = "aicoachfc.v1";
const MAX_MOMENTS = 60;
const MAX_LESSONS_IN_PROMPT = 25;
const STATE_MAP = { verde: "green", amarillo: "yellow", rojo: "red" };
const CAT_LABEL = { ataque: "Ataque", defensa: "Defensa", transicion: "Transición", gestion: "Gestión", general: "General", pausa: "Pausa" };

// ---------- Configuración persistente ----------
let defaultMeta = "{}";
const cfg = Object.assign(
  {
    liveModel: DEFAULT_LIVE_MODEL,
    voiceModel: DEFAULT_VOICE_MODEL,
    voiceName: "Puck",
    captions: false,
    reportModel: DEFAULT_REPORT_MODEL,
    interval: 6,
    frames: 4,
    voice: true,
    meta: "",
    focus: "general",
    style: "equilibrado",
    verbosity: "normal",
    team: "",
  },
  JSON.parse(localStorage.getItem(STORE) || "{}"),
);
// La API key ya no se configura en la web: si quedó de una versión anterior, pasa al modo desarrollador.
if (cfg.key) { devKey.set(cfg.key.trim()); }
for (const old of ["key", "model", "regions", "full", "cooldown"]) delete cfg[old]; // claves de versiones anteriores
if (!VOICE_MODELS[cfg.voiceModel]) cfg.voiceModel = DEFAULT_VOICE_MODEL;
if (!VOICES[cfg.voiceName]) cfg.voiceName = "Puck";
if (!FOCUS[cfg.focus]) cfg.focus = "general";
if (!STYLES[cfg.style]) cfg.style = "equilibrado";
if (!VERBOSITY[cfg.verbosity]) cfg.verbosity = "normal";
const save = () => localStorage.setItem(STORE, JSON.stringify(cfg));
save(); // guarda la configuración ya migrada (sin la key vieja)

// ---------- Estado del partido ----------
const session = {
  notes: [],      // notas de la libreta: { time, cat, text }
  obs: [],        // observaciones de cada análisis: { time, cat, text }
  log: [],        // indicaciones dichas: { time, estado, frase, detalle }
  moments: [],    // fotogramas para el post-partido: { image, time, marked }
  startedAt: 0,
  inFlight: false,
  lastSpeak: 0,
  lastMomentAt: 0,
  backoffUntil: 0,
  lastError: "",
  lastAnalysisAt: 0,
  reported: false,
};
let lessonsCache = [];

// ---------- Módulos ----------
const brain = new CoachBrain({
  getLiveModel: () => cfg.liveModel?.trim() || DEFAULT_LIVE_MODEL,
  getReportModel: () => cfg.reportModel?.trim() || DEFAULT_REPORT_MODEL,
  getMeta: () => cfg.meta || defaultMeta,
  getLessons: () => lessonsCache.slice(0, MAX_LESSONS_IN_PROMPT)
    .map((l) => `- (${CAT_LABEL[l.categoria] || l.categoria}) ${l.regla} Señal: ${l.senal_visual}`).join("\n"),
});

const capture = new ScreenCapture({
  video: $("preview"),
  frameWidth: 960,
  quality: 0.6,
  onEnded: () => stopCoach("Se dejó de compartir la pantalla."),
});

const plan = () => ({ focus: cfg.focus, style: cfg.style, team: cfg.team.trim(), verbosity: cfg.verbosity });

// ---------- Utilidades de interfaz ----------
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
const clock = () => {
  const s = Math.floor((Date.now() - (session.startedAt || Date.now())) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const minuteLabel = (r) => {
  const m = parseInt(r?.minuto, 10);
  return Number.isFinite(m) ? `${m}'` : clock();
};

// ---------- Avatar y voz ----------
const avatar = $("avatar");
const STATE_LABEL = { idle: "En espera", green: "Vas bien", yellow: "Ajuste", red: "Alerta" };
function setAvatar(state, text) {
  avatar.dataset.state = state;
  $("miniAvatar").dataset.state = state;
  avatar.querySelector(".avatar-label").textContent = STATE_LABEL[state] || STATE_LABEL.idle;
  if (text != null) $("avatarText").textContent = text;
  avatar.classList.remove("pulse"); void avatar.offsetWidth; avatar.classList.add("pulse");
}

// Voz del coach: Gemini Live. Si no está disponible, se usa la voz del navegador como respaldo.
const voice = new CoachVoice({
  getModel: () => cfg.voiceModel,
  getVoice: () => cfg.voiceName,
  getSystem: () => CoachBrain.voiceSystem(plan()),
  getRaf: () => {
    const w = window.documentPictureInPicture?.window || window;
    return w.requestAnimationFrame.bind(w);
  },
  onTurn: (t) => {
    const m = t.meta || {};
    addVoiceItem({ state: m.state || "yellow", time: m.time || clock(), text: t.text || m.frase, audio: t.audio, duration: t.duration });
    if (t.firstAudioMs != null) $("statVoice").textContent = `${(t.firstAudioMs / 1000).toFixed(1)} s`;
  },
  onSpeaking: (on) => {
    avatar.classList.toggle("speaking", on);
    $("miniAvatar").classList.toggle("speaking", on);
    if (!cfg.captions && capture.active) $("avatarText").textContent = on ? "Hablando…" : "Mirando el partido…";
  },
  onLevel: (lvl) => avatar.style.setProperty("--lvl", lvl.toFixed(3)),
  onStatus: (kind, detail) => {
    if (kind === "error") {
      $("statVoice").textContent = "Respaldo";
      if (detail !== session.lastVoiceError) addFeed("yellow", "Voz de Gemini no disponible", `${detail} Mientras tanto habla la voz del navegador.`);
      session.lastVoiceError = detail;
    } else if (kind === "live") {
      session.lastVoiceError = "";
    }
  },
});

let esVoice = null;
function pickVoice() {
  const voices = speechSynthesis.getVoices();
  esVoice = voices.find((v) => /es[-_](AR|UY)/i.test(v.lang)) ||
    voices.find((v) => /es[-_](419|MX|US)/i.test(v.lang)) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith("es")) || null;
}
if ("speechSynthesis" in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

function browserSpeak(text) {
  if (!text || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = esVoice?.lang || "es-AR";
  if (esVoice) u.voice = esVoice;
  u.rate = 1.12;
  speechSynthesis.speak(u);
}

const VOICE_TAG = { red: "ALERTA", yellow: "AJUSTE", green: "BIEN" };

// El coach dice una indicación en voz alta. Devuelve true si la va a decir
// (respeta la pausa entre frases según "Cuánto habla").
function coachSay(frase, { state = "yellow", detail = "", frame = null, time = clock(), force = false } = {}) {
  if (!frase) return false;
  if (!cfg.voice && !force) return false;
  const now = Date.now();
  const cooldown = VERBOSITY[cfg.verbosity].cooldown;
  const gap = (state === "red" ? Math.min(8, cooldown) : cooldown) * 1000;
  if (!force && now - session.lastSpeak < gap) return false;
  if (!force) session.lastSpeak = now; // el saludo y las pruebas no frenan la primera indicación
  setAvatar(state, cfg.captions ? frase : null);
  const prompt = `INDICACIÓN [${VOICE_TAG[state] || "AJUSTE"}]: ${frase}${detail ? `\nLo que se ve: ${detail}` : ""}`;
  voice.say(prompt, { frame, priority: state === "red", meta: { state, time, frase } }).then((ok) => {
    if (ok) return;
    browserSpeak(frase);
    addVoiceItem({ state, time, text: frase });
  });
  return true;
}

// ---------- Indicaciones (feed) ----------
function addFeed(state, title, detail = "", time = clock()) {
  const li = el("li");
  li.dataset.s = state;
  li.append(el("span", time, "t"), el("strong", title));
  if (detail) li.append(el("span", detail, "d"));
  $("feed").prepend(li);
  while ($("feed").children.length > 120) $("feed").lastChild.remove();
}

// Cada indicación queda como un audio: se escucha de nuevo con ▶ (el texto solo con "Subtítulos").
const fmtDur = (sec) => `0:${String(Math.max(1, Math.round(sec))).padStart(2, "0")}`;
function addVoiceItem({ state, time, text, audio, duration }) {
  const li = el("li", null, "voice");
  li.dataset.s = state;
  const play = el("button", null, "play");
  play.type = "button";
  play.title = "Escuchar de nuevo";
  play.setAttribute("aria-label", "Escuchar de nuevo");
  play.innerHTML = '<svg><use href="#i-play"/></svg>';
  play.onclick = () => (audio ? voice.replay(audio) : browserSpeak(text));
  const wave = el("span", null, "wave");
  const seed = [...(text || "x")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  for (let i = 0; i < 18; i++) {
    const b = el("i");
    b.style.height = `${25 + (((seed >>> (i % 24)) * (i + 3)) % 75)}%`;
    wave.append(b);
  }
  li.append(play, el("span", time, "t"), wave, el("span", audio ? fmtDur(duration) : "voz PC", "dur"),
    el("span", STATE_LABEL[state] || "Ajuste", "tag"), el("span", text || "", "cap"));
  $("feed").prepend(li);
  while ($("feed").children.length > 120) $("feed").lastChild.remove();
}

// ---------- Libreta del coach ----------
function addNotebook(kind, cat, text, time) {
  const list = $("notebook");
  list.querySelector(".empty")?.remove();
  const li = el("li", null, kind);
  const c = el("span", CAT_LABEL[cat] || "General", "cat"); c.dataset.c = cat;
  li.append(el("span", time, "min"), el("span", text, "txt"), c, el("span", kind === "note" ? "Nota" : "Observación", "kind"));
  applySearch(li);
  list.prepend(li);
  while (list.children.length > 250) list.lastChild.remove();
}
function resetNotebook() {
  $("notebook").innerHTML = "";
  $("notebook").append(el("li", "Cuando arranque el partido, el coach va a anotar acá lo que ve: patrones del rival, tus aciertos y tus vicios.", "empty muted"));
}
// Buscador del menú lateral: filtra la libreta (⌘K / Ctrl+K para enfocarlo).
function applySearch(li) {
  const q = norm($("search").value || "");
  li.classList.toggle("filtered", !!q && !norm(li.textContent).includes(q));
}
$("search").oninput = () => $("notebook").querySelectorAll("li:not(.empty)").forEach(applySearch);
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("search").focus(); }
});
$("chkObs").onchange = () => $("notebook").classList.toggle("hide-obs", !$("chkObs").checked);

const norm = (t) => t.toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
function isDuplicateNote(text) {
  const n = norm(text);
  return session.notes.slice(-12).some((x) => {
    const m = norm(x.text);
    return m === n || (n.length > 20 && (m.includes(n) || n.includes(m)));
  });
}

// Evita repetir casi la misma indicación en poco tiempo (comparación por palabras).
function isRepeatedTip(frase) {
  const words = (t) => new Set(norm(t).split(" ").filter((w) => w.length > 2));
  const a = words(frase);
  if (!a.size) return false;
  return session.log.slice(-3).some((l) => {
    if (Date.now() - l.at > 45000) return false;
    const b = words(l.frase);
    const inter = [...a].filter((w) => b.has(w)).length;
    return inter / Math.min(a.size, b.size || 1) >= 0.6;
  });
}

function notebookText() {
  const notes = session.notes.slice(-15).map((n) => `[${n.time}] (${CAT_LABEL[n.cat] || n.cat}) ${n.text}`);
  const obs = session.obs.slice(-3).map((o) => `[${o.time}] Recién: ${o.text}`);
  return [...notes, ...obs].join("\n");
}

// ---------- Tira de fotogramas ----------
function renderFilmstrip(frames) {
  const latest = frames[frames.length - 1];
  if (latest) {
    $("heroBg").style.backgroundImage = `url(data:image/jpeg;base64,${latest.b64})`;
    $("heroBg").classList.add("has-frame");
  }
  const figs = $("filmstrip").querySelectorAll("figure");
  const last = frames[frames.length - 1]?.t ?? Date.now();
  figs.forEach((fig, i) => {
    const f = frames[frames.length - figs.length + i];
    const img = fig.querySelector("img");
    if (f) {
      img.src = `data:image/jpeg;base64,${f.b64}`;
      const ago = Math.round((last - f.t) / 1000);
      fig.querySelector("figcaption").textContent = ago ? `-${ago} s` : "ahora";
    } else {
      img.removeAttribute("src");
      fig.querySelector("figcaption").textContent = "—";
    }
  });
}

// ---------- Tablero ----------
function updateScoreboard(r, latencyMs) {
  if (r?.marcador) $("statScore").textContent = r.marcador.replace(/\s*-\s*/, " : ").toUpperCase();
  if (r?.minuto) {
    const m = parseInt(r.minuto, 10);
    $("statMinute").textContent = Number.isFinite(m) ? `${m}'` : r.minuto;
  }
  $("statTips").textContent = session.log.length;
  $("statNotes").textContent = session.notes.length;
  const reds = session.log.filter((l) => l.estado === "rojo").length;
  $("statAlerts").textContent = reds;
  $("statAlerts").classList.toggle("hot", reds > 0);
  if (latencyMs != null) $("statLatency").textContent = `${(latencyMs / 1000).toFixed(1)} s`;
}
function resetScoreboard() {
  $("statScore").textContent = "— : —";
  $("statMinute").textContent = "—";
  $("statLatency").textContent = "—";
  updateScoreboard(null);
}

// ---------- Momentos para el post-partido ----------
function storeMoment(image, marked = false) {
  if (!image) return;
  session.moments.push({ image, time: clock(), marked });
  session.lastMomentAt = Date.now();
  if (session.moments.length > MAX_MOMENTS) {
    // Raleo: se descarta uno de cada dos no marcados, así quedan momentos de todo el partido.
    let keep = true;
    session.moments = session.moments.filter((m) => m.marked || (keep = !keep));
  }
  $("keyCount").textContent = session.moments.length;
}

// ---------- Análisis en vivo ----------
async function analyzeLive() {
  if (!capture.active || session.inFlight || Date.now() < session.backoffUntil) return;
  const frames = capture.clip(cfg.frames, cfg.interval * 1000);
  if (!frames.length) return;
  renderFilmstrip(frames);
  session.lastAnalysisAt = Date.now();
  session.clips = (session.clips || 0) + 1;
  $("statClips").textContent = session.clips;
  const latest = frames[frames.length - 1];
  if (!brain.ready) {
    if (Date.now() - session.lastMomentAt > 30000) storeMoment(latest.b64);
    return;
  }
  session.inFlight = true;
  avatar.classList.add("thinking");
  $("filmstrip").classList.add("sending");
  const t0 = performance.now();
  try {
    const r = await brain.live({
      frames,
      notebook: notebookText(),
      recentSaid: session.log.slice(-4).map((l) => `[${l.time}] ${l.frase}`).join("\n"),
      ...plan(),
    });
    session.lastError = "";
    const time = minuteLabel(r);
    const cat = r.en_juego === false ? "pausa" : (r.categoria || "general");

    // 1) Observación de la secuencia (no se repiten las pausas seguidas).
    if (r.observacion && !(cat === "pausa" && session.obs.at(-1)?.cat === "pausa")) {
      session.obs.push({ time, cat, text: r.observacion });
      addNotebook("obs", cat, r.observacion, time);
    }

    // 2) Nota para la libreta (patrones, vicios, aciertos).
    const nota = (r.nota || "").trim();
    let important = false;
    if (r.en_juego !== false && nota && !isDuplicateNote(nota)) {
      session.notes.push({ time, cat, text: nota });
      addNotebook("note", cat, nota, time);
      important = true;
    }

    // 3) Indicación hablada (Gemini Live ve el último fotograma y la dice con su voz).
    const isRed = r.estado === "rojo";
    if (r.en_juego !== false && r.decir && r.frase && (isRed || !isRepeatedTip(r.frase))) {
      const state = STATE_MAP[r.estado] || "yellow";
      if (coachSay(r.frase, { state, detail: r.observacion, frame: latest.b64, time })) {
        session.log.push({ time, at: Date.now(), estado: r.estado, frase: r.frase, detalle: r.observacion });
        important = important || state === "red";
      }
    }

    updateScoreboard(r, performance.now() - t0);
    if (important || Date.now() - session.lastMomentAt > 30000) storeMoment(latest.b64);
  } catch (err) {
    if (err.status === 429) {
      session.backoffUntil = Date.now() + 30000;
      addFeed("yellow", "Límite del plan gratis", "Pauso el análisis 30 segundos. Si se repite, subí los segundos entre análisis en Configuración.");
    } else if (err.message !== session.lastError) {
      addFeed("error", "Error del coach", err.message);
    }
    session.lastError = err.message;
  } finally {
    session.inFlight = false;
    avatar.classList.remove("thinking");
    $("filmstrip").classList.remove("sending");
  }
}

let analysisTimer = null;
function startAnalysisLoop() {
  stopAnalysisLoop();
  if (!$("chkAuto").checked) return;
  analysisTimer = createWorkerTimer();
  session.loopStartedAt = Date.now();
  session.lastAnalysisAt = 0;
  analysisTimer.start(Math.max(4, cfg.interval) * 1000, analyzeLive);
}
function stopAnalysisLoop() {
  analysisTimer?.stop(); analysisTimer?.destroy(); analysisTimer = null;
}

// ---------- Iniciar / detener ----------
let statsTimer = null;
async function startCoach() {
  voice.unlock(); // dentro del click: habilita el audio
  try {
    await capture.start(1);
  } catch (err) {
    if (err.name !== "NotAllowedError") addFeed("error", "No se pudo capturar", err.message);
    return;
  }
  if (session.reported || !session.startedAt) {
    // Partido nuevo (el anterior ya tiene reporte o es el primero).
    Object.assign(session, { notes: [], obs: [], log: [], moments: [], clips: 0, reported: false, startedAt: Date.now(), lastMomentAt: 0 });
    $("statClips").textContent = 0;
    $("keyCount").textContent = 0;
    $("feed").innerHTML = "";
    resetNotebook();
    resetScoreboard();
  }
  document.body.classList.add("is-live");
  $("previewEmpty").hidden = true;
  $("btnStart").hidden = true;
  $("btnStop").hidden = false;
  setRunningUI(true);
  if (brain.ready) {
    const p = plan();
    setAvatar("green", "Mirando el partido…");
    addFeed("green", "Coach iniciado", `Mira toda la cancha cada ${cfg.interval} s y te habla con su voz · Enfoque: ${FOCUS[p.focus].label} · Estilo: ${STYLES[p.style].label}.`);
    coachSay("Coach activo, a jugar.", { state: "green", force: true });
  } else {
    setAvatar("yellow", "Solo captura: el coach no tiene servidor");
    addFeed("yellow", "Modo solo captura", "El coach todavía no está conectado a su servidor. Ver README → Servidor del coach.");
  }
  startAnalysisLoop();
  statsTimer = setInterval(() => {
    const s = capture.stats;
    const ago = session.lastAnalysisAt ? Math.round((Date.now() - session.lastAnalysisAt) / 1000) : null;
    const res = s.height ? `${s.height}p · ` : "";
    $("statFps").textContent = `${s.fps.toFixed(1)} fps`;
    renderCountdown();
    $("clipInfo").textContent = ago == null
      ? `${res}Pantalla completa · 1 fotograma por segundo`
      : `${res}Último clip: hace ${ago} s · ${cfg.frames} fotogramas de los últimos ${cfg.interval} s`;
  }, 1000);
}

function stopCoach(reason) {
  stopAnalysisLoop();
  clearInterval(statsTimer);
  if (capture.active) capture.stop();
  voice.stop();
  document.body.classList.remove("is-live");
  $("previewEmpty").hidden = false;
  $("btnStart").hidden = false;
  $("btnStop").hidden = true;
  setRunningUI(false);
  $("statFps").textContent = "—";
  renderCountdown();
  setAvatar("idle", "Coach detenido");
  addFeed("idle", "Coach detenido", reason || `${session.notes.length} notas y ${session.moments.length} momentos guardados para el reporte.`);
}

// ---------- Estado visible de "coach corriendo" ----------
function setRunningUI(on) {
  $("statusBadge").textContent = on ? "@capturando" : "@detenido";
  $("statusBadge").classList.toggle("on", on);
  $("liveBadge").textContent = on ? "En vivo" : "Detenido";
  $("ctaLabel").textContent = on ? "Detener coach" : "Iniciar coach";
  $("ctaStart").classList.toggle("on", on);
  $("railStart").classList.toggle("on", on);
  $("railStart").title = on ? "Detener coach" : "Iniciar coach";
  $("railStart").querySelector("use").setAttribute("href", on ? "#i-stop" : "#i-play");
}

function renderCountdown() {
  const box = $("nextIn");
  let txt = "––";
  if (capture.active && analysisTimer) {
    const base = session.lastAnalysisAt || session.loopStartedAt;
    const left = Math.max(0, Math.ceil((base + cfg.interval * 1000 - Date.now()) / 1000));
    txt = String(Math.min(left, 99)).padStart(2, "0");
  }
  box.innerHTML = "";
  for (const ch of txt) box.append(el("b", ch));
}

const toggleCoach = () => (capture.active ? stopCoach() : startCoach());
$("btnStart").onclick = startCoach;
$("btnStop").onclick = () => stopCoach();
$("ctaStart").onclick = toggleCoach;
$("railStart").onclick = toggleCoach;
$("btnAnalyzeNow").onclick = () => { if (capture.active) analyzeLive(); else addFeed("yellow", "Primero iniciá el coach"); };
$("btnMark").onclick = () => {
  if (!capture.active) return addFeed("yellow", "Primero iniciá el coach");
  storeMoment(capture.snapshot(1280, 0.8), true);
  addFeed("yellow", "★ Momento marcado", "Se va a revisar en el reporte post-partido.");
};
$("chkAuto").onchange = () => { if (capture.active) startAnalysisLoop(); };

// ---------- Plan del coach ----------
function renderChips(containerId, options, key) {
  const box = $(containerId);
  box.innerHTML = "";
  for (const [value, opt] of Object.entries(options)) {
    const b = el("button", opt.label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(cfg[key] === value));
    b.onclick = () => {
      cfg[key] = value; save();
      renderAllChips();
      renderBadges();
      voice.reset(); // la voz arranca una sesión nueva con el plan actualizado
      if (capture.active) addFeed("idle", "Plan actualizado", `Enfoque: ${FOCUS[cfg.focus].label} · Estilo: ${STYLES[cfg.style].label} · Habla: ${VERBOSITY[cfg.verbosity].label}`);
    };
    box.append(b);
  }
}
function renderBadges() {
  $("planBadge").textContent = `${FOCUS[cfg.focus].label} · ${STYLES[cfg.style].label}`;
  const m = brain.getLiveModel();
  $("modelBadge").textContent = `${/lite/i.test(m) ? "Flash-Lite" : m.replace(/^gemini-/, "")} + Live`;
}
function renderAllChips() {
  renderChips("planFocus", FOCUS, "focus");
  renderChips("planFocusMobile", FOCUS, "focus");
  renderChips("planStyle", STYLES, "style");
  renderChips("planVerbosity", VERBOSITY, "verbosity");
}
renderAllChips();
$("planTeam").value = cfg.team;
$("planTeam").onchange = () => { cfg.team = $("planTeam").value; save(); voice.reset(); };

// ---------- Pestañas ----------
document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === t.dataset.tab));
  document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = p.dataset.panel !== t.dataset.tab));
}));

// ---------- Reportes ----------
function list(items) { const ul = el("ul"); (items || []).forEach((i) => ul.append(el("li", i))); return ul; }
function section(box, title, content) { box.append(el("h3", title)); box.append(typeof content === "string" ? el("p", content) : content); }
const fallbackNote = (model) => addFeed("yellow", "Modelo saturado", `${model} no respondió; reintentando con ${DEFAULT_LIVE_MODEL}.`);

async function withBusy(btn, fn, busyLabel = "Analizando…") {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = busyLabel;
  try { await fn(); } catch (err) { addFeed("error", "Error del coach", err.message); throw err; }
  finally { btn.disabled = false; btn.textContent = label; }
}

$("btnPre").onclick = () => withBusy($("btnPre"), async () => {
  if (!capture.active) throw new Error("Iniciá el coach y mostrá la plantilla rival en pantalla.");
  const r = await brain.pre({ image: capture.snapshot(1280, 0.85), ...plan(), onFallback: fallbackNote });
  const box = $("preReport"); box.innerHTML = "";
  section(box, "Rival", r.rival);
  if (r.amenazas?.length) section(box, "Amenazas", list(r.amenazas));
  if (r.debilidades?.length) section(box, "Debilidades", list(r.debilidades));
  section(box, "Formación sugerida", r.formacion_sugerida);
  section(box, "Plan de juego", r.plan_de_juego);
  if (r.ajustes_cruceta?.length) section(box, "Ajustes de cruceta", list(r.ajustes_cruceta));
  setAvatar("yellow", "Plan listo. Revisalo antes de arrancar.");
}).catch(() => {});

$("btnPost").onclick = () => withBusy($("btnPost"), async () => {
  if (!session.moments.length && !session.notes.length) throw new Error("No hay notas ni momentos guardados todavía.");
  // Hasta 12 imágenes: todas las marcadas + muestras parejas del resto.
  const marked = session.moments.filter((m) => m.marked).slice(-8);
  const rest = session.moments.filter((m) => !m.marked);
  const n = Math.max(0, 12 - marked.length);
  const step = rest.length / Math.max(1, n);
  const sampled = Array.from({ length: Math.min(n, rest.length) }, (_, i) => rest[Math.floor(i * step)]);
  const moments = [...sampled, ...marked].sort((a, b) => a.time.localeCompare(b.time));
  const notebook = session.notes.map((x) => `[${x.time}] (${CAT_LABEL[x.cat] || x.cat}) ${x.text}`).join("\n");
  const log = session.log.map((l) => `[${l.time}] ${l.estado}: ${l.frase}`).join("\n");
  const r = await brain.post({ moments, notebook, log, ...plan(), onFallback: fallbackNote });
  const box = $("postReport"); box.innerHTML = "";
  const goal = el("div", null, "goal");
  goal.append(el("b", "Objetivo para el próximo partido"), document.createTextNode(r.objetivo_proximo_partido || "—"));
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
    focus: cfg.focus,
    style: cfg.style,
    notes: session.notes.length,
    alerts: session.log.filter((l) => l.estado === "rojo").length,
    tips: session.log.length,
  });
  session.reported = true;
  renderHistory();
  setAvatar("green", "Reporte listo. Guardado en el historial.");
}).catch(() => {});

// ---------- Historial ----------
async function renderHistory() {
  const items = await historyRepo.list();
  const ul = $("history"); ul.innerHTML = "";
  if (!items.length) { ul.append(el("li", "Todavía no hay partidos. Generá un reporte post-partido para guardar el primero.", "muted")); return; }
  for (const m of items) {
    const li = el("li");
    const date = new Date(m.date).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
    const planTxt = m.focus ? ` · ${FOCUS[m.focus]?.label || m.focus} / ${STYLES[m.style]?.label || m.style}` : "";
    li.append(el("span", `${date}${m.result ? " · " + m.result : ""}${planTxt} · ${m.tips} indicaciones · ${m.alerts} alertas`, "h-date"));
    li.append(el("span", `Objetivo: ${m.goal || "—"}`, "h-goal"));
    li.append(el("span", m.summary || ""));
    ul.append(li);
  }
}
$("btnClearHistory").onclick = async () => {
  if (!confirm("¿Borrar todo el historial de partidos?")) return;
  await historyRepo.clear();
  renderHistory();
};

// ---------- Entrenamiento: estudiar videos ----------
const YT = /^(https?:\/\/)?(www\.|m\.)?(youtube\.com\/(watch\?v=|shorts\/|live\/)|youtu\.be\/)[\w-]{6,}/i;
let pendingLessons = [];

function lessonItem(l, { checkbox = false, onDelete } = {}) {
  const li = el("li", null, "lesson");
  if (checkbox) {
    const cb = el("input"); cb.type = "checkbox"; cb.checked = true; li.append(cb);
  } else {
    const c = el("span", CAT_LABEL[l.categoria] || "General", "cat"); c.dataset.c = l.categoria; li.append(c);
  }
  const body = el("div", null, "body");
  body.append(el("span", l.regla, "rule"), el("span", `Señal: ${l.senal_visual}`, "sub"), el("span", `Un pro: ${l.como_lo_hace_un_pro}`, "sub"));
  li.append(body);
  if (onDelete) {
    const del = el("button", "✕", "del"); del.title = "Borrar de la memoria"; del.onclick = onDelete; li.append(del);
  } else {
    li.append(el("span"));
  }
  return li;
}

async function renderLessons() {
  lessonsCache = await lessonsRepo.list();
  $("lessonCount").textContent = lessonsCache.length;
  const ul = $("lessonList"); ul.innerHTML = "";
  if (!lessonsCache.length) {
    ul.append(el("li", "Todavía no hay lecciones. Estudiá un video para empezar a entrenar al coach.", "empty"));
    return;
  }
  for (const l of lessonsCache) ul.append(lessonItem(l, { onDelete: async () => { await lessonsRepo.remove(l.id); renderLessons(); } }));
}

$("btnTrain").onclick = () => withBusy($("btnTrain"), async () => {
  const url = $("trainUrl").value.trim();
  if (!YT.test(url)) throw new Error("Pegá un link de YouTube válido (youtube.com/watch?v=... o youtu.be/...).");
  const from = $("trainFrom").value === "" ? null : +$("trainFrom").value;
  const to = $("trainTo").value === "" ? null : +$("trainTo").value;
  if (from != null && to != null && to <= from) throw new Error("El 'hasta' tiene que ser mayor que el 'desde'.");
  const r = await brain.learnFromVideo({ url, startMin: from, endMin: to, focus: cfg.focus, onFallback: fallbackNote });
  pendingLessons = r.lecciones || [];
  const box = $("trainResult"); box.innerHTML = "";
  section(box, "Qué vio el coach", r.resumen || "—");
  if (!pendingLessons.length) { box.append(el("p", "No encontró lecciones nuevas en este video.", "muted")); return; }
  const ul = el("ul", null, "lessons");
  pendingLessons.forEach((l) => ul.append(lessonItem(l, { checkbox: true })));
  box.append(el("h3", `Lecciones encontradas (${pendingLessons.length})`), ul);
  const add = el("button", "Guardar seleccionadas en la memoria", "btn btn-primary btn-sm");
  add.onclick = async () => {
    const chosen = pendingLessons.filter((_, i) => ul.children[i].querySelector("input").checked);
    await lessonsRepo.addMany(chosen.map((l) => ({ ...l, source: url })));
    box.innerHTML = "";
    box.append(el("p", `Listo: ${chosen.length} lecciones guardadas. El coach las va a usar en vivo, en el pre y en el post-partido.`, "muted"));
    renderLessons();
  };
  box.append(add);
}, "Estudiando video…").catch(() => {});

// ---------- Avatar flotante (Document Picture-in-Picture) ----------
$("btnPip").onclick = async () => {
  if (!("documentPictureInPicture" in window)) {
    addFeed("yellow", "Avatar flotante no disponible", "Necesita Chrome o Edge actualizado en la PC.");
    return;
  }
  if (documentPictureInPicture.window) { documentPictureInPicture.window.close(); return; }
  const pip = await documentPictureInPicture.requestWindow({ width: 300, height: 260 });
  for (const href of [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.href)) {
    const link = pip.document.createElement("link");
    link.rel = "stylesheet"; link.href = href;
    pip.document.head.append(link);
  }
  pip.document.body.className = "pip";
  pip.document.body.append(avatar);
  pip.addEventListener("pagehide", () => $("avatarSlot").append(avatar));
};

// ---------- Configuración ----------
const dlg = $("settings");
const DEV = /(^|[?&#])dev\b/.test(location.search + location.hash); // modo desarrollador: web abierta con #dev
function fillOptions(id, options, value) {
  const sel = $(id); sel.innerHTML = "";
  for (const [v, label] of Object.entries(options)) {
    const o = el("option", label); o.value = v; o.selected = v === value; sel.append(o);
  }
}
const CONNECTION_LABEL = {
  server: "Conectado al servidor del coach. No hace falta ninguna key.",
  dev: "Modo desarrollador: usa la key guardada en este navegador.",
  none: "El coach todavía no tiene servidor (ver README → Servidor del coach).",
};
function fillSettings() {
  fillOptions("cfgVoiceName", VOICES, cfg.voiceName);
  fillOptions("cfgVoiceModel", VOICE_MODELS, cfg.voiceModel);
  $("cfgLiveModel").value = brain.getLiveModel();
  $("cfgReportModel").value = brain.getReportModel();
  $("cfgInterval").value = cfg.interval;
  $("cfgFrames").value = cfg.frames;
  $("cfgVoice").checked = cfg.voice;
  $("cfgMeta").value = cfg.meta || defaultMeta;
  $("metaError").textContent = "";
  $("connStatus").textContent = CONNECTION_LABEL[connectionMode()];
  $("connStatus").dataset.mode = connectionMode();
  $("devBox").hidden = !(DEV || connectionMode() === "dev");
  $("cfgDevKey").value = devKey.get();
}
$("btnSettings").onclick = () => { fillSettings(); dlg.showModal(); };
$("railSettings").onclick = () => $("btnSettings").click();
$("railPip").onclick = () => $("btnPip").click();
$("btnMetaReset").onclick = () => { $("cfgMeta").value = defaultMeta; };
$("btnTestVoice").onclick = () => {
  voice.unlock();
  const before = [cfg.voiceName, cfg.voiceModel];
  cfg.voiceName = $("cfgVoiceName").value;
  cfg.voiceModel = $("cfgVoiceModel").value;
  if (before[0] !== cfg.voiceName || before[1] !== cfg.voiceModel) voice.reset();
  if (connectionMode() === "none") return browserSpeak("Cuidado con sacar a los centrales");
  coachSay("Cuidado con sacar a los centrales.", { state: "yellow", force: true });
};
$("btnSave").onclick = (e) => {
  try { JSON.parse($("cfgMeta").value); } catch { e.preventDefault(); $("metaError").textContent = "El JSON de la base de conocimiento no es válido."; return; }
  if (!$("devBox").hidden) devKey.set($("cfgDevKey").value.trim());
  const voiceChanged = cfg.voiceName !== $("cfgVoiceName").value || cfg.voiceModel !== $("cfgVoiceModel").value;
  cfg.voiceName = $("cfgVoiceName").value;
  cfg.voiceModel = $("cfgVoiceModel").value;
  cfg.liveModel = $("cfgLiveModel").value.trim() || DEFAULT_LIVE_MODEL;
  cfg.reportModel = $("cfgReportModel").value.trim() || DEFAULT_REPORT_MODEL;
  cfg.interval = Math.min(60, Math.max(4, +$("cfgInterval").value || 6));
  cfg.frames = Math.min(6, Math.max(2, +$("cfgFrames").value || 4));
  cfg.voice = $("cfgVoice").checked;
  cfg.meta = $("cfgMeta").value.trim() === defaultMeta.trim() ? "" : $("cfgMeta").value;
  save();
  if (voiceChanged) voice.reset();
  renderBadges();
  if (capture.active) startAnalysisLoop();
  addFeed("green", "Configuración guardada", CONNECTION_LABEL[connectionMode()]);
};

// Subtítulos: por defecto el coach solo habla; con esto se ve también el texto.
function applyCaptions() {
  document.body.classList.toggle("captions", cfg.captions);
  $("chkCaptions").checked = cfg.captions;
}
$("chkCaptions").onchange = () => { cfg.captions = $("chkCaptions").checked; save(); applyCaptions(); };
applyCaptions();

// ---------- Inicio ----------
(async () => {
  try { defaultMeta = JSON.stringify(await (await fetch("meta_actual.json", { cache: "no-cache" })).json(), null, 2); } catch {}
  renderHistory();
  renderLessons();
  renderBadges();
  renderCountdown();
  if (!brain.ready) addFeed("yellow", "Coach sin servidor", "Todavía no está conectado a su servidor de IA (ver README → Servidor del coach). Igual podés probar la captura.");
})();
