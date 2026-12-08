// Opponent engines. Each one, once loaded, has bestMove(fen, settings) -> { bestmove, score? | winChance? },
// both from the side to move's point of view.
// The coach always uses the fast Stockfish lite engine; these only choose the moves you play against.
import { createEngine } from './engine.js';

const BASE = import.meta.env.BASE_URL;
export const BRIDGE = 'http://127.0.0.1:8765';

export const ENGINES = {
  'sf-lite': { label: 'Stockfish 19 lite', settings: 'skill' },
  'sf-full': { label: 'Stockfish 19 full (95 MB download)', settings: 'skill' },
  lozza: { label: 'Lozza', settings: 'time' },
  maia: { label: 'Maia 3 — plays like a human', settings: 'elo' },
  desktop: { label: 'Desktop engine (Lc0…, needs helper)', settings: 'time' },
};

function uciWorker(file) {
  const w = new Worker(BASE + file);
  const failed = new Promise((_, fail) => (w.onerror = () => fail(new Error(`${file} failed to load`))));
  const uci = createEngine((c) => w.postMessage(c), (fn) => (w.onmessage = (e) => fn(e.data)));
  return { uci, failed };
}

/** Wrap a UCI engine; `ready` rejects if the engine can't start. */
export function fromUci(uci, failed = new Promise(() => {})) {
  return {
    ready: Promise.race([uci.ready, failed]),
    async bestMove(fen, { movetime, skill }) {
      const r = await uci.analyse(fen, { movetime, skill });
      const line = r.lines.find((l) => l.pv[0] === r.bestmove);
      return { bestmove: r.bestmove, score: line ?? null };
    },
  };
}

async function maia() {
  const { Maia3 } = await import('maia3-js/web');
  // The ONNX runtime's .wasm is bundled by Vite; only the model is served from engines/.
  const m = new Maia3({ variant: '5m', url: BASE + 'engines/maia3_5m.onnx' });
  await m.load();
  return {
    ready: Promise.resolve(),
    async bestMove(fen, { elo, priorFens }) {
      const r = await m.predict({ fen, selfElo: elo, oppoElo: elo, priorFens });
      return { bestmove: r.bestMove, winChance: r.winProbability };
    },
  };
}

/** Engines the desktop helper offers, or null if it isn't running. */
export async function desktopEngines() {
  try {
    return await (await fetch(`${BRIDGE}/engines`)).json();
  } catch {
    return null;
  }
}

function desktop(name) {
  const es = new EventSource(`${BRIDGE}/out?engine=${encodeURIComponent(name)}`);
  const failed = new Promise((_, fail) => (es.onerror = () => fail(new Error('The desktop engine helper is not reachable'))));
  // Send nothing until the output stream is open, or the first replies would be lost.
  let chain = new Promise((ok) => (es.onopen = ok));
  const send = (c) =>
    (chain = chain.then(() => fetch(`${BRIDGE}/cmd?engine=${encodeURIComponent(name)}`, { method: 'POST', body: c })));
  const uci = createEngine(send, (fn) => (es.onmessage = (e) => fn(e.data)));
  return fromUci(uci, failed);
}

const loaded = new Map();

/** Load (once) and return the opponent engine `id`; `coachEngine` is reused for Stockfish lite. */
export async function opponent(id, { coachEngine, desktopName }) {
  const key = id === 'desktop' ? `desktop:${desktopName}` : id;
  if (!loaded.has(key)) {
    const make = {
      'sf-lite': () => fromUci(coachEngine),
      'sf-full': () => {
        const { uci, failed } = uciWorker('stockfish-19-single.js');
        return fromUci(uci, failed);
      },
      lozza: () => {
        const { uci, failed } = uciWorker('engines/lozza.js');
        return fromUci(uci, failed);
      },
      maia,
      desktop: () => desktop(desktopName),
    }[id];
    const p = Promise.resolve(make()).then(async (e) => (await e.ready, e));
    loaded.set(key, p);
    p.catch(() => loaded.delete(key)); // let the user retry after a failure
  }
  return loaded.get(key);
}
