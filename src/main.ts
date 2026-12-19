import Matter from "matter-js";
import { sfx, setMuted, isMuted, unlockAudio } from "./sound";
import { store } from "./store";

const { Engine, Bodies, Body, Composite } = Matter;
type MBody = Matter.Body;

// ---------------------------------------------------------------------------
// Types and settings
// ---------------------------------------------------------------------------

type Mode = "normal" | "kids";
type State = "menu" | "countdown" | "playing" | "paused" | "over";
type Kind = "normal" | "gold" | "giant" | "rainbow" | "spiky" | "power";
type Power = "wide" | "slow" | "magnet" | "heart";

interface Ball {
  body: MBody;
  kind: Kind;
  r: number;
  color: string;
  power?: Power;
  still: number; // seconds spent barely moving, used to free stuck balls
}

interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; size: number }
interface FloatText { x: number; y: number; text: string; color: string; life: number }

const PALETTE = ["#4cc9f0", "#ff5f9e", "#ff9f1c", "#b388ff"];
const RAINBOW = ["#ff5f9e", "#ffd23f", "#7ae582", "#4cc9f0", "#b388ff", "#ff9f1c"];
const POWER_INFO: Record<Power, { icon: string; label: string; secs: number; color: string }> = {
  wide: { icon: "↔", label: "Wide bin", secs: 10, color: "#7ae582" },
  slow: { icon: "🐢", label: "Slow motion", secs: 8, color: "#4cc9f0" },
  magnet: { icon: "🧲", label: "Magnet", secs: 9, color: "#ff5f9e" },
  heart: { icon: "❤", label: "Extra life", secs: 0, color: "#ff4d6d" },
};

const WORLD_H = 900;
const LEVEL_SECS = 30;
const KIDS_SECS = 120;
const MAX_LIVES = 5;
const MAX_BALLS = 26;
const STEP_MS = 1000 / 60;
const BIN_W = 150;
const BIN_W_WIDE = 250;
const BIN_H = 78;

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("game");
const ctx = canvas.getContext("2d")!;
const ui = {
  hud: $("hud"), score: $("hud-score"), level: $("hud-level"), combo: $("hud-combo"), lives: $("hud-lives"), powers: $("hud-powers"),
  mute: $("btn-mute"), pause: $("btn-pause"), toast: $("toast"), countdown: $("countdown"),
  start: $("screen-start"), pauseScreen: $("screen-pause"), over: $("screen-over"),
  startBest: $("start-best"), pauseStats: $("pause-stats"),
  overTitle: $("over-title"), overStars: $("over-stars"), overScore: $("over-score"), overNewBest: $("over-newbest"), overStats: $("over-stats"),
};

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

const engine = Engine.create({ gravity: { x: 0, y: 1, scale: 0.001 } });
const world = engine.world;

let WW = 1200; // world width, changes with the screen shape
let scale = 1, offX = 0, offY = 0, dpr = 1;

let state: State = "menu";
let mode: Mode = (store.get("mode") as Mode) || "normal";
let balls: Ball[] = [];
let pegs: { body: MBody; baseX: number; row: number; moving: boolean }[] = [];
let walls: MBody[] = [];
let binWalls: MBody[] = [];
let particles: Particle[] = [];
let texts: FloatText[] = [];

let binX = 600, binTarget = 600, binW = BIN_W, binLook = 0;
let binMood = 0; // >0 happy, <0 sad, decays to 0
let keyDir = 0;
const keys = new Set<string>();

let score = 0, lives = MAX_LIVES, combo = 0, bestCombo = 0, caught = 0, missed = 0;
let level = 1, playTime = 0, spawnT = 0, levelT = 0, wind = 0, windT = 0, shake = 0, flash = 0;
let powers: Partial<Record<Power | "rainbow", number>> = {};
let countdownT = 0, countdownN = 0;
let accumulator = 0, last = performance.now();
let toastTimer = 0;

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

function layout() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  WW = Math.max(440, Math.min(1500, WORLD_H * (w / h)));
  scale = Math.min(w / WW, h / WORLD_H);
  offX = (w - WW * scale) / 2;
  offY = (h - WORLD_H * scale) / 2;
  buildStatics();
  binX = clamp(binX, binW / 2, WW - binW / 2);
  binTarget = clamp(binTarget, binW / 2, WW - binW / 2);
  for (const b of balls) if (b.body.position.x > WW - b.r) Body.setPosition(b.body, { x: WW - b.r - 2, y: b.body.position.y });
}

