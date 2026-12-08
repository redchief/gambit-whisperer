#!/usr/bin/env node
// Lets the Gambit Whisperer web app use chess engines installed on this computer (Lc0, Stockfish, ...).
//
//   node helper/engine-bridge.mjs [engines.json]
//
// engines.json maps a display name to a command, e.g.
//   { "Lc0": { "command": "/opt/homebrew/bin/lc0", "args": [] } }
// Without a config file it looks for `stockfish` and `lc0` on your PATH.
//
// The browser talks to it over HTTP on 127.0.0.1 only:
//   GET  /engines              -> ["Lc0", ...]
//   GET  /out?engine=NAME      -> Server-Sent Events, one engine output line per event (starts the engine)
//   POST /cmd?engine=NAME      -> body is one UCI command line
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';

export const PORT = Number(process.env.PORT ?? 8765);
// Only these pages may drive the engines: the published site and local dev servers.
const ALLOWED_ORIGIN = /^(https:\/\/redchief\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

export function loadEngines(configPath) {
  if (configPath) return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const found = {};
  for (const [name, bin] of [['Stockfish', 'stockfish'], ['Lc0', 'lc0']]) {
    try {
      found[name] = { command: execFileSync('which', [bin], { encoding: 'utf8' }).trim(), args: [] };
    } catch {
      /* not installed */
    }
  }
  return found;
}

export function createBridge(engines) {
  const running = new Map(); // name -> { proc, listeners:Set<res> }

  function start(name) {
    if (running.has(name)) return running.get(name);
    const { command, args = [] } = engines[name];
    const proc = spawn(command, args, { cwd: path.dirname(command) }); // lc0 looks for its network next to the binary
    const entry = { proc, listeners: new Set() };
    const send = (line) => entry.listeners.forEach((res) => res.write(`data: ${line}\n\n`));
    readline.createInterface({ input: proc.stdout }).on('line', send);
    proc.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
    proc.on('exit', () => {
      running.delete(name);
      entry.listeners.forEach((res) => res.end());
    });
    proc.on('error', (e) => send(`info string bridge error: ${e.message}`));
    running.set(name, entry);
    return entry;
  }

  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !ALLOWED_ORIGIN.test(origin)) return res.writeHead(403).end();
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      // Chrome asks before a public site may reach localhost (Private Network Access).
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      return res.writeHead(204).end();
    }
    const url = new URL(req.url, 'http://localhost');
    const name = url.searchParams.get('engine');

    if (url.pathname === '/engines') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(Object.keys(engines)));
    }
    if (!name || !Object.hasOwn(engines, name)) return res.writeHead(404).end('unknown engine');

    if (url.pathname === '/out' && req.method === 'GET') {
      const entry = start(name);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': connected\n\n');
      entry.listeners.add(res);
      req.on('close', () => {
        entry.listeners.delete(res);
        if (!entry.listeners.size) entry.proc.kill(); // page closed: stop the engine
      });
      return;
    }
    if (url.pathname === '/cmd' && req.method === 'POST') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const line = body.trim();
        // One UCI command per request; never more than one line, never passed to a shell.
        if (!line || line.length > 4096 || /[\r\n]/.test(line)) return res.writeHead(400).end();
        start(name).proc.stdin.write(line + '\n');
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(404).end();
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const engines = loadEngines(process.argv[2]);
  if (!Object.keys(engines).length) {
    console.error('No engines found. Install one (e.g. `brew install lc0`) or pass an engines.json file.');
    process.exit(1);
  }
  createBridge(engines).listen(PORT, '127.0.0.1', () => {
    console.log(`Engine bridge on http://127.0.0.1:${PORT} — engines: ${Object.keys(engines).join(', ')}`);
    console.log('In Gambit Whisperer pick Opponent → Desktop engine. Keep this window open.');
  });
}
