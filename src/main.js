import { Chess, validateFen } from 'chess.js';
import { createEngine } from './engine.js';
import { coach, story, affordable, uciMove, nullMoveFen, pvToSan, fmt, moveLabel } from './coach.js';
import { ENGINES, opponent, desktopEngines } from './engines.js';

// The coach always runs on this engine; the opponent can be any engine from engines.js.
const worker = new Worker(import.meta.env.BASE_URL + 'stockfish-19-lite-single.js');
worker.onerror = () => ($('status').textContent = 'Stockfish stopped unexpectedly — reload the page.');
const engine = createEngine((c) => worker.postMessage(c), (fn) => (worker.onmessage = (e) => fn(e.data)));

const $ = (id) => document.getElementById(id);
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const NAME = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const SIDE = { w: 'White', b: 'Black' };
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const HOME = { K: ['e1', 'h1', 'w'], Q: ['e1', 'a1', 'w'], k: ['e8', 'h8', 'b'], q: ['e8', 'a8', 'b'] };

let game = new Chess();
let me = 'w'; // the side the coach speaks to
let orient = 'w';
let redo = []; // moves taken back with ◀, replayed with ▶
let selected = null; // square picked for click-to-move
let tool = null; // spare piece picked for click-to-place: { type, color } or 'x'
let report = null;
let tale = null; // game story: where the game came from
let offer = null; // affordable move for the mistake budget
const evalCache = new Map();
let thinking = false; // name of the engine choosing a move, or false
let suggestion = null; // last 'Calculate next move' result: { fen, uci, san, eval, by }
let explore = null; // { saved, savedRedo, branchPly, label, log } while trying moves in the sandbox
let explorations = []; // saved sandbox lines: { label, branchPly, game, text }