function buildStatics() {
  Composite.remove(world, [...walls, ...pegs.map((p) => p.body)]);
  walls = [
    Bodies.rectangle(-50, WORLD_H / 2, 100, WORLD_H * 3, { isStatic: true, restitution: 0.4 }),
    Bodies.rectangle(WW + 50, WORLD_H / 2, 100, WORLD_H * 3, { isStatic: true, restitution: 0.4 }),
  ];
  pegs = [];
  const spacing = 92;
  let row = 0;
  for (let y = 215; y <= WORLD_H - 330; y += 76, row++) {
    const cols = Math.floor((WW - 70) / spacing);
    const startX = (WW - (cols - 1) * spacing) / 2 + (row % 2 ? spacing / 2 : 0);
    const count = row % 2 ? cols - 1 : cols;
    for (let i = 0; i < count; i++) {
      const x = startX + i * spacing;
      const body = Bodies.circle(x, y, 8, { isStatic: true, restitution: 0.7, friction: 0 });
      pegs.push({ body, baseX: x, row, moving: false });
    }
  }
  Composite.add(world, [...walls, ...pegs.map((p) => p.body)]);
  updateMovingPegs();
  buildBin();
}

function updateMovingPegs() {
  // From level 4 the second and fourth rows slide from side to side.
  const on = state !== "menu" && level >= 4;
  for (const p of pegs) p.moving = on && (p.row === 1 || p.row === 3);
}

function buildBin() {
  Composite.remove(world, binWalls);
  const top = WORLD_H - 20 - BIN_H;
  const opts = { isStatic: true, restitution: 0.3, friction: 0.1 };
  binWalls = [
    Bodies.rectangle(0, top + BIN_H / 2, 12, BIN_H, opts),
    Bodies.rectangle(0, top + BIN_H / 2, 12, BIN_H, opts),
  ];
  Composite.add(world, binWalls);
  placeBin();
}

function placeBin() {
  const top = WORLD_H - 20 - BIN_H;
  Body.setPosition(binWalls[0], { x: binX - binW / 2 + 4, y: top + BIN_H / 2 });
  Body.setPosition(binWalls[1], { x: binX + binW / 2 - 4, y: top + BIN_H / 2 });
}

// ---------------------------------------------------------------------------
// Balls
// ---------------------------------------------------------------------------

function pickKind(): { kind: Kind; power?: Power } {
  if (state === "menu") return { kind: Math.random() < 0.1 ? "gold" : "normal" };
  const kids = mode === "kids";
  const table: [Kind, number][] = [
    ["normal", 62],
    ["gold", 10],
    ["giant", level >= 2 ? 8 : 3],
    ["rainbow", level >= 2 ? 3 : 0],
    ["spiky", kids || level < 2 ? 0 : Math.min(6 + level * 2, 20)],
    ["power", level >= 2 || kids ? 5 : 2],
  ];
  const total = table.reduce((s, [, w]) => s + w, 0);
  let r = Math.random() * total;
  for (const [kind, w] of table) {
    if ((r -= w) < 0) {
      if (kind !== "power") return { kind };
      const choices: Power[] = ["wide", "slow", "magnet"];
      if (!kids && lives < MAX_LIVES) choices.push("heart");
      return { kind, power: choices[(Math.random() * choices.length) | 0] };
    }
  }
  return { kind: "normal" };
}

function spawnBall() {
  if (balls.length >= MAX_BALLS) return;
  const { kind, power } = pickKind();
  const r = kind === "giant" ? 28 : kind === "gold" ? 14 : kind === "spiky" ? 18 : kind === "power" ? 19 : 16;
  const x = 40 + Math.random() * (WW - 80);
  const body = Bodies.circle(x, -40, r, {
    restitution: kind === "giant" ? 0.8 : 0.55,
    friction: 0.002,
    frictionAir: mode === "kids" ? 0.02 : 0.008,
    density: 0.001,
  });
  Body.setVelocity(body, { x: (Math.random() - 0.5) * 3, y: 0 });
  Body.setAngularVelocity(body, (Math.random() - 0.5) * 0.2);
  Composite.add(world, body);
  balls.push({ body, kind, r, power, color: PALETTE[(Math.random() * PALETTE.length) | 0], still: 0 });
}

