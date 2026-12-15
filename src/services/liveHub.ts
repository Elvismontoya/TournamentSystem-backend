// Who is watching each scoreboard live (overlays and public pages, by its public code), told
// when it changes. In memory: the server runs as one process (Render); with several, this would
// have to go through the database (LISTEN/NOTIFY) instead.

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

/** Calls `listener` whenever the scoreboard with that code changes. Returns how to stop. */
export function watchBoard(code: string, listener: Listener): () => void {
  const set = listeners.get(code) ?? new Set();
  set.add(listener);
  listeners.set(code, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(code);
  };
}

/** The scoreboard changed (called once its change is committed). */
export function boardChanged(code: string): void {
  for (const listener of listeners.get(code) ?? []) listener();
}