const status = (t) => ($('status').textContent = thinking ? `${thinking} is thinking…` : t);
const other = (c) => (c === 'w' ? 'b' : 'w');
const shortName = (id) => (id === 'desktop' && $('desktopSel').value) || ENGINES[id].label.split(/ [—(]/)[0];

// ---------- position state ----------

function useGame(c) {
  game = c;
  redo = [];
  if (!explore) explorations = []; // a new real game starts with no explored lines
  changed();
}

function setFen(fen) {
  const c = new Chess();
  c.load(fen, { skipValidation: true }); // half-built positions are allowed while editing
  useGame(c);
}

const castleOk = (c, flag) => {
  const [k, r, col] = HOME[flag];
  return c.get(k)?.type === 'k' && c.get(k).color === col && c.get(r)?.type === 'r' && c.get(r).color === col;
};

/** Apply a board edit; keeps side to move, drops castling rights the edit made impossible. */
function edit(mutate) {
  const c = new Chess();
  c.load(game.fen(), { skipValidation: true });
  mutate(c);
  const [board, turn, rights] = c.fen().split(' ');
  setFen(`${board} ${turn} ${[...rights].filter((f) => HOME[f] && castleOk(c, f)).join('') || '-'} - 0 1`);
}

function place(c, piece, sq) {
  if (piece.type === 'k') for (const s of c.findPiece(piece)) c.remove(s); // one king per side
  c.remove(sq);
  c.put(piece, sq);
}

function positionError() {
  const fen = game.fen();
  const v = validateFen(fen);
  if (!v.ok) return v.error.replace('Invalid FEN: ', 'Position not playable: ');
  const ranks = fen.split(' ')[0].split('/');
  if (/p/i.test(ranks[0] + ranks[7])) return 'Pawns cannot stand on the first or last rank.';
  // Stockfish refuses (and shuts down) beyond these limits.
  for (const [color, re, pawns] of [['w', /[A-Z]/g, /P/g], ['b', /[a-z]/g, /p/g]]) {
    if ((ranks.join('').match(re) || []).length > 16) return `${SIDE[color]} has more than 16 pieces.`;
    if ((ranks.join('').match(pawns) || []).length > 8) return `${SIDE[color]} has more than 8 pawns.`;
  }
  if (new Chess(nullMoveFen(fen)).inCheck()) return `${SIDE[other(game.turn())]} is in check, so it must be their move.`;
  return null;
}

function gameOverText() {
  if (game.isCheckmate()) return `Checkmate — ${SIDE[other(game.turn())]} wins.`;
  if (game.isStalemate()) return 'Stalemate — draw.';
  if (game.isDraw()) return 'Draw.';
  return null;
}

const turnText = () =>
  `${game.turn() === me ? 'Your move' : 'Their move'} (${SIDE[game.turn()]})${game.inCheck() ? ' — in check' : ''}.`;

function changed() {
  selected = null;
  render();
  refresh();
}

// ---------- explore (sandbox) ----------

function cloneGame(g) {
  const h = g.history({ verbose: true });
  const c = new Chess();
  c.load(h[0]?.before ?? g.fen(), { skipValidation: true });
  for (const m of h) c.move(uciMove(m.lan));
  return c;
}

/** Try things without touching the real game; `from` replays a saved exploration. */
function startExplore(from) {
  if (thinking) return;
  if (explore) endExplore(false);
  const h = game.history({ verbose: true });
  explore = from
    ? { saved: game, savedRedo: redo, branchPly: from.branchPly, label: from.label, log: [...from.log] }
    : { saved: game, savedRedo: redo, branchPly: h.length, label: h.length ? `after ${moveLabel(h.at(-1))}` : 'from the start', log: [] };
  if (from) explorations = explorations.filter((x) => x !== from); // re-saved, updated, on the way out
  game = cloneGame(from?.game ?? game);
  redo = [];
  changed();
}

/** Note a sandbox move or hand edit, so the saved line says exactly what was tried. */
const logExplore = (text) => explore?.log.push(text);

function endExplore(update = true) {
  // Anything tried counts, even moving a piece and back again (same position, longer log).
  if (explore.log.length)
    explorations.push({ label: explore.label, branchPly: explore.branchPly, game, log: explore.log, text: explore.log.join(' ') });
  game = explore.saved;
  redo = explore.savedRedo;
  explore = null;
  if (update) changed();
}

// ---------- coach & engine ----------

let coaching = false;
let dirty = false;

/** Re-coach the current position; edits made meanwhile trigger one more run, not a pile-up. */
async function refresh() {
  if (coaching) return void (dirty = true);
  coaching = true;
  do {
    dirty = false;
    report = tale = offer = null;
    renderCoach();
    const problem = positionError();
    if (problem) {
      status(problem);
      continue;
    }
    const fen = game.fen();
    const history = game.history({ verbose: true });
    const last = history.at(-1);
    status('Coach is reading the position…');
    const r = gameOverText() ? null : await coach(engine, fen, last ? { prevFen: last.before, lastMove: last.lan } : {});
    if (dirty) continue;
    report = r;
    renderCoach();
    render();
    status('Coach is reviewing the game so far…');
    const t = await story(engine, history, fen, evalCache);
    if (dirty) continue;
    tale = t;
    if (r && game.turn() === me && budgetLeft() > 0) {
      const o = await affordable(engine, fen);
      if (dirty) continue;
      offer = o;
    }
    status(gameOverText() ?? turnText());
  } while (dirty);
  coaching = false;
  renderCoach();
  render();
}

const budget = () => Number($('budget').value) || 0;
const budgetUsed = () => (tale ? Object.values(tale.tally[me]).reduce((a, b) => a + b, 0) : 0);
const budgetLeft = () => budget() - budgetUsed();

/** Ask the opponent engine for a move. Shows it under the button; `play` makes it on the board (auto-reply). */
async function calc(play = false) {
  if (thinking) return;
  const problem = positionError() ?? gameOverText();
  if (problem) return status(problem);
  const id = $('engineSel').value;
  thinking = shortName(id);
  suggestion = null;
  render();
  status();
  const fen = game.fen();
  let result;
  try {
    const opp = await opponent(id, { coachEngine: engine, desktopName: $('desktopSel').value });
    result = await opp.bestMove(fen, {
      movetime: Number($('movetime').value),
      skill: Number($('skill').value),
      elo: Number($('elo').value),
      priorFens: game.history({ verbose: true }).map((m) => m.before).slice(-8), // Maia uses recent positions
    });
  } catch (e) {
    thinking = false;
    render();
    return status(`${shortName(id)}: ${e.message}`);
  }
  thinking = false;
  const { bestmove } = result;
  if (game.fen() !== fen || !bestmove || bestmove === '(none)') {
    // Position changed meanwhile: drop the answer.
    if (!coaching) status(positionError() ?? gameOverText() ?? turnText());
    return render();
  }
  if (play) return makeMove(bestmove);
  // Shown from your side, like the coach.
  const mine = game.turn() === me;
  const ev = result.score
    ? fmt(mine ? result.score : neg(result.score))
    : result.winChance != null
      ? `${Math.round((mine ? result.winChance : 1 - result.winChance) * 100)}% for you`
      : null;
  suggestion = { fen, uci: bestmove, san: pvToSan(fen, [bestmove])[0], eval: ev, by: shortName(id) };
  status(turnText());
  render();
}

/** Play a move on the board, with sound. */
function makeMove(uci) {
  const m = game.move(uciMove(uci));
  logExplore(m.san);
  redo = [];
  sound(m.captured);
  changed();
}

const engineToMove = () => $('auto').checked && game.turn() !== me && !positionError() && !gameOverText();

function humanMove(uci) {
  const m = game.move(uciMove(uci));
  logExplore(m.san);
  sound(m.captured);
  redo = [];
  if (!engineToMove()) return changed();
  // Skip coaching the position the engine is about to move from; calc() re-coaches after its reply.
  selected = report = null;
  render();
  calc(true);
}

// ---------- sound ----------

let audio = null;

/** A short wooden "tock", synthesised so no audio files are needed; captures get a sharper double click. */
function sound(capture = false) {
  if (!$('sound').checked) return;
  audio ??= new AudioContext();
  for (const delay of capture ? [0, 0.06] : [0]) {
    const t = audio.currentTime + delay;
    const len = Math.floor(audio.sampleRate * 0.08);
    const buf = audio.createBuffer(1, len, audio.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 6;
    const src = audio.createBufferSource();
    src.buffer = buf;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = capture ? 1400 : 700;
    filter.Q.value = 2;
    const gain = audio.createGain();
    gain.gain.value = 1.6;
    src.connect(filter).connect(gain).connect(audio.destination);
    src.start(t);
  }
}

// ---------- board & input ----------

function render() {
  const board = $('board');
  board.innerHTML = '';
  board.classList.toggle('exploring', !!explore);
  const last = game.history({ verbose: true }).at(-1);
  const targets = selected ? game.moves({ square: selected, verbose: true }).map((m) => m.to) : [];
  const marks = {};
  // Green = good for you, red = danger for you, whoever is to move.
  const mine = game.turn() === me;
  if ($('reveal').checked && report)
    for (const a of report.arrows)
      marks[a.uci.slice(0, 2)] = marks[a.uci.slice(2, 4)] = mine ? a.kind : a.kind === 'best' ? 'threat' : 'best';
  if (suggestion?.fen !== game.fen()) suggestion = null;
  if (suggestion) marks[suggestion.uci.slice(0, 2)] = marks[suggestion.uci.slice(2, 4)] = 'calc';

  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++) {
      const sq = orient === 'w' ? 'abcdefgh'[f] + (8 - r) : 'abcdefgh'[7 - f] + (r + 1);
      const p = game.get(sq);
      const b = document.createElement('button');
      b.className = `sq ${(r + f) % 2 ? 'dark' : 'light'}`;
      b.dataset.sq = sq;
      if (f === 0) b.dataset.rank = sq[1];
      if (r === 7) b.dataset.file = sq[0];
      if (last && (sq === last.from || sq === last.to)) b.classList.add('last');
      if (sq === selected) b.classList.add('sel');
      if (targets.includes(sq)) b.classList.add('target');
      if (marks[sq]) b.classList.add('hint-' + marks[sq]);
      if (drag?.el && drag.from === sq) b.classList.add('dragging'); // piece is in your hand, not on the square
      if (p) {
        b.textContent = GLYPH[p.type];
        b.classList.add(p.color === 'w' ? 'white' : 'black');
        b.onpointerdown = (e) => startDrag(e, sq, p);
      }
      b.setAttribute('aria-label', `${sq}${p ? ` ${SIDE[p.color]} ${NAME[p.type]}` : ''}`);
      b.onclick = () => click(sq);
      board.append(b);
    }

  renderSpares($('sparesTop'), other(orient));
  renderSpares($('sparesBottom'), orient);

  document.querySelector(`input[name=turn][value=${game.turn()}]`).checked = true;
  const rights = game.fen().split(' ')[2];
  for (const box of $('castling').querySelectorAll('input')) {
    box.checked = rights.includes(box.value);
    box.disabled = !castleOk(game, box.value);
  }
  if (document.activeElement !== $('fen')) $('fen').value = game.fen();
  renderMoves();
  $('back').disabled = thinking || !game.history().length;
  $('fwd').disabled = thinking || !redo.length;
  $('calc').disabled = !!thinking;
  $('suggestion').hidden = !suggestion;
  if (suggestion) {
    $('suggestionText').innerHTML = `${esc(suggestion.by)} plays <b>${esc(suggestion.san)}</b>${suggestion.eval ? ` <span class="ev">${esc(suggestion.eval)}</span>` : ''}`;
    $('playIt').textContent = `Play ${suggestion.san}`;
  }
  $('explore').hidden = !!explore;
  $('exploreNote').hidden = !explore;
  $('explore').disabled = !!thinking;
}

function renderSpares(el, color) {
  el.innerHTML = '';
  for (const type of 'kqrbnp') {
    const piece = { type, color };
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = GLYPH[type];
    b.className = color === 'w' ? 'white' : 'black';
    b.setAttribute('aria-label', `Spare ${SIDE[color]} ${NAME[type]}`);
    b.setAttribute('aria-pressed', tool?.type === type && tool.color === color);
    b.onpointerdown = (e) => startDrag(e, null, piece);
    b.onclick = () => pickTool(tool?.type === type && tool.color === color ? null : piece);
    el.append(b);
  }
  if (color === orient) {
    el.insertAdjacentHTML('beforeend', `<button type="button" aria-label="Eraser" aria-pressed="${tool === 'x'}">✕</button>`);
    el.lastChild.onclick = () => pickTool(tool === 'x' ? null : 'x');
  }
}

function pickTool(t) {
  tool = t;
  selected = null;
  render();
  status(t ? 'Click squares to place (or erase). Click the same spare again, or press Esc, to stop.' : turnText());
}

function click(sq) {
  if (justDragged || thinking) return;
  if (tool) {
    if (tool !== 'x') sound(!!game.get(sq));
    logExplore(tool === 'x' ? `(removed ${sq})` : `(put ${tool.color === 'w' ? tool.type.toUpperCase() : tool.type} on ${sq})`);
    return edit((c) => (tool === 'x' ? c.remove(sq) : place(c, tool, sq)));
  }
  const p = game.get(sq);
  if (selected && selected !== sq) {
    const m = game.moves({ square: selected, verbose: true }).find((x) => x.to === sq);
    if (m) return humanMove(m.from + m.to + (m.promotion ? 'q' : ''));
  }
  selected = p && p.color === game.turn() && sq !== selected ? sq : null;
  render();
}

// Drag: a legal move is played; anything else edits the position. Off the board = remove.
let drag = null;
let justDragged = false;

function startDrag(e, from, piece) {
  if (thinking || e.button > 0) return;
  e.preventDefault();
  drag = { from, piece, x: e.clientX, y: e.clientY, el: null, size: getComputedStyle(document.querySelector('.sq')).fontSize };
}

window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.el) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.el = document.createElement('div');
    drag.el.className = `ghost ${drag.piece.color === 'w' ? 'white' : 'black'}`;
    drag.el.textContent = GLYPH[drag.piece.type];
    drag.el.style.fontSize = drag.size;
    document.body.append(drag.el);
    if (drag.from) document.querySelector(`#board [data-sq=${drag.from}]`).classList.add('dragging');
  }
  drag.el.style.left = `${e.clientX}px`;
  drag.el.style.top = `${e.clientY}px`;
});