function removeBall(b: Ball) {
  Composite.remove(world, b.body);
  balls = balls.filter((o) => o !== b);
}

function clearBalls() {
  for (const b of balls) Composite.remove(world, b.body);
  balls = [];
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

const multiplier = () => Math.min(5, 1 + Math.floor(combo / 5));

function onCatch(b: Ball) {
  const { x } = b.body.position;
  const y = WORLD_H - 20 - BIN_H;
  if (b.kind === "spiky") {
    combo = 0;
    shake = 0.35;
    flash = 0.3;
    binMood = -1;
    burst(x, y, "#ff4d4d", 22);
    floatText(x, y - 20, "Ouch!", "#ff6b6b");
    sfx.spiky();
    loseLife();
    return;
  }
  if (b.kind === "power" && b.power) {
    const info = POWER_INFO[b.power];
    if (b.power === "heart") lives = Math.min(MAX_LIVES, lives + 1);
    else {
      powers[b.power] = info.secs;
      if (b.power === "wide") setBinWidth(BIN_W_WIDE);
    }
    floatText(x, y - 20, info.label + "!", info.color);
    burst(x, y, info.color, 26);
    binMood = 1;
    sfx.power();
    showToast(`${info.icon} ${info.label}`);
    renderHud();
    return;
  }
  const base = b.kind === "gold" ? 5 : b.kind === "giant" ? 2 : 1;
  const pts = base * multiplier() * (powers.rainbow ? 2 : 1);
  if (b.kind === "rainbow") {
    powers.rainbow = 10;
    showToast("🌈 Double points");
  }
  score += pts;
  combo++;
  caught++;
  bestCombo = Math.max(bestCombo, combo);
  binMood = 1;
  floatText(x, y - 16, `+${pts}`, b.kind === "gold" ? "#ffd23f" : "#ffffff");
  burst(x, y, b.kind === "rainbow" ? RAINBOW[(Math.random() * 6) | 0] : b.kind === "gold" ? "#ffd23f" : b.color, b.kind === "gold" ? 20 : 12);
  if (b.kind === "gold") sfx.gold();
  else sfx.catch(combo);
  if (combo > 0 && combo % 5 === 0) showToast(`Combo x${multiplier()}`);
  renderHud();
}

function onMiss(b: Ball) {
  if (b.kind === "spiky" || b.kind === "power") return;
  missed++;
  combo = 0;
  binMood = -0.6;
  sfx.miss();
  if (mode === "normal") {
    flash = 0.2;
    loseLife();
  }
  renderHud();
}

function loseLife() {
  if (mode === "kids") return;
  lives--;
  renderHud();
  if (lives <= 0) endGame("Game over");
}

function setBinWidth(w: number) {
  binW = w;
  binX = clamp(binX, binW / 2, WW - binW / 2);
  placeBin();
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

function burst(x: number, y: number, color: string, n: number) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI - Math.PI;
    const s = 120 + Math.random() * 320;
    const max = 0.5 + Math.random() * 0.5;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: max, max, color, size: 3 + Math.random() * 5 });
  }
}

function floatText(x: number, y: number, text: string, color: string) {
  texts.push({ x, y, text, color, life: 1 });
}

function showToast(html: string, secs = 1.4) {
  ui.toast.innerHTML = html;
  ui.toast.classList.add("show");
  toastTimer = secs;
}

// ---------------------------------------------------------------------------
// Flow: start, countdown, pause, end
// ---------------------------------------------------------------------------

function show(el: HTMLElement, on: boolean) { el.hidden = !on; }

function goMenu() {
  state = "menu";
  clearBalls();
  powers = {};
  setBinWidth(BIN_W);
  level = 1;
  updateMovingPegs();
  engine.timing.timeScale = 1;
  show(ui.start, true); show(ui.pauseScreen, false); show(ui.over, false); show(ui.hud, false); show(ui.countdown, false);
  renderStart();
}

function startGame() {
  unlockAudio();
  clearBalls();
  score = 0; lives = MAX_LIVES; combo = 0; bestCombo = 0; caught = 0; missed = 0;
  level = 1; playTime = 0; spawnT = 0.6; levelT = 0; wind = 0; windT = 0; powers = {};
  particles = []; texts = [];
  engine.gravity.scale = mode === "kids" ? 0.00062 : 0.001;
  engine.timing.timeScale = 1;
  setBinWidth(BIN_W);
  binX = binTarget = WW / 2;
  placeBin();
  updateMovingPegs();
  show(ui.start, false); show(ui.over, false); show(ui.pauseScreen, false); show(ui.hud, true);
  renderHud();
  beginCountdown();
}

