// Copies the engine files the browser loads at runtime from node_modules into public/ (run after npm install).
import fs from 'node:fs';

const copies = {
  'node_modules/stockfish/bin/stockfish-19-lite-single.js': 'public/stockfish-19-lite-single.js',
  'node_modules/stockfish/bin/stockfish-19-lite-single.wasm': 'public/stockfish-19-lite-single.wasm',
  'node_modules/stockfish/bin/stockfish-19-single.js': 'public/stockfish-19-single.js',
  'node_modules/stockfish/bin/stockfish-19-single.wasm': 'public/stockfish-19-single.wasm',
  'node_modules/maia3-js/models/maia3_5m.onnx': 'public/engines/maia3_5m.onnx',
};
fs.mkdirSync('public/engines', { recursive: true });
for (const [from, to] of Object.entries(copies)) fs.copyFileSync(from, to);
console.log(`Copied ${Object.keys(copies).length} engine files into public/`);