window.addEventListener('pointerup', (e) => {
  const d = drag;
  drag = null;
  if (!d?.el) return; // plain click: the click handler deals with it
  d.el.remove();
  justDragged = true;
  setTimeout(() => (justDragged = false));
  const to = document.elementFromPoint(e.clientX, e.clientY)?.closest('#board [data-sq]')?.dataset.sq;
  if (d.from && d.from === to) return render(); // put back where it was
  if (d.from && to) {
    const m = game.moves({ square: d.from, verbose: true }).find((x) => x.to === to);
    // shortcut: always promotes to a queen; add a picker if underpromotion matters.
    if (m) return humanMove(m.from + m.to + (m.promotion ? 'q' : ''));
  }
  if (!d.from && !to) return; // spare dropped nowhere
  if (to) sound(!!game.get(to));
  const letter = d.piece.color === 'w' ? d.piece.type.toUpperCase() : d.piece.type;
  logExplore(d.from && to ? `(${letter} ${d.from}→${to})` : to ? `(put ${letter} on ${to})` : `(removed ${d.from})`);
  edit((c) => {
    if (d.from) c.remove(d.from);
    if (to) place(c, d.piece, to);
  });
});

window.addEventListener('pointercancel', () => {
  drag?.el?.remove();
  drag = null;
  render();
});

