// Persistencia local (localStorage).
// Las interfaces son async para poder cambiarlas por Supabase (u otra base)
// más adelante sin tocar el resto de la app.

function readJSON(key) {
  try { return JSON.parse(localStorage.getItem(key) || "[]"); } catch { return []; }
}

// Historial de partidos analizados.
const HISTORY_KEY = "aicoachfc.history.v1";
export const historyRepo = {
  async list() { return readJSON(HISTORY_KEY); },
  async add(match) {
    const items = await this.list();
    items.unshift({ id: crypto.randomUUID(), ...match });
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 100)));
  },
  async clear() { localStorage.removeItem(HISTORY_KEY); },
};

// Memoria del coach: lecciones aprendidas estudiando videos.
const LESSONS_KEY = "aicoachfc.lessons.v1";
export const lessonsRepo = {
  async list() { return readJSON(LESSONS_KEY); },
  async addMany(lessons) {
    const items = await this.list();
    const now = new Date().toISOString();
    const fresh = lessons.map((l) => ({ id: crypto.randomUUID(), date: now, ...l }));
    localStorage.setItem(LESSONS_KEY, JSON.stringify([...fresh, ...items].slice(0, 200)));
  },
  async remove(id) {
    const items = (await this.list()).filter((l) => l.id !== id);
    localStorage.setItem(LESSONS_KEY, JSON.stringify(items));
  },
};
