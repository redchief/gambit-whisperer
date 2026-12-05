# Gambit Whisperer

Play chess against Stockfish while a coach explains the game as it happens:

- **Your move**: graded from best to blunder, with the stronger move if there was one.
- **What they just did**: what the opponent's move attacks or sets up, and how good it was.
- **What they're plotting**: the coach asks Stockfish "what would they play if it were their turn again?" (a null-move search) to find the threat and show the line that follows if you ignore it.
- **How to counter**: the engine's top 3 replies, each with its eval and main line.
- **Tempting, but fails**: captures and checks that look good but lose, with the refuting line and how much they cost.

Stockfish 19 (lite NNUE, WASM) runs fully in the browser, so it works on Mac, iPhone and iPad in Safari with no server.

```bash
npm install     # also copies the Stockfish engine into public/
npm run dev     # open the printed URL
npm test        # coach logic against the real engine
npm run build   # static site in dist/
```

## Layout

- `src/engine.js`: UCI wrapper (browser Worker or Node)
- `src/coach.js`: turns engine output into commentary
- `src/main.js`: board UI and game loop

Stockfish is GPL-3.0, so this project is too.