function beginCountdown() {
  state = "countdown";
  countdownN = 3;
  countdownT = 0.75;
  show(ui.countdown, true);
  ui.countdown.innerHTML = `<span>3</span>`;
  sfx.tick();
}

function pause() {
  if (state !== "playing" && state !== "countdown") return;
  state = "paused";
  show(ui.countdown, false);
  ui.pauseStats.textContent = mode === "kids"
    ? `Score ${score} · ${fmtTime(Math.max(0, KIDS_SECS - playTime))} left`
    : `Score ${score} · Level ${level} · ${lives} ${lives === 1 ? "life" : "lives"} left`;
  show(ui.pauseScreen, true);
  ($("btn-resume") as HTMLButtonElement).focus({ preventScroll: true });
}

function resume() {
  if (state !== "paused") return;
  show(ui.pauseScreen, false);
  last = performance.now();
  beginCountdown();
}

function endGame(title: string) {
  if (state === "over") return;
  state = "over";
  engine.timing.timeScale = 1;
  show(ui.pauseScreen, false); show(ui.countdown, false); show(ui.hud, false);
  sfx.over();

  const key = `best-${mode}`;
  const prev = Number(store.get(key) || 0);
  const isBest = score > prev && score > 0;
  if (isBest) store.set(key, String(score));
  const best = Math.max(prev, score);

  const stars = mode === "kids"
    ? caught >= 70 ? 3 : caught >= 35 ? 2 : 1
    : score >= 250 ? 3 : score >= 100 ? 2 : score >= 25 ? 1 : 0;

  ui.overTitle.textContent = title;
  ui.overScore.textContent = String(score);
  ui.overNewBest.hidden = !isBest;
  ui.overStars.innerHTML = [0, 1, 2].map(() => `<span>⭐</span>`).join("");
  const starEls = ui.overStars.querySelectorAll("span");
  starEls.forEach((s, i) => { if (i < stars) setTimeout(() => s.classList.add("on"), 250 + i * 280); });

  const accuracy = caught + missed ? Math.round((caught / (caught + missed)) * 100) : 0;
  const tiles: [string, string][] = [
    ["Caught", String(caught)],
    ["Missed", String(missed)],
    ["Best combo", String(bestCombo)],
    [mode === "kids" ? "Accuracy" : "Level reached", mode === "kids" ? `${accuracy}%` : String(level)],
    ["Time played", fmtTime(playTime)],
    ["Best score", String(best)],
  ];
  ui.overStats.innerHTML = tiles.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  show(ui.over, true);
  if (isBest) { burst(WW / 2, WORLD_H / 2, "#ffd23f", 40); burst(WW / 2, WORLD_H / 2, "#ff5f9e", 40); }
  ($("btn-again") as HTMLButtonElement).focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

function update(dt: number) {
  // Bin follows the pointer or keys
  if (keyDir) binTarget += keyDir * 900 * dt;
  binTarget = clamp(binTarget, binW / 2, WW - binW / 2);
  const maxMove = 2600 * dt;
  binX += clamp(binTarget - binX, -maxMove, maxMove);
  placeBin();
  binMood *= Math.pow(0.2, dt);

  // Effects run in every state
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 900 * dt; p.life -= dt; }
  particles = particles.filter((p) => p.life > 0);
  for (const t of texts) { t.y -= 60 * dt; t.life -= dt; }
  texts = texts.filter((t) => t.life > 0);
  shake = Math.max(0, shake - dt);
  flash = Math.max(0, flash - dt);
  if (toastTimer > 0 && (toastTimer -= dt) <= 0) ui.toast.classList.remove("show");

  if (state === "countdown") {
    countdownT -= dt;
    if (countdownT <= 0) {
      countdownN--;
      if (countdownN > 0) { ui.countdown.innerHTML = `<span>${countdownN}</span>`; countdownT = 0.75; sfx.tick(); }
      else if (countdownN === 0) { ui.countdown.innerHTML = `<span>Go!</span>`; countdownT = 0.45; sfx.go(); }
      else { show(ui.countdown, false); state = "playing"; }
    }
    return;
  }

  if (state === "menu") {
    // Gentle attract mode behind the start screen
    spawnT -= dt;
    if (spawnT <= 0) { spawnT = 0.9; spawnBall(); }
    stepPhysics(dt);
    for (const b of [...balls]) if (b.body.position.y > WORLD_H + 60) removeBall(b);
    return;
  }

  if (state !== "playing") return;

  const ts = engine.timing.timeScale;
  playTime += dt;

  // Power-up timers (real time)
  for (const k of Object.keys(powers) as (keyof typeof powers)[]) {
    powers[k]! -= dt;
    if (powers[k]! <= 0) {
      delete powers[k];
      if (k === "wide") setBinWidth(BIN_W);
    }
  }
  engine.timing.timeScale = powers.slow ? 0.55 : 1;

  // Levels
  levelT += dt;
  if (levelT >= LEVEL_SECS) {
    levelT = 0;
    level++;
    updateMovingPegs();
    if (mode === "normal") engine.gravity.scale = Math.min(0.0016, 0.001 * (1 + 0.06 * (level - 1)));
    const news = level === 2 ? "Spiky balls and power-ups" : level === 3 ? "Watch out for the wind" : level === 4 ? "The pegs are moving" : "Faster!";
    showToast(`Level ${level}<small>${mode === "kids" && level === 2 ? "Power-ups" : news}</small>`, 2);
    sfx.level();
  }
  if (mode === "kids" && playTime >= KIDS_SECS) { endGame("Time's up!"); return; }

  // Spawning
  spawnT -= dt * ts;
  if (spawnT <= 0) {
    spawnT = mode === "kids" ? Math.max(1.1, 1.8 - 0.15 * (level - 1)) : Math.max(0.42, 1.45 - 0.13 * (level - 1));
    spawnBall();
    if (mode === "normal" && level >= 5 && Math.random() < 0.25) spawnBall();
  }

  // Wind from level 3
  windT += dt * ts;
  const windOn = level >= 3;
  const targetWind = windOn ? Math.sin(windT * 0.45) * Math.min(0.32, 0.14 + 0.03 * (level - 3)) * (mode === "kids" ? 0.5 : 1) : 0;
  wind += (targetWind - wind) * Math.min(1, dt * 2);

  stepPhysics(dt);

  // Catches and misses
  const binTop = WORLD_H - 20 - BIN_H;
  for (const b of [...balls]) {
    const { x, y } = b.body.position;
    if (y > binTop + 12 && y < WORLD_H && Math.abs(x - binX) < binW / 2 - 8) { onCatch(b); removeBall(b); if (state !== "playing") return; continue; }
    if (y > WORLD_H + 60) { removeBall(b); onMiss(b); if (state !== "playing") return; }
  }
  renderTimers();
}

