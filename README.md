# Bin Catch 2

Balls bounce down through a field of pegs. Slide your bin to catch them.

**Play it:** https://plan2pixel.github.io/bin-catch/

![Bin Catch 2](docs/screenshot.png)

## How to play

- Drag anywhere, move your mouse, or use the arrow keys (or A and D) to move the bin.
- Press the pause button, P or Esc to pause. The game also pauses when you switch tabs.
- **Classic:** 5 lives. Every missed ball costs a life, and so does catching a spiky one. A new level every 30 seconds.
- **Kids:** no lives to lose, slower balls and no spiky ones. Play for 2 minutes and see your score.

| Ball | What it does |
| --- | --- |
| Plain | 1 point |
| Gold | 5 points |
| Giant green | 2 points, extra bouncy |
| Rainbow | Double points for 10 seconds |
| Spiky red | Don't catch it! Costs a life |
| White box | Power-up: wide bin, slow motion, magnet or an extra life |

Catch five in a row for a combo multiplier, up to x5. Levels add spiky balls (2), wind (3) and moving pegs (4), then keep getting faster.

## How it's made

- TypeScript and an HTML canvas, built with [Vite](https://vite.dev).
- Physics by [Matter.js](https://brm.io/matter-js/): every ball, peg and the bin's sides are real physics bodies.
- Sounds are made in code with the Web Audio API, so there are no sound files.
- Best scores are saved in your browser with `localStorage`.
- Made with AI (Claude) for [Tinkerbin](https://tinkerbin.co.uk).

## Run it yourself

```bash
npm install
npm run dev     # local dev server
npm run build   # static site in dist/
```

Every push to `main` builds the site and publishes it to GitHub Pages (see `.github/workflows/pages.yml`).

## Licence

MIT
