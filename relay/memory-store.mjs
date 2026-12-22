import { PACKETS_PER_SECOND } from './core.mjs';

const endpoint = () => ({ id: null, at: 0, tokens: PACKETS_PER_SECOND });

export function openMemoryRelayStore({ now = Date.now } = {}) {
  const routes = new Map();
  const idle = new Map();
  const sweep = setInterval(() => {
    const time = now();
    for (const [pair, expires] of idle) {
      if (expires > time) continue;
      idle.delete(pair);
      routes.delete(pair);
    }
  }, 1_000).unref();

  return {
    update(pair, mutate) {
      const time = now();
      const expires = idle.get(pair);
      const current = expires === undefined || expires > time ? routes.get(pair) : undefined;
      const state = current
        ? { desktop: { ...current.desktop }, mobile: { ...current.mobile } }
        : { desktop: endpoint(), mobile: endpoint() };
      const result = mutate(state);
      routes.set(pair, state);
      if (state.desktop.id === null && state.mobile.id === null) {
        idle.set(pair, Math.max(time, state.desktop.at, state.mobile.at) + 1_000);
      } else {
        idle.delete(pair);
      }
      return result;
    },
    close() {
      clearInterval(sweep);
      idle.clear();
      routes.clear();
    },
  };
}