function stepPhysics(dt: number) {
  accumulator += dt * 1000;
  let steps = 0;
  while (accumulator >= STEP_MS && steps < 5) {
    const t = performance.now() / 1000;
    for (const p of pegs) {
      if (!p.moving) continue;
      const nx = p.baseX + Math.sin(t * 1.1 + p.row) * 38;
      Body.setPosition(p.body, { x: nx, y: p.body.position.y });
    }
    for (const b of balls) {
      const body = b.body;
      if (wind) Body.applyForce(body, body.position, { x: body.mass * 0.001 * wind, y: 0 });
      if (powers.magnet && b.kind !== "spiky" && body.position.y > 300) {
        const dx = binX - body.position.x;
        Body.applyForce(body, body.position, { x: body.mass * 0.001 * 0.9 * Math.sign(dx) * Math.min(1, Math.abs(dx) / 120), y: 0 });
      }
      const sp = body.speed;
      if (sp > 20) Body.setVelocity(body, { x: (body.velocity.x * 20) / sp, y: (body.velocity.y * 20) / sp });
      b.still = sp < 0.3 ? b.still + STEP_MS / 1000 : 0;
      if (b.still > 1) { Body.setVelocity(body, { x: (Math.random() - 0.5) * 6, y: -2 }); b.still = 0; }
    }
    Engine.update(engine, STEP_MS);
    accumulator -= STEP_MS;
    steps++;
  }
  if (steps === 5) accumulator = 0;
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------

function renderHud() {
  ui.score.textContent = String(score);
  ui.level.textContent = `Level ${level}`;
  ui.combo.textContent = multiplier() > 1 ? `Combo x${multiplier()}` : combo >= 2 ? `${combo} in a row` : "";
  if (mode === "normal") {
    ui.lives.innerHTML = Array.from({ length: MAX_LIVES }, (_, i) => `<span class="${i < lives ? "" : "lost"}">❤️</span>`).join("");
  }
  ui.mute.textContent = isMuted() ? "🔇" : "🔊";
}

let lastTimerText = "";
function renderTimers() {
  let html = "";
  for (const k of Object.keys(powers) as (keyof typeof powers)[]) {
    const label = k === "rainbow" ? "🌈 x2" : POWER_INFO[k as Power].icon;
    html += `<span class="power-pill">${label} ${Math.ceil(powers[k]!)}</span>`;
  }
  if (mode === "kids") ui.lives.innerHTML = `<span class="timer">⏱ ${fmtTime(Math.max(0, KIDS_SECS - playTime))}</span>`;
  if (html !== lastTimerText) { ui.powers.innerHTML = html; lastTimerText = html; }
}

function renderStart() {
  document.querySelectorAll<HTMLButtonElement>(".mode").forEach((b) => {
    const on = b.dataset.mode === mode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  });
  ui.start.classList.toggle("kids", mode === "kids");
  const best = Number(store.get(`best-${mode}`) || 0);
  ui.startBest.textContent = best ? `Your best ${mode === "kids" ? "in Kids mode" : ""}: ${best}` : "";
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

function draw() {
  const w = canvas.width, h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#1a1440");
  g.addColorStop(1, "#33206b");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  const sx = shake > 0 ? (Math.random() - 0.5) * 14 * shake * 3 : 0;
  const sy = shake > 0 ? (Math.random() - 0.5) * 14 * shake * 3 : 0;
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (offX + sx), dpr * (offY + sy));

  // Play area
  ctx.fillStyle = "rgba(255,255,255,0.035)";
  roundRect(0, 0, WW, WORLD_H, 28);
  ctx.fill();

  drawWind();

  // Pegs
  const rowColors = ["#ff5f9e", "#ffd23f", "#4cc9f0", "#7ae582", "#b388ff", "#ff9f1c"];
  for (const p of pegs) {
    const { x, y } = p.body.position;
    ctx.fillStyle = rowColors[p.row % rowColors.length];
    ctx.globalAlpha = 0.25;
    circle(x, y, 14);
    ctx.globalAlpha = 1;
    circle(x, y, 8);
    ctx.fillStyle = "rgba(255,255,255,.6)";
    circle(x - 2.5, y - 2.5, 2.5);
  }

  for (const b of balls) drawBall(b);
  if (state !== "menu") drawBin();

  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    circle(p.x, p.y, p.size * (p.life / p.max));
  }
  ctx.globalAlpha = 1;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const t of texts) {
    ctx.globalAlpha = Math.min(1, t.life * 2);
    ctx.font = "900 30px Nunito, ui-rounded, system-ui, sans-serif";
    ctx.lineWidth = 6;
    ctx.strokeStyle = "rgba(20,10,50,.8)";
    ctx.strokeText(t.text, t.x, t.y);
    ctx.fillStyle = t.color;
    ctx.fillText(t.text, t.x, t.y);
  }
  ctx.globalAlpha = 1;

  if (flash > 0) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = `rgba(255,60,80,${flash})`;
    ctx.fillRect(0, 0, w, h);
  }
  if (powers.slow && state === "playing") {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "rgba(76,201,240,.08)";
    ctx.fillRect(0, 0, w, h);
  }
}

