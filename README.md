# Gambit Whisperer

**Try it: https://redchief.github.io/gambit-whisperer/**

A chess board with a coach built in. Set up any position or play a game, ask Stockfish for the next move, and read plain-English commentary on every position: what your opponent is plotting, how to counter it, and which tempting moves fail.

Stockfish 19 (lite NNUE, WASM) runs entirely in the browser, so the app needs no server. It works in Safari on Mac, iPhone and iPad.

## Features

**Board**
- Drag pieces to move. A legal move is played; any other drag edits the position.
- Drag spare pieces on to add them, and drag pieces off the board to remove them. You can also click a spare piece, then click squares.
- Choose the side to move and set castling rights. Reset, Clear and Flip.
- Paste a FEN or PGN to continue from any point.
- Move list with jump-to-move; ◀ ▶ and the arrow keys step through the game.
- Sound when a piece lands, a light/dark theme, and hints shown on the board.

**Engine**
- **Calculate next move** shows Stockfish's choice and its evaluation. Click **Play** to make it.
- Think time and strength settings.
- **Stockfish replies automatically** turns it into a game against the engine.

**Coach** (for the side to move, after every change)
- **Game story:** how the game got here, the phase, material, a graph of the evaluation over the game, and the turning points (moves that swung it).
- **Where it's heading:** the most likely continuation with best play, and a verdict such as "White is clearly better".
- **What they just did:** what the last move attacks or sets up, and how good it was.
- **What they're plotting:** the threat, found by asking Stockfish what the opponent would play if they could move twice. Shows the line that follows if you ignore it.
- **How to counter:** the top 3 moves, each with its main line and where it leads.
- **Tempting, but fails:** captures and checks that look good but lose, with the refuting line.

## Run it

```bash
npm install     # also copies the Stockfish engine into public/
npm run dev     # open the printed URL
npm test        # coach logic, run against the real engine
npm run build   # static site in dist/, can be hosted anywhere
```

## Code

- `src/engine.js`: small UCI wrapper around Stockfish (browser Worker or Node)
- `src/coach.js`: turns engine output into commentary and the game story
- `src/main.js`: board, editing, move list and controls

## License

GPL-3.0, the same as Stockfish.
