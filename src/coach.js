import { Chess } from 'chess.js';

const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** Engine line → centipawns from side-to-move's view (mate mapped to ±10000). */
export const cpOf = (l) => (l.mate != null ? Math.sign(l.mate || -1) * (10000 - Math.abs(l.mate)) : l.cp);

export const fmt = (l) =>
  l.mate != null ? (l.mate > 0 ? `mate in ${l.mate}` : `mated in ${-l.mate}`) : `${l.cp >= 0 ? '+' : ''}${(l.cp / 100).toFixed(1)}`;

export const uciMove = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });

/** Play UCI moves from fen, return SAN strings (stops at the first illegal one). */
export function pvToSan(fen, pv, n = 6) {
  const c = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, n)) {
    try {
      out.push(c.move(uciMove(u)).san);
    } catch {
      break;
    }
  }
  return out;
}

/** Same position with the other side to move: "what would they do if it were their turn?" */
export function nullMoveFen(fen) {
  const f = fen.split(' ');
  f[1] = f[1] === 'w' ? 'b' : 'w';
  f[3] = '-';
  return f.join(' ');
}

export function classify(loss) {
  if (loss <= 20) return 'best';
  if (loss <= 60) return 'good';
  if (loss <= 120) return 'inaccuracy';
  if (loss <= 300) return 'mistake';
  return 'blunder';
}

/** Plain-English intent of a single move. */
export function describe(fen, uci) {
  const c = new Chess(fen);
  const m = c.move(uciMove(uci));
  const bits = [];
  if (m.captured) bits.push(`takes the ${NAMES[m.captured]} on ${m.to}`);
  if (m.promotion) bits.push(`promotes to a ${NAMES[m.promotion]}`);
  if (m.san.includes('#')) bits.push('delivers checkmate');
  else if (m.san.includes('+')) bits.push('gives check');
  if (!m.san.includes('+')) {
    // Which non-pawn pieces the moved piece now attacks: flip the turn so moves() lists them.
    const peek = new Chess(nullMoveFen(c.fen()));
    const targets = peek.moves({ square: m.to, verbose: true }).filter((x) => x.captured && x.captured !== 'p');
    if (targets.length) bits.push(`eyes the ${targets.map((x) => `${NAMES[x.captured]} on ${x.to}`).join(' and ')}`);
  }
  return { san: m.san, piece: NAMES[m.piece], text: bits.join(', ') || `repositions the ${NAMES[m.piece]}` };
}

/** Captures and checks that look tempting but aren't among the engine's top choices. */
export function temptingMoves(fen, exclude, max = 3) {
  return new Chess(fen)
    .moves({ verbose: true })
    .filter((m) => (m.captured || m.san.includes('+')) && !exclude.includes(m.lan))
    .slice(0, max)
    .map((m) => m.lan);
}

/**
 * Grade `uci` played from `prevFen`. `afterCp` is the eval after the move from the
 * new side-to-move's view; pass it if known, otherwise it is computed.
 */
export async function grade(engine, prevFen, uci, afterCp, depth = 12) {
  const before = await engine.analyse(prevFen, { depth });
  if (afterCp == null) {
    const c = new Chess(prevFen);
    c.move(uciMove(uci));
    const after = await engine.analyse(c.fen(), { depth });
    // Game over (mate/stalemate) has no lines: mated = -10000 for the side to move, stalemate = 0.
    afterCp = after.lines[0] ? cpOf(after.lines[0]) : c.isCheckmate() ? -10000 : 0;
  }
  const loss = cpOf(before.lines[0]) + afterCp; // best available minus what was got
  return {
    ...describe(prevFen, uci),
    grade: classify(loss),
    better: loss > 60 ? pvToSan(prevFen, before.lines[0].pv, 1)[0] : null,
  };
}

/**
 * Full coaching report for the side to move in `fen`.
 * `lastMove` (uci) and `prevFen` describe the opponent's move that led here, if any.
 */
export async function coach(engine, fen, { prevFen, lastMove, depth = 12 } = {}) {
  const now = await engine.analyse(fen, { depth, multipv: 3 });
  const report = { options: [], threat: null, fails: [], lastMove: null, arrows: [] };
  if (!now.lines.length) return report; // game over
  const bestCp = cpOf(now.lines[0]);

  // 1. Grade the opponent's last move.
  if (prevFen && lastMove) report.lastMove = await grade(engine, prevFen, lastMove, bestCp, depth);

  // 2. Opponent's idea: if they could move again, what would they play?
  if (!new Chess(fen).inCheck()) {
    const nm = await engine.analyse(nullMoveFen(fen), { depth: Math.max(8, depth - 2) });
    const t = nm.lines[0];
    if (t) {
      const gain = cpOf(t) + bestCp; // how much better they'd be than the real eval
      const d = describe(nullMoveFen(fen), t.pv[0]);
      report.threat =
        gain > 80
          ? { serious: true, ...d, line: pvToSan(nullMoveFen(fen), t.pv), gain, uci: t.pv[0] }
          : { serious: false, ...d, line: pvToSan(nullMoveFen(fen), t.pv, 3), uci: t.pv[0] };
      if (gain > 80) report.arrows.push({ uci: t.pv[0], kind: 'threat' });
    }
  }

  // 3. Your best options.
  report.options = now.lines.map((l) => ({
    uci: l.pv[0],
    eval: fmt(l),
    line: pvToSan(fen, l.pv),
    ...describe(fen, l.pv[0]),
  }));
  report.arrows.push({ uci: now.lines[0].pv[0], kind: 'best' });

  // 4. Tempting moves that fail, and how.
  for (const u of temptingMoves(fen, now.lines.map((l) => l.pv[0]))) {
    const r = await engine.analyse(fen, { depth: Math.max(8, depth - 2), searchmoves: [u] });
    const l = r.lines[0];
    if (!l || bestCp - cpOf(l) < 100) continue;
    const san = pvToSan(fen, l.pv);
    report.fails.push({ san: san[0], refutation: san.slice(1), eval: fmt(l), loss: bestCp - cpOf(l) });
  }
  return report;
}
