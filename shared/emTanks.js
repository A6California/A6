/**
 * Tanks: a tiny turn-based artillery game Em offers in the chat when you want
 * a break (`/play`). You (left) and Em (right) take turns lobbing shells over
 * hilly ground. Shots dig craters. Three hits wins.
 *
 * Pure state and physics, no DOM: the panel draws it (src/components/EmTanks.jsx).
 * Nothing here talks to the model or the vault.
 */

export const WIDTH = 160
export const HEIGHT = 96
export const MAX_HP = 3
export const BLAST_RADIUS = 7
const GRAVITY = 0.06
const WIND_PUSH = 0.004
const SUBSTEPS = 4
const TANK_HIT = 3

/** Small seeded random source, so tests and replays are repeatable. */
export function makeRng(seed = 1) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Rolling hills: a few summed sine waves. `ground[x]` is the top row of dirt. */
export function makeGround(rng, width = WIDTH, height = HEIGHT) {
  const waves = [0, 1, 2].map((i) => ({
    amp: (6 + rng() * 8) / (i + 1),
    freq: (1 + rng() * 2) * (i + 1),
    phase: rng() * Math.PI * 2,
  }))
  const base = height * 0.62
  const ground = new Array(width)
  for (let x = 0; x < width; x++) {
    let y = base
    for (const w of waves) y += w.amp * Math.sin((x / width) * Math.PI * w.freq + w.phase)
    ground[x] = Math.round(Math.min(height - 8, Math.max(height * 0.3, y)))
  }
  return ground
}

function rollWind(rng) {
  return Math.round((rng() * 2 - 1) * 8)
}

export function createGame(seed = Date.now()) {
  const rng = makeRng(seed)
  const ground = makeGround(rng)
  const you = Math.round(WIDTH * (0.1 + rng() * 0.1))
  const em = Math.round(WIDTH * (0.8 + rng() * 0.1))
  // Flatten a pad under each tank so nobody starts on a cliff.
  for (const x of [you, em]) {
    const y = ground[x]
    for (let dx = -3; dx <= 3; dx++) if (ground[x + dx] != null) ground[x + dx] = y
  }
  return {
    rng,
    ground,
    tanks: [
      { name: 'You', x: you, hp: MAX_HP, angle: 45, power: 55 },
      { name: 'Em', x: em, hp: MAX_HP, angle: 135, power: 55 },
    ],
    turn: 0,
    wind: rollWind(rng),
    shell: null,
    blast: null,
    winner: null,
    emShots: 0,
  }
}

export function tankY(game, tank) {
  return game.ground[clampX(tank.x)]
}

function clampX(x) {
  return Math.max(0, Math.min(WIDTH - 1, Math.round(x)))
}

export function aim(game, { angle = 0, power = 0 }) {
  const tank = game.tanks[game.turn]
  if (game.shell || game.winner != null) return game
  tank.angle = Math.max(0, Math.min(180, tank.angle + angle))
  tank.power = Math.max(10, Math.min(100, tank.power + power))
  return game
}

function launch(tank, y) {
  const rad = (tank.angle * Math.PI) / 180
  const speed = tank.power / 25
  return { x: tank.x, y: y - 3, vx: Math.cos(rad) * speed, vy: -Math.sin(rad) * speed, trail: [] }
}

export function fire(game) {
  if (game.shell || game.winner != null) return game
  const tank = game.tanks[game.turn]
  game.shell = launch(tank, tankY(game, tank))
  game.blast = null
  return game
}

/**
 * Move a shell one tick. Returns `{ x, y }` where it landed, `'away'` if it
 * left the field, or `null` while it is still flying.
 */
function moveShell(shell, game, shooter) {
  for (let i = 0; i < SUBSTEPS; i++) {
    shell.vx += (game.wind * WIND_PUSH) / SUBSTEPS
    shell.vy += GRAVITY / SUBSTEPS
    shell.x += shell.vx / SUBSTEPS
    shell.y += shell.vy / SUBSTEPS
    if (shell.x < 0 || shell.x >= WIDTH || shell.y >= HEIGHT) return 'away'
    if (shell.y >= game.ground[clampX(shell.x)]) return { x: shell.x, y: shell.y }
    for (const tank of game.tanks) {
      if (tank === shooter && shell.trail.length < 8) continue
      const ty = tankY(game, tank) - 2
      if (Math.abs(shell.x - tank.x) <= TANK_HIT && Math.abs(shell.y - ty) <= TANK_HIT) return { x: shell.x, y: shell.y }
    }
  }
  shell.trail.push([shell.x, shell.y])
  if (shell.trail.length > 24) shell.trail.shift()
  return null
}

export function dig(ground, cx, cy, r = BLAST_RADIUS) {
  for (let dx = -r; dx <= r; dx++) {
    const x = Math.round(cx) + dx
    if (x < 0 || x >= ground.length) continue
    const dy = Math.sqrt(r * r - dx * dx)
    if (cy - dy <= ground[x]) ground[x] = Math.min(HEIGHT - 2, Math.max(ground[x], Math.round(cy + dy)))
  }
  return ground
}

/** Advance the flying shell. Ends the turn when it lands. */
export function step(game) {
  if (!game.shell) return game
  const shooter = game.tanks[game.turn]
  const landed = moveShell(game.shell, game, shooter)
  if (!landed) return game
  game.shell = null
  if (landed !== 'away') {
    game.blast = { x: landed.x, y: landed.y, age: 0 }
    for (const tank of game.tanks) {
      const d = Math.hypot(tank.x - landed.x, tankY(game, tank) - 2 - landed.y)
      if (d <= BLAST_RADIUS) tank.hp = Math.max(0, tank.hp - 1)
    }
    dig(game.ground, landed.x, landed.y)
  }
  if (game.turn === 1) game.emShots += 1
  const alive = game.tanks.map((t) => t.hp > 0)
  if (!alive[0] || !alive[1]) {
    game.winner = alive[0] ? 0 : alive[1] ? 1 : -1
    return game
  }
  game.turn = 1 - game.turn
  game.wind = rollWind(game.rng)
  return game
}

/** Where a shot would land, ignoring tanks. Used for Em's aim. */
export function landingX(game, angle, power) {
  const tank = game.tanks[game.turn]
  const shell = launch({ ...tank, angle, power }, tankY(game, tank))
  shell.trail = new Array(8)
  const ghost = { ...game, tanks: [] }
  for (let t = 0; t < 600; t++) {
    const hit = moveShell(shell, ghost, null)
    if (hit === 'away') return shell.x < 0 ? -Infinity : Infinity
    if (hit) return hit.x
  }
  return Infinity
}

/**
 * Em's aim: search for the shot that lands nearest you, then wobble the power.
 * The wobble shrinks each shot, so Em starts sloppy and gets sharper.
 */
export function emAim(game) {
  const target = game.tanks[0].x
  let best = { angle: 135, power: 55, miss: Infinity }
  for (let angle = 100; angle <= 170; angle += 5) {
    for (let power = 20; power <= 100; power += 2) {
      const miss = Math.abs(landingX(game, angle, power) - target)
      if (miss < best.miss) best = { angle, power, miss }
    }
  }
  const wobble = Math.max(1, 10 - game.emShots * 3)
  const power = Math.round(best.power + (game.rng() * 2 - 1) * wobble)
  return { angle: best.angle, power: Math.max(10, Math.min(100, power)) }
}
