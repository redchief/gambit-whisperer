import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createEngine, parseInfo } from '../src/engine.js';
import { coach, grade, story, verdict, material, affordable, nullMoveFen, pvToSan, classify, cpOf } from '../src/coach.js';

const require = createRequire(import.meta.url);
let handler = () => {};
const sf = require('stockfish')('lite-single', (l) => handler(l));
const engine = createEngine((c) => sf.processCommand(c), (fn) => (handler = fn));
after(() => sf.terminate());

test('pure helpers', () => {
  assert.equal(nullMoveFen('8/8/8/8/8/8/8/K6k w - e3 0 1'), '8/8/8/8/8/8/8/K6k b - - 0 1');
  assert.deepEqual(pvToSan('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ['e2e4', 'e7e5']), ['e4', 'e5']);
  assert.equal(classify(10), 'best');
  assert.equal(classify(500), 'blunder');
  assert.equal(cpOf({ mate: 2 }), 9998);
  assert.equal(cpOf({ mate: -1 }), -9999);
  assert.deepEqual(parseInfo(['info depth 5 multipv 1 score cp 33 nodes 1 pv e2e4 e7e5', 'bestmove e2e4']), {
    bestmove: 'e2e4',
    lines: [{ cp: 33, pv: ['e2e4', 'e7e5'] }],
  });
});

test('spots the Scholar\'s mate threat and the tempting blunder', async () => {
  // 1.e4 e5 2.Bc4 Nc6 3.Qh5 — Black to move, Qxf7# is threatened.
  const prevFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3';
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
  const r = await coach(engine, fen, { prevFen, lastMove: 'd1h5', depth: 10 });
  assert.equal(r.threat.serious, true);
  assert.equal(r.threat.san, 'Qxf7#');
  assert.ok(['g6', 'Qe7', 'Qf6'].includes(r.options[0].san), r.options[0].san);
  assert.equal(r.lastMove.san, 'Qh5');
  // No black capture/check here loses outright, but whatever is listed must actually lose material.
  for (const f of r.fails) assert.ok(f.loss >= 100);
});

test('grades Nf6?? (allowing Qxf7#) as a blunder', async () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
  const g = await grade(engine, fen, 'g8f6', undefined, 10);
  assert.equal(g.san, 'Nf6');
  assert.equal(g.grade, 'blunder');
  assert.ok(g.better);
});

test('story finds the turning point of Scholar\'s mate', async () => {
  const { Chess } = await import('chess.js');
  const c = new Chess();
  for (const m of ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']) c.move(m);
  const s = await story(engine, c.history({ verbose: true }), c.fen());
  assert.equal(s.standardStart, true);
  assert.equal(s.plies, 7);
  assert.equal(s.turning[0].label, '3... Nf6');
  assert.equal(s.turning[0].grade, 'blunder');
  assert.equal(s.now, 'White is winning'); // mate clamped to +15
  assert.deepEqual(material(c.fen()), { w: 39, b: 38 });
});

test('verdict wording', () => {
  assert.equal(verdict(0), 'roughly equal');
  assert.equal(verdict(-150), 'Black is clearly better');
  assert.equal(verdict({ cp: 200 }, 'b'), 'Black is clearly better');
  assert.equal(verdict({ mate: 3 }, 'b'), 'Black has a forced mate');
});

test('tally counts each side\'s errors', async () => {
  const { Chess } = await import('chess.js');
  const c = new Chess();
  for (const m of ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']) c.move(m);
  const s = await story(engine, c.history({ verbose: true }), c.fen());
  assert.equal(s.tally.b.blunder, 1);
  assert.equal(s.tally.w.blunder, 0);
});

test('affordable: a won position offers a cheaper move that still wins', async () => {
  // White is a queen up, and Black's king has an escape square, so there's no quick mate.
  const fen = '6k1/5pp1/7p/8/8/8/5PPP/3QR1K1 w - - 0 1';
  const a = await affordable(engine, fen, { depth: 8 });
  assert.ok(a, 'expected an offer');
  assert.ok(a.cost >= 40 && a.cost <= 1500, `cost ${a.cost}`);
  assert.ok(cpOf(a.score) >= 150);
  // A level position offers nothing.
  assert.equal(await affordable(engine, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { depth: 8 }), null);
  // With mate in 1 on the board, nothing is "affordable": play the mate.
  assert.equal(await affordable(engine, '6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1', { depth: 8 }), null);
});
