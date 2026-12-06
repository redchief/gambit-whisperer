// Thin UCI wrapper. `send` posts a command; `subscribe` registers the line handler.
// Works with a browser Worker or the Node `stockfish` package.
export function createEngine(send, subscribe) {
  let onLine = () => {};
  subscribe((line) => onLine(String(line)));

  let queue = Promise.resolve();
  // Commands run one at a time; each resolves when a line starting with `until` arrives.
  const run = (cmds, until) =>
    (queue = queue.then(
      () =>
        new Promise((resolve) => {
          const lines = [];
          onLine = (l) => {
            lines.push(l);
            if (l.startsWith(until)) resolve(lines);
          };
          cmds.forEach(send);
        })
    ));

  const ready = run(['uci', 'isready'], 'readyok');

  return {
    ready,
    /** Returns { bestmove, lines: [{ cp?, mate?, pv: [uci...] }] }, scores from side-to-move's view. */
    analyse(fen, { depth = 12, movetime, multipv = 1, skill = 20, searchmoves } = {}) {
      return run(
        [
          `setoption name MultiPV value ${multipv}`,
          `setoption name Skill Level value ${skill}`,
          `position fen ${fen}`,
          (movetime ? `go movetime ${movetime}` : `go depth ${depth}`) + (searchmoves ? ` searchmoves ${searchmoves.join(' ')}` : ''),
        ],
        'bestmove'
      ).then(parseInfo);
    },
  };
}

export function parseInfo(lines) {
  const byPv = [];
  let bestmove = null;
  for (const l of lines) {
    if (l.startsWith('bestmove')) bestmove = l.split(' ')[1];
    if (!l.startsWith('info') || !l.includes(' pv ')) continue;
    const k = Number(l.match(/ multipv (\d+)/)?.[1] ?? 1);
    const s = l.match(/ score (cp|mate) (-?\d+)/);
    if (!s) continue;
    byPv[k - 1] = { [s[1]]: Number(s[2]), pv: l.split(' pv ')[1].trim().split(' ') };
  }
  return { bestmove, lines: byPv.filter(Boolean) };
}
