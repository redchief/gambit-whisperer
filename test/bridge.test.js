import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createBridge } from '../helper/engine-bridge.mjs';

// Stand-in for a native engine: the npm Stockfish build run by Node.
const enginePath = createRequire(import.meta.url)('stockfish').findEngine('lite-single');
const server = createBridge({ Test: { command: process.execPath, args: [enginePath] } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const ORIGIN = { Origin: 'https://redchief.github.io' };

test('lists engines', async () => {
  assert.deepEqual(await (await fetch(`${base}/engines`, { headers: ORIGIN })).json(), ['Test']);
});

test('relays UCI both ways', async () => {
  const ctrl = new AbortController();
  const out = await fetch(`${base}/out?engine=Test`, { headers: ORIGIN, signal: ctrl.signal });
  assert.equal(out.headers.get('access-control-allow-origin'), ORIGIN.Origin);
  const reader = out.body.pipeThrough(new TextDecoderStream()).getReader();
  for (const c of ['uci', 'isready'])
    assert.equal((await fetch(`${base}/cmd?engine=Test`, { method: 'POST', body: c, headers: ORIGIN })).status, 204);
  let text = '';
  while (!text.includes('data: readyok')) text += (await reader.read()).value;
  assert.match(text, /data: uciok/);
  ctrl.abort();
});

test('refuses other websites, unknown engines and multi-line commands', async () => {
  assert.equal((await fetch(`${base}/engines`, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(`${base}/cmd?engine=Nope`, { method: 'POST', body: 'uci', headers: ORIGIN })).status, 404);
  assert.equal((await fetch(`${base}/cmd?engine=Test`, { method: 'POST', body: 'uci\nquit', headers: ORIGIN })).status, 400);
});

test('answers the Private Network Access preflight', async () => {
  const r = await fetch(`${base}/cmd?engine=Test`, { method: 'OPTIONS', headers: ORIGIN });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-private-network'), 'true');
});