// ---------- coach panels ----------

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const neg = (l) => (l.mate != null ? { mate: -l.mate } : { cp: -l.cp });
const fmtW = (cp) => `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(1)}`;
const code = (line) => `<code>${esc(line.join(' '))}</code>`;
const gradeTag = (g) => `<span class="g ${g}">${g}</span>`;

function renderCoach() {
  $('coach').innerHTML = renderNext();
  $('overall').innerHTML = renderOverall();
}

/** Next-move advice, always spoken to you (the side chosen in "I play"). */
function renderNext() {
  const r = report;
  const mine = game.turn() === me;
  const ev = (l) => esc(fmt(mine ? l : neg(l))); // engine scores are for the side to move; show yours
  const out = [`<p class="who">You play <b>${SIDE[me]}</b>. Scores are from your side${explore ? ' · <b class="exploring-tag">exploring</b>' : ''}.</p>`];
  if (!r) {
    out.push(`<h2>${mine ? 'Your move' : 'Their move'}</h2><p class="who">${esc(positionError() ?? gameOverText() ?? 'Reading the position…')}</p>`);
    return out.join('');
  }
  if (mine) {
    out.push('<h2 class="panel">Your move</h2>');
    if (r.lastMove)
      out.push(`<h3>What they just did</h3><p><b>${esc(r.lastMove.san)}</b> ${esc(r.lastMove.text)} (${gradeTag(r.lastMove.grade)}${
        r.lastMove.better ? `; they should have played ${esc(r.lastMove.better)}` : ''}).</p>`);
    if (r.threat)
      out.push(r.threat.serious
        ? `<h3 class="danger">What they're plotting</h3><p>They threaten <b>${esc(r.threat.san)}</b>, which ${esc(r.threat.text)}. If you ignore it: ${code(r.threat.line)}. Your move must deal with this.</p>`
        : `<h3>What they're plotting</h3><p>No direct threat. Their most useful idea is <b>${esc(r.threat.san)}</b> (${esc(r.threat.text)}).</p>`);
    if (offer)
      out.push(`<div class="offer"><h3>Affordable move</h3><p>You're winning (${ev(offer.best)}). You can afford <b>${esc(offer.san)}</b>${
        offer.simplifies ? ', which trades pieces and makes the game simpler' : ''}: ${
        offer.givesUpMate ? 'it gives up the long forced mate' : `it costs about ${(offer.cost / 100).toFixed(1)} pawns`}, and you'd still be ${ev(offer.score)}.</p>
        <p class="who">Mistake budget: ${budgetUsed()} of ${budget()} used.</p></div>`);
    else if (budget()) out.push(`<p class="who">Mistake budget: ${budgetUsed()} of ${budget()} used${budgetLeft() > 0 ? ' — no affordable move here; play the best move.' : '.'}</p>`);
    out.push(`<h3>Your best moves</h3><ol>${r.options
      .map((o) => `<li><b>${esc(o.san)}</b> <span class="ev">${ev(o.score)}</span> — ${esc(o.text)}; leads to: ${esc(o.leadsTo)}.<br>${code(o.line)}</li>`)
      .join('')}</ol>`);
    if (r.fails.length)
      out.push(`<h3>Tempting, but fails</h3><ul>${r.fails
        .map((f) => `<li><b>${esc(f.san)}?</b> fails to ${code(f.refutation)} — you'd be ${ev(f.score)} (≈${(f.loss / 100).toFixed(1)} pawns worse than best).</li>`)
        .join('')}</ul>`);
  } else {
    out.push('<h2 class="panel">Their move — what to expect</h2>');
    if (r.lastMove)
      out.push(`<h3>Your last move</h3><p><b>${esc(r.lastMove.san)}</b> ${esc(r.lastMove.text)} (${gradeTag(r.lastMove.grade)}${
        r.lastMove.better ? `; stronger was ${esc(r.lastMove.better)}` : ''}).</p>`);
    if (r.threat)
      out.push(r.threat.serious
        ? `<h3 class="good">Your threat</h3><p>You threaten <b>${esc(r.threat.san)}</b>, which ${esc(r.threat.text)}. They must deal with it — if they don't: ${code(r.threat.line)}.</p>`
        : `<h3>Your next idea</h3><p><b>${esc(r.threat.san)}</b> (${esc(r.threat.text)}).</p>`);
    out.push(`<h3>What they'll likely play</h3><ol>${r.options
      .map((o) => `<li><b>${esc(o.san)}</b> <span class="ev">${ev(o.score)}</span> — ${esc(o.text)}.${
        o.line[1] ? ` You answer <b>${esc(o.line[1])}</b>.` : ''} Leads to: ${esc(o.leadsTo)}.<br>${code(o.line)}</li>`)
      .join('')}</ol>`);
    if (r.fails.length)
      out.push(`<h3>Traps for them</h3><ul>${r.fails
        .map((f) => `<li>If they play <b>${esc(f.san)}?</b>, you punish it with ${code(f.refutation)} — you'd be ${ev(f.score)}.</li>`)
        .join('')}</ul>`);
  }
  return out.join('');
}

/** The whole game, for both sides: story, each side's plan and errors, where it's heading. */
function renderOverall() {
  const t = tale;
  const r = report;
  if (!t) return '<h2>Overall</h2><p class="who">Reviewing the game…</p>';
  const diff = t.material.w - t.material.b;
  const out = [
    `<h2>Overall${explore ? ' <span class="exploring-tag">(exploring)</span>' : ''}</h2><p>${t.standardStart ? 'Started from the normal starting position' : 'Started from a custom position'}${
      t.plies ? `, ${t.plies} half-move${t.plies > 1 ? 's' : ''} played` : ', no moves yet'}. Now in the <b>${t.phase}</b>.
      Material: ${diff ? `${diff > 0 ? 'White' : 'Black'} is up ${Math.abs(diff)}` : 'even'}. <b>${esc(t.now)}</b>.</p>`,
  ];
  if (t.evals.length > 1) out.push(sparkline(t.evals));
  for (const c of ['w', 'b']) {
    // The side to move's plan is its best move; the other side's is what it would do with a free move.
    const idea = r && (c === game.turn() ? r.options[0] : r.threat);
    const n = t.tally[c];
    out.push(`<div class="side"><h3>${SIDE[c]}${c === me ? ' (you)' : ''}</h3>
      ${idea ? `<p>Plan: <b>${esc(idea.san)}</b> — ${esc(idea.text)}.</p>` : ''}
      <p class="who">${n.inaccuracy} inaccurac${n.inaccuracy === 1 ? 'y' : 'ies'} · ${n.mistake} mistake${n.mistake === 1 ? '' : 's'} · ${n.blunder} blunder${n.blunder === 1 ? '' : 's'}</p></div>`);
  }
  if (t.turning.length)
    out.push(`<h3>Turning points</h3><ul>${t.turning
      .map((p) => `<li><b>${esc(p.label)}</b> by ${p.side} — ${gradeTag(p.grade)}, ${fmtW(p.before)} → ${fmtW(p.after)}</li>`)
      .join('')}</ul>`);
  if (r?.heading)
    out.push(`<h3>Where it's heading</h3><p>With best play: <b>${esc(r.heading.verdict)}</b>.<br>${code(r.heading.line)}</p>`);
  return out.join('');
}

