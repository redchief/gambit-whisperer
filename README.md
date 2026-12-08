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
- **Explore:** try moves, move pieces back, or edit the position in a sandbox. **Back to game** restores the real game exactly, and each try is saved under the move where you branched, so you can replay it.
- Sound when a piece lands, a light/dark theme, and hints shown on the board.

**Opponents** (pick one; the coach always uses Stockfish lite)
- **Stockfish 19 lite:** fast, and as strong as you want (strength 0–20).
- **Stockfish 19 full:** stronger, but a ~95 MB download the first time you pick it.
- **Lozza:** a small JavaScript engine with its own style.
- **Maia 3:** a neural network trained on human games. Pick a rating (1100–1900) and it plays the moves a player of that rating would, mistakes included.
- **Desktop engine:** any UCI engine installed on your computer, such as Lc0, through a small helper (see below).
- **Calculate next move** shows the engine's choice and its score from your side. Click **Play** to make it, or tick **Opponent replies automatically** to play a game.

**Coach** (always from your side: pick White or Black in **I play**)
- **On your turn:** what they just did, what they're plotting, your best moves and where each leads, and tempting moves that fail.
- **On their turn:** how good your last move was, your own threat, what they'll likely play and how you answer, and traps for them.
- **Mistakes I can afford:** set a number. When you're comfortably winning, the coach shows a simpler move that gives up some advantage but still wins, until the game has used up your budget.
- **Overall** (left column): how the game got here, a graph of the evaluation, White's and Black's plans, each side's inaccuracies, mistakes and blunders, the turning points, and where the game is heading.

## Run it

```bash
npm install     # also copies the engine files into public/
npm run dev     # open the printed URL
npm test        # coach logic and the desktop helper, run against a real engine
npm run build   # static site in dist/, can be hosted anywhere
```

## Desktop engines (Lc0 and others)

Browsers can't start programs on your computer, so a small helper does it.

```bash
brew install lc0          # or any UCI engine
npm run bridge            # finds stockfish and lc0 on your PATH
npm run bridge -- my-engines.json   # or list engines yourself; see helper/engines.example.json
```

Then pick **Opponent → Desktop engine**. The helper listens only on 127.0.0.1, accepts only this site and local dev servers, and runs only the engines you configured. Chrome may ask permission for the site to reach devices on your network; allow it. It's tested in Chrome; if your browser won't connect from the published site, run the app locally with `npm run dev`.

## Code

- `src/engine.js`: small UCI wrapper (browser Worker, Node, or the desktop helper)
- `src/engines.js`: the opponent engines
- `src/coach.js`: turns engine output into commentary, the game story and affordable moves
- `src/main.js`: board, editing, explore mode, move list and controls
- `helper/engine-bridge.mjs`: the desktop engine helper (no dependencies)

## License

GPL-3.0, the same as Stockfish.

Bundled engines keep their own licenses: [Stockfish](https://github.com/official-stockfish/Stockfish) (GPL-3.0), [Lozza](https://github.com/op12no2/lozza) (free to use; `public/engines/lozza.js`), [maia3-js](https://www.npmjs.com/package/maia3-js) (MIT) and the [Maia3](https://github.com/CSSLab/maia3) model from the University of Toronto CSSLab (AGPL-3.0).