function drawWind() {
  if (Math.abs(wind) < 0.02) return;
  const t = performance.now() / 1000;
  ctx.strokeStyle = "rgba(255,255,255,.18)";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  const dir = Math.sign(wind), strength = Math.min(1, Math.abs(wind) / 0.3);
  for (let i = 0; i < 14; i++) {
    const y = 120 + ((i * 97) % (WORLD_H - 300));
    const speed = 300 + (i % 4) * 90;
    let x = ((t * speed * dir + i * 233) % (WW + 200) + WW + 200) % (WW + 200) - 100;
    const len = 40 + strength * 80;
    ctx.globalAlpha = 0.3 + strength * 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - dir * len, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawBall(b: Ball) {
  const { x, y } = b.body.position;
  const a = b.body.angle, r = b.r;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  switch (b.kind) {
    case "normal":
      ctx.fillStyle = b.color; circle(0, 0, r);
      break;
    case "gold": {
      const g = ctx.createRadialGradient(-r * 0.35, -r * 0.35, 1, 0, 0, r);
      g.addColorStop(0, "#fff6c0"); g.addColorStop(0.5, "#ffd23f"); g.addColorStop(1, "#c98f00");
      ctx.fillStyle = g; circle(0, 0, r);
      ctx.strokeStyle = "rgba(255,240,180,.8)"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, r + 5 + Math.sin(performance.now() / 150) * 2, 0, Math.PI * 2); ctx.stroke();
      break;
    }
    case "giant":
      ctx.fillStyle = "#7ae582"; circle(0, 0, r);
      ctx.fillStyle = "#1a1440";
      circle(-9, -5, 4); circle(9, -5, 4);
      ctx.strokeStyle = "#1a1440"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(0, 3, 10, 0.2, Math.PI - 0.2); ctx.stroke();
      break;
    case "rainbow":
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = RAINBOW[i];
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r, (i * Math.PI) / 3, ((i + 1) * Math.PI) / 3); ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = "#fff"; circle(0, 0, r * 0.3);
      break;
    case "spiky":
      ctx.fillStyle = "#ff4d4d";
      ctx.beginPath();
      for (let i = 0; i < 20; i++) {
        const rr = i % 2 ? r : r + 9;
        const ang = (i / 20) * Math.PI * 2;
        ctx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
      }
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#2b2233"; circle(0, 0, r - 2);
      ctx.rotate(-a);
      ctx.strokeStyle = "#ff4d4d"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-9, -6); ctx.lineTo(-3, -3); ctx.moveTo(9, -6); ctx.lineTo(3, -3); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 8, 6, Math.PI + 0.3, -0.3); ctx.stroke();
      break;
    case "power": {
      ctx.rotate(-a);
      const info = POWER_INFO[b.power!];
      const pulse = 1 + Math.sin(performance.now() / 160) * 0.06;
      ctx.scale(pulse, pulse);
      ctx.fillStyle = "#fff";
      roundRect(-r, -r, r * 2, r * 2, 10); ctx.fill();
      ctx.strokeStyle = info.color; ctx.lineWidth = 4;
      roundRect(-r, -r, r * 2, r * 2, 10); ctx.stroke();
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.font = `900 ${r * 1.15}px system-ui, sans-serif`;
      ctx.fillStyle = info.color;
      ctx.fillText(info.icon, 0, 2);
      break;
    }
  }
  if (b.kind !== "power" && b.kind !== "spiky") {
    ctx.rotate(-a);
    ctx.fillStyle = "rgba(255,255,255,.45)";
    circle(-r * 0.35, -r * 0.35, r * 0.25);
  }
  ctx.restore();
}

