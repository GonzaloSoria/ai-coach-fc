// Persistencia del historial de partidos.
// Hoy usa localStorage. La interfaz es async para poder cambiarla por Supabase
// (u otra base) más adelante sin tocar el resto de la app.

const KEY = "aicoachfc.history.v1";
const MAX = 100;

const localStorageRepo = {
  async list() {
    try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; }
  },
  async add(match) {
    const items = await this.list();
    items.unshift({ id: crypto.randomUUID(), ...match });
    localStorage.setItem(KEY, JSON.stringify(items.slice(0, MAX)));
  },
  async clear() {
    localStorage.removeItem(KEY);
  },
};

export const historyRepo = localStorageRepo;
