import { Chess } from 'chess.js';
import { createEngine } from './engine.js';
import { coach, grade, uciMove } from './coach.js';

const worker = new Worker('/stockfish-19-lite-single.js');
const engine = createEngine((c) => worker.postMessage(c), (fn) => (worker.onmessage = (e) => fn(e.data)));

const $ = (id) => document.getElementById(id);
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const NAME = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

let game = new Chess();
let me = 'w';
let selected = null;
let busy = false;
let report = null;
let myGrade = null;

function render() {
  const board = $('board');
  board.innerHTML = '';
  const files = 'abcdefgh';
  const last = game.history({ verbose: true }).at(-1);
  const targets = selected ? game.moves({ square: selected, verbose: true }).map((m) => m.to) : [];
  const marks = {};
  if ($('reveal').checked && report)
    for (const a of report.arrows) marks[a.uci.slice(0, 2)] = marks[a.uci.slice(2, 4)] = a.kind;

  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++) {
      const sq = me === 'w' ? files[f] + (8 - r) : files[7 - f] + (r + 1);
      const p = game.get(sq);
      const b = document.createElement('button');
      b.className = `sq ${(r + f) % 2 ? 'dark' : 'light'}`;
      if (last && (sq === last.from || sq === last.to)) b.classList.add('last');
      if (sq === selected) b.classList.add('sel');
      if (targets.includes(sq)) b.classList.add('target');
      if (marks[sq]) b.classList.add('hint-' + marks[sq]);
      if (p) {
        b.textContent = GLYPH[p.type];
        b.classList.add(p.color === 'w' ? 'white' : 'black');
      }
      b.setAttribute('aria-label', `${sq}${p ? ` ${p.color === 'w' ? 'white' : 'black'} ${NAME[p.type]}` : ''}`);
      b.onclick = () => click(sq);
      board.append(b);
    }
  $('moves').textContent = game.pgn();
  $('undo').disabled = busy || game.history().length < 2;
}

function click(sq) {
  if (busy || game.isGameOver() || game.turn() !== me) return;
  const p = game.get(sq);
  if (selected && selected !== sq) {
    const m = game.moves({ square: selected, verbose: true }).find((x) => x.to === sq);
    // shortcut: always promotes to a queen; add a picker if underpromotion matters.
    if (m) return play(m.from + m.to + (m.promotion ? 'q' : ''));
  }
  selected = p && p.color === me && sq !== selected ? sq : null;
  render();
}

const status = (t) => ($('status').textContent = t);

function gameOverText() {
  if (game.isCheckmate()) return `Checkmate — ${game.turn() === me ? 'you lost' : 'you won'}!`;
  if (game.isDraw()) return 'Draw.';
  return null;
}

async function play(uci) {
  const prevFen = game.fen();
  game.move(uciMove(uci));
  selected = null;
  report = null;
  busy = true;
  render();
  status('Coach is checking your move…');
  myGrade = await grade(engine, prevFen, uci);
  await engineTurn();
}

async function engineTurn() {
  busy = true;
  render();
  if (!gameOverText()) {
    status('Opponent is thinking…');
    const prevFen = game.fen();
    const { bestmove } = await engine.analyse(prevFen, { depth: 10, skill: Number($('skill').value) });
    game.move(uciMove(bestmove));
    render();
    if (!gameOverText()) {
      status('Coach is reading the position…');
      report = await coach(engine, game.fen(), { prevFen, lastMove: bestmove });
    }
  }
  busy = false;
  status(gameOverText() ?? (game.inCheck() ? 'You are in check — your move.' : 'Your move.'));
  renderCoach();
  render();
}

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function renderCoach() {
  const out = [];
  if (myGrade)
    out.push(`<h2>Your move</h2><p><b>${esc(myGrade.san)}</b> — <span class="g ${myGrade.grade}">${myGrade.grade}</span>.
      ${myGrade.better ? `Stronger was <b>${esc(myGrade.better)}</b>.` : ''}</p>`);
  const r = report;
  if (r?.lastMove)
    out.push(`<h2>What they just did</h2><p><b>${esc(r.lastMove.san)}</b> ${esc(r.lastMove.text)}
      (<span class="g ${r.lastMove.grade}">${r.lastMove.grade}</span>${r.lastMove.better ? `; they should have played ${esc(r.lastMove.better)}` : ''}).</p>`);
  if (r?.threat)
    out.push(
      r.threat.serious
        ? `<h2 class="danger">What they're plotting</h2><p>They threaten <b>${esc(r.threat.san)}</b>, which ${esc(r.threat.text)}.
           If you ignore it: <code>${esc(r.threat.line.join(' '))}</code>. Your move must deal with this.</p>`
        : `<h2>What they're plotting</h2><p>No direct threat. Their most useful idea is <b>${esc(r.threat.san)}</b> (${esc(r.threat.text)}).</p>`
    );
  if (r?.options.length)
    out.push(`<h2>How to counter</h2><ol>${r.options
      .map((o) => `<li><b>${esc(o.san)}</b> <span class="ev">${esc(o.eval)}</span> — ${esc(o.text)}.<br><code>${esc(o.line.join(' '))}</code></li>`)
      .join('')}</ol>`);
  if (r?.fails.length)
    out.push(`<h2>Tempting, but fails</h2><ul>${r.fails
      .map((f) => `<li><b>${esc(f.san)}?</b> fails to <code>${esc(f.refutation.join(' '))}</code> — you'd end up ${esc(f.eval)} (≈${(f.loss / 100).toFixed(1)} pawns worse than best).</li>`)
      .join('')}</ul>`);
  $('coach').innerHTML = out.join('') || '<p>Make a move — the coach will explain the position after each reply.</p>';
}

async function newGame() {
  game = new Chess();
  me = $('color').value;
  selected = report = myGrade = null;
  renderCoach();
  render();
  await engine.ready;
  if (me === 'b') await engineTurn();
  else status('Your move.');
}

$('skill').oninput = () => ($('skillOut').value = $('skill').value);
$('reveal').onchange = render;
$('newGame').onclick = newGame;
$('undo').onclick = () => {
  game.undo();
  if (game.turn() !== me) game.undo();
  selected = report = myGrade = null;
  renderCoach();
  render();
  status('Your move.');
};
newGame();