function drawBin() {
  const top = WORLD_H - 20 - BIN_H;
  const x = binX, w = binW;
  // Find the closest falling ball for the eyes to watch
  let target: Ball | undefined, best = Infinity;
  for (const b of balls) {
    const d = WORLD_H - b.body.position.y;
    if (d > 0 && d < best && b.kind !== "spiky") { best = d; target = b; }
  }
  const look = target ? clamp((target.body.position.x - x) / 200, -1, 1) : 0;
  binLook += (look - binLook) * 0.2;

  ctx.save();
  // shadow
  ctx.fillStyle = "rgba(0,0,0,.25)";
  ctx.beginPath(); ctx.ellipse(x, WORLD_H - 12, w / 2, 8, 0, 0, Math.PI * 2); ctx.fill();
  // body
  const g = ctx.createLinearGradient(0, top, 0, top + BIN_H);
  g.addColorStop(0, powers.wide ? "#7ae582" : "#ff5f9e");
  g.addColorStop(1, powers.wide ? "#3fbf5a" : "#d63c7a");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(x - w / 2, top);
  ctx.lineTo(x + w / 2, top);
  ctx.lineTo(x + w / 2 - 14, top + BIN_H);
  ctx.lineTo(x - w / 2 + 14, top + BIN_H);
  ctx.closePath();
  ctx.fill();
  // stripes
  ctx.strokeStyle = "rgba(255,255,255,.18)";
  ctx.lineWidth = 4;
  for (let i = -2; i <= 2; i++) {
    const sx = x + i * (w / 6);
    ctx.beginPath(); ctx.moveTo(sx, top + 10); ctx.lineTo(sx + i * -2, top + BIN_H - 8); ctx.stroke();
  }
  // rim
  ctx.fillStyle = "#fff8ef";
  roundRect(x - w / 2 - 8, top - 8, w + 16, 14, 7);
  ctx.fill();
  // magnet glow
  if (powers.magnet) {
    ctx.strokeStyle = `rgba(255,95,158,${0.4 + Math.sin(performance.now() / 120) * 0.2})`;
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(x, top + 10, w * 0.8, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
  }
  // face
  const ey = top + 32, ex = w * 0.17;
  ctx.fillStyle = "#fff";
  circle(x - ex, ey, 11); circle(x + ex, ey, 11);
  ctx.fillStyle = "#1a1440";
  circle(x - ex + binLook * 4, ey + 2, 5.5); circle(x + ex + binLook * 4, ey + 2, 5.5);
  ctx.strokeStyle = "#1a1440"; ctx.lineWidth = 4; ctx.lineCap = "round";
  ctx.beginPath();
  if (binMood > 0.15) ctx.arc(x, top + 46, 12, 0.15 * Math.PI, 0.85 * Math.PI);
  else if (binMood < -0.15) ctx.arc(x, top + 62, 10, 1.2 * Math.PI, 1.8 * Math.PI);
  else { ctx.moveTo(x - 8, top + 54); ctx.lineTo(x + 8, top + 54); }
  ctx.stroke();
  ctx.restore();
}

function circle(x: number, y: number, r: number) {
  ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2); ctx.fill();
}

