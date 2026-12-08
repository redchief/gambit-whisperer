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

  // 3. Your best options, and where each branch leads.
  const turn = fen.split(' ')[1];
  report.options = now.lines.map((l) => ({
    uci: l.pv[0],
    eval: fmt(l),
    line: pvToSan(fen, l.pv),
    leadsTo: verdict(l, turn),
    score: l,
    ...describe(fen, l.pv[0]),
  }));
  report.heading = { line: pvToSan(fen, now.lines[0].pv, 12), verdict: verdict(now.lines[0], turn) };
  report.arrows.push({ uci: now.lines[0].pv[0], kind: 'best' });

  // 4. Tempting moves that fail, and how.
  for (const u of temptingMoves(fen, now.lines.map((l) => l.pv[0]))) {
    const r = await engine.analyse(fen, { depth: Math.max(8, depth - 2), searchmoves: [u] });
    const l = r.lines[0];
    if (!l || bestCp - cpOf(l) < 100) continue;
    const san = pvToSan(fen, l.pv);
    report.fails.push({ san: san[0], refutation: san.slice(1), eval: fmt(l), score: l, loss: bestCp - cpOf(l) });
  }
  return report;
}

// ---------- game story: where the game came from ----------

const SIDE = { w: 'White', b: 'Black' };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const STANDARD = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Plain-English verdict for an engine line (scores from `turn`'s view) or a White-view centipawn number. */
export function verdict(lineOrCp, turn = 'w') {
  if (typeof lineOrCp === 'object' && lineOrCp.mate != null) {
    const winner = (lineOrCp.mate > 0) === (turn === 'w') ? 'White' : 'Black';
    return `${winner} has a forced mate`;
  }
  const raw = typeof lineOrCp === 'object' ? cpOf(lineOrCp) : lineOrCp;
  const cp = typeof lineOrCp === 'object' && turn === 'b' ? -raw : raw;
  const side = cp > 0 ? 'White' : 'Black';
  const a = Math.abs(cp);
  if (a <= 30) return 'roughly equal';
  if (a <= 100) return `${side} is slightly better`;
  if (a <= 300) return `${side} is clearly better`;
  if (a < 9000) return `${side} is winning`;
  return `${side} is delivering mate`;
}

export function material(fen) {
  const m = { w: 0, b: 0 };
  for (const ch of fen.split(' ')[0]) if (/[a-z]/i.test(ch)) m[ch === ch.toUpperCase() ? 'w' : 'b'] += VALUE[ch.toLowerCase()];
  return m;
}

export function phase(fen, plies) {
  const pieces = (fen.split(' ')[0].match(/[nbrqNBRQ]/g) || []).length;
  if (pieces <= 6) return 'endgame';
  return plies < 20 && pieces >= 12 ? 'opening' : 'middlegame';
}

/** "12. Nxe5" / "12... Nxe5" from a chess.js verbose move. */
export const moveLabel = (m) => `${m.before.split(' ')[5]}${m.color === 'w' ? '.' : '...'} ${m.san}`;

/**
 * The biggest swings: moves that lost >= 1 pawn for the side that played them.
 * `evals[i]` is White's eval before move i; `evals[moves.length]` is the current eval.
 */
export function turningPoints(moves, evals, max = 3) {
  return moves
    .map((m, i) => {
      const loss = m.color === 'w' ? evals[i] - evals[i + 1] : evals[i + 1] - evals[i];
      return { ply: i, label: moveLabel(m), side: SIDE[m.color], loss, grade: classify(loss), before: evals[i], after: evals[i + 1] };
    })
    .filter((t) => t.loss >= 100)
    .sort((a, b) => b.loss - a.loss)
    .slice(0, max)
    .sort((a, b) => a.ply - b.ply);
}

/** Evaluate every position of the game (cached by FEN) and summarise how it got here. */
export async function story(engine, moves, fen, cache = new Map(), depth = 8) {
  const positions = moves.map((m) => m.before).concat(fen);
  const evals = [];
  for (const p of positions) {
    if (!cache.has(p)) {
      const r = await engine.analyse(p, { depth });
      const c = new Chess(p);
      // No lines = game over: mated side to move loses, stalemate is 0.
      const cp = r.lines[0] ? cpOf(r.lines[0]) : c.isCheckmate() ? -10000 : 0;
      cache.set(p, Math.max(-1500, Math.min(1500, p.split(' ')[1] === 'w' ? cp : -cp))); // White's view, mates clamped
    }
    evals.push(cache.get(p));
  }
  return {
    evals,
    standardStart: positions[0] === STANDARD,
    plies: moves.length,
    phase: phase(fen, moves.length),
    material: material(fen),
    turning: turningPoints(moves, evals),
    tally: tally(moves, evals),
    now: verdict(evals.at(-1)),
  };
}

/** Per side: how many inaccuracies, mistakes and blunders (moves that lost more than 0.6 pawns). */
export function tally(moves, evals) {
  const t = { w: { inaccuracy: 0, mistake: 0, blunder: 0 }, b: { inaccuracy: 0, mistake: 0, blunder: 0 } };
  moves.forEach((m, i) => {
    const loss = m.color === 'w' ? evals[i] - evals[i + 1] : evals[i + 1] - evals[i];
    const g = classify(loss);
    if (g in t[m.color]) t[m.color][g]++;
  });
  return t;
}

/**
 * "Affordable move": when the side to move is comfortably winning, find a move that gives up
 * some advantage but still leaves them winning (at least `keep` centipawns). Prefers trades,
 * which make a won game simpler to play, then the cheapest concession.
 */
export async function affordable(engine, fen, { keep = 150, minCost = 40, depth = 10 } = {}) {
  const r = await engine.analyse(fen, { depth, multipv: 6 });
  const top = r.lines[0];
  if (!top || (top.mate != null && top.mate <= 3)) return null; // a short mate: just play it (or you're the one being mated)
  const clamp = (l) => Math.min(1500, cpOf(l)); // a long forced mate counts as +15 so costs stay meaningful
  const best = clamp(top);
  if (best < keep + minCost) return null; // not winning by enough to give anything away
  const c = new Chess(fen);
  const picks = r.lines
    .slice(1)
    .map((l) => ({ l, cost: best - clamp(l), move: c.moves({ verbose: true }).find((m) => m.lan === l.pv[0]) }))
    .filter((x) => x.move && x.cost >= minCost && cpOf(x.l) >= keep)
    .sort((a, b) => !!b.move.captured - !!a.move.captured || a.cost - b.cost);
  if (!picks.length) return null;
  const { l, cost, move } = picks[0];
  return { uci: l.pv[0], san: move.san, cost, score: l, best: top, givesUpMate: top.mate != null, simplifies: !!move.captured, line: pvToSan(fen, l.pv) };
}