function sparkline(evals) {
  const W = 300, H = 60;
  const y = (v) => (H / 2 - (Math.max(-600, Math.min(600, v)) / 600) * (H / 2 - 2)).toFixed(1);
  const pts = evals.map((v, i) => `${((i / (evals.length - 1)) * W).toFixed(1)},${y(v)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
    aria-label="Evaluation over the game; up means White is better, down means Black is better">
    <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" /><polyline points="${pts}" /></svg>
    <p class="who spark-cap">↑ White better · ↓ Black better</p>`;
}

// ---------- move list & explored lines ----------

function renderMoves() {
  const past = game.history({ verbose: true });
  const c = new Chess();
  c.load(game.fen(), { skipValidation: true });
  const future = [...redo].reverse().map((l) => c.move(uciMove(l)));
  const bad = Object.fromEntries((tale?.turning ?? []).map((t) => [t.ply, t.grade]));
  const cells = ['<button type="button" class="mv start" data-ply="0">Start</button>'];
  [...past, ...future].forEach((m, i) => {
    const num = m.before.split(' ')[5];
    if (m.color === 'w' || i === 0) cells.push(`<span class="num">${num}.</span>`, m.color === 'b' ? '<span>…</span>' : '');
    const cls = [
      i + 1 === past.length && 'cur',
      i >= past.length && 'future',
      explore && i >= explore.branchPly && 'explored',
      bad[i] && `g ${bad[i]}`,
    ].filter(Boolean).join(' ');
    cells.push(`<button type="button" class="mv ${cls}" data-ply="${i + 1}">${esc(m.san)}</button>`);
  });
  const list = $('moves');
  list.innerHTML = cells.join('');
  // Keep the current move visible by scrolling the list only (scrollIntoView would scroll the page too).
  const cur = list.querySelector('.cur');
  if (cur && (cur.offsetTop < list.scrollTop || cur.offsetTop + cur.offsetHeight > list.scrollTop + list.clientHeight))
    list.scrollTop = cur.offsetTop - list.clientHeight / 2;
  list.querySelector('.start').classList.toggle('cur', past.length === 0);

  $('exploredBox').hidden = !explorations.length;
  $('explored').innerHTML = explorations
    .map((x, i) => `<li><button type="button" class="mv" data-x="${i}">Tried ${esc(x.label)}: <b>${esc(x.text)}</b></button></li>`)
    .join('');
}

function jump(ply) {
  if (thinking) return;
  while (game.history().length > ply) redo.push(game.undo().lan);
  while (game.history().length < ply && redo.length) game.move(uciMove(redo.pop()));
  changed();
}

// ---------- controls ----------

for (const [id, e] of Object.entries(ENGINES)) $('engineSel').add(new Option(e.label, id));
for (let elo = 1100; elo <= 1900; elo += 200) $('elo').add(new Option(String(elo), elo, elo === 1500, elo === 1500));

async function showEngineSettings() {
  const s = ENGINES[$('engineSel').value].settings;
  $('skillRow').hidden = s !== 'skill';
  $('eloRow').hidden = s !== 'elo';
  $('timeRow').hidden = s === 'elo'; // Maia answers instantly, without searching
  $('desktopRow').hidden = $('engineSel').value !== 'desktop';
  if ($('engineSel').value !== 'desktop') return;
  $('desktopNote').textContent = 'Looking for the helper…';
  const names = await desktopEngines();
  $('desktopSel').replaceChildren(...(names ?? []).map((n) => new Option(n, n)));
  $('desktopNote').textContent = names
    ? names.length ? '' : 'The helper is running but found no engines.'
    : 'Helper not running. In the project folder run: npm run bridge';
}

const maybeEngineMove = () => (engineToMove() ? calc(true) : changed());

$('engineSel').onchange = showEngineSettings;
$('desktopRefresh').onclick = showEngineSettings;
$('me').onchange = () => {
  me = orient = $('me').value;
  maybeEngineMove();
};
$('auto').onchange = maybeEngineMove;
$('budget').onchange = () => refresh();
$('explore').onclick = () => startExplore();
$('backToGame').onclick = () => endExplore();
$('explored').onclick = (e) => {
  const i = e.target.closest('[data-x]')?.dataset.x;
  if (i != null) startExplore(explorations[i]);
};
$('skill').oninput = () => ($('skillOut').value = $('skill').value);
$('reveal').onchange = render;
$('calc').onclick = () => calc();
$('playIt').onclick = () => suggestion && makeMove(suggestion.uci);
$('reset').onclick = () => setFen(START);
$('clear').onclick = () => setFen('8/8/8/8/8/8/8/8 w - - 0 1');
$('flip').onclick = () => {
  orient = other(orient);
  render();
};
$('back').onclick = () => jump(game.history().length - 1);
$('fwd').onclick = () => jump(game.history().length + 1);
$('moves').onclick = (e) => e.target.dataset.ply && jump(Number(e.target.dataset.ply));
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select')) return;
  if (e.key === 'ArrowLeft') $('back').click();
  if (e.key === 'ArrowRight') $('fwd').click();
});
for (const r of document.querySelectorAll('input[name=turn]'))
  r.onchange = () => {
    const f = game.fen().split(' ');
    setFen(`${f[0]} ${r.value} ${f[2]} - 0 1`);
  };
$('castling').onchange = () => {
  const f = game.fen().split(' ');
  const rights = [...$('castling').querySelectorAll('input:checked')].map((b) => b.value).join('');
  setFen(`${f[0]} ${f[1]} ${rights || '-'} - ${f[4]} ${f[5]}`);
};
$('fen').onchange = () => {
  const t = $('fen').value.trim();
  const c = new Chess();
  try {
    if (/^\s*(\[|\d+\.)/.test(t)) c.loadPgn(t);
    else c.load(t, { skipValidation: true });
  } catch (e) {
    $('fen').value = game.fen();
    return status(`Couldn't read that as FEN or PGN: ${e.message}`);
  }
  $('fen').blur();
  useGame(c);
};
function showTheme() {
  const dark = document.documentElement.dataset.theme === 'dark';
  $('theme').textContent = dark ? '☀︎ Light' : '☾ Dark';
  $('theme').setAttribute('aria-label', `Switch to ${dark ? 'light' : 'dark'} mode`);
}
$('theme').onclick = () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('theme', t);
  showTheme();
};
showTheme();
window.addEventListener('keydown', (e) => e.key === 'Escape' && tool && pickTool(null));

showEngineSettings();
changed();