function roundRect(x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, v)); }
function fmtTime(s: number) { const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`; }

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function pointerTo(e: PointerEvent) {
  binTarget = (e.clientX - offX) / scale;
}
canvas.addEventListener("pointerdown", (e) => { pointerTo(e); canvas.setPointerCapture?.(e.pointerId); });
canvas.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || e.buttons || e.pressure > 0) pointerTo(e); });

function updateKeyDir() {
  keyDir = (keys.has("ArrowRight") || keys.has("d") || keys.has("D") ? 1 : 0) - (keys.has("ArrowLeft") || keys.has("a") || keys.has("A") ? 1 : 0);
}
window.addEventListener("keydown", (e) => {
  if (["ArrowLeft", "ArrowRight", "a", "d", "A", "D"].includes(e.key)) { keys.add(e.key); updateKeyDir(); e.preventDefault(); }
  if (e.key === "p" || e.key === "P" || e.key === "Escape") {
    if (state === "playing" || state === "countdown") pause();
    else if (state === "paused") resume();
  }
});
window.addEventListener("keyup", (e) => { keys.delete(e.key); updateKeyDir(); });

document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
window.addEventListener("blur", () => { keys.clear(); updateKeyDir(); pause(); });
window.addEventListener("resize", layout);

document.querySelectorAll<HTMLButtonElement>(".mode").forEach((b) =>
  b.addEventListener("click", () => { mode = b.dataset.mode as Mode; store.set("mode", mode); renderStart(); }),
);
$("btn-start").addEventListener("click", startGame);
$("btn-pause").addEventListener("click", pause);
$("btn-resume").addEventListener("click", resume);
$("btn-restart").addEventListener("click", startGame);
$("btn-end").addEventListener("click", () => endGame(mode === "kids" ? "Well played!" : "Game over"));
$("btn-pause-menu").addEventListener("click", goMenu);
$("btn-again").addEventListener("click", startGame);
$("btn-menu").addEventListener("click", goMenu);
ui.mute.addEventListener("click", () => { unlockAudio(); setMuted(!isMuted()); renderHud(); });

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------

function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}

layout();
goMenu();
requestAnimationFrame(frame);

// Handy for automated checks
(window as unknown as { __game: object }).__game = {
  get state() { return state; },
  get score() { return score; },
  get balls() { return balls.length; },
  start: startGame,
  end: () => endGame("Game over"),
  skipLevel() { levelT = LEVEL_SECS; },
  lowestX() {
    let best: Ball | undefined;
    for (const b of balls) if (b.kind !== "spiky" && (!best || b.body.position.y > best.body.position.y)) best = b;
    return best ? offX + best.body.position.x * scale : null;
  },
};
