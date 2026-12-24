import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { HEIGHT, MAX_HP, WIDTH, aim, createGame, emAim, fire, step, tankY } from '../../shared/emTanks.js'
import './em-play.css'

// Canvas pixels can't read CSS variables cheaply each frame; these mirror
// src/styles/tokens.css (paper, ink, yellow, orange).
const COLORS = {
  sky: '#fdfcfb',
  ground: '#2a2929',
  you: '#edc03d',
  em: '#df5003',
  shell: '#1a1a1a',
  trail: '#767676',
  blast: '#f6d45a',
}

function drawTank(ctx, game, tank, color) {
  const x = Math.round(tank.x)
  const y = tankY(game, tank)
  ctx.fillStyle = color
  ctx.fillRect(x - 3, y - 3, 7, 3)
  ctx.fillRect(x - 1, y - 5, 3, 2)
  const rad = (tank.angle * Math.PI) / 180
  for (let i = 1; i <= 4; i++) ctx.fillRect(Math.round(x + Math.cos(rad) * i), Math.round(y - 5 - Math.sin(rad) * i), 1, 1)
}

function draw(ctx, game) {
  ctx.fillStyle = COLORS.sky
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  ctx.fillStyle = COLORS.ground
  game.ground.forEach((top, x) => ctx.fillRect(x, top, 1, HEIGHT - top))
  if (game.tanks[0].hp > 0) drawTank(ctx, game, game.tanks[0], COLORS.you)
  if (game.tanks[1].hp > 0) drawTank(ctx, game, game.tanks[1], COLORS.em)
  if (game.shell) {
    ctx.fillStyle = COLORS.trail
    for (const [tx, ty] of game.shell.trail) if (tx != null) ctx.fillRect(Math.round(tx), Math.round(ty), 1, 1)
    ctx.fillStyle = COLORS.shell
    ctx.fillRect(Math.round(game.shell.x) - 1, Math.round(game.shell.y) - 1, 2, 2)
  }
  if (game.blast && game.blast.age < 10) {
    const r = 2 + game.blast.age
    ctx.fillStyle = COLORS.blast
    for (let dx = -r; dx <= r; dx++) {
      const dy = Math.round(Math.sqrt(r * r - dx * dx))
      ctx.fillRect(Math.round(game.blast.x) + dx, Math.round(game.blast.y) - dy, 1, dy * 2 + 1)
    }
  }
}

function hearts(hp) {
  return '♥'.repeat(hp) + '♡'.repeat(MAX_HP - hp)
}

function windLabel(wind) {
  if (!wind) return 'calm'
  return `${wind < 0 ? '←' : '→'} ${Math.abs(wind)}`
}

function maybeFireEm(g, now, emWaitUntil) {
  if (g.turn !== 1 || g.shell || g.winner != null) return emWaitUntil
  if (!emWaitUntil) return now + 700
  if (now < emWaitUntil) return emWaitUntil
  const shot = emAim(g)
  g.tanks[1].angle = shot.angle
  g.tanks[1].power = shot.power
  fire(g)
  return 0
}

function gameStatusText(game) {
  if (game.winner === 0) return 'You win. Nice shooting.'
  if (game.winner === 1) return 'Em wins this one.'
  if (game.winner === -1) return 'Both down. A draw.'
  if (game.shell) return game.turn === 0 ? 'Shell away…' : 'Em fires…'
  return game.turn === 0 ? 'Your shot' : 'Em is aiming…'
}

/**
 * A pixel tank game inside Em's panel. Opened by typing `/play`. Runs only in
 * the browser; nothing is sent to the model or written to the vault.
 */
export function EmTanks({ onClose }) {
  const containerRef = useRef(null)
  const canvasRef = useRef(null)
  const gameRef = useRef(null)
  const [gameId, setGameId] = useState(0)
  const [, setTick] = useState(0)
  const refresh = useCallback(() => setTick((n) => n + 1), [])
  if (!gameRef.current) gameRef.current = createGame()
  const game = gameRef.current

  // After the composer's own send settles, so the arrows steer the tank.
  useEffect(() => {
    const id = setTimeout(() => canvasRef.current?.focus(), 0)
    return () => clearTimeout(id)
  }, [])

  useEffect(() => {
    let frame = 0
    let emWaitUntil = 0
    const loop = (now) => {
      const g = gameRef.current
      const wasFlying = Boolean(g.shell)
      const turnBefore = g.turn
      const winnerBefore = g.winner
      if (g.shell) step(g)
      if (g.blast) g.blast.age += 1
      emWaitUntil = maybeFireEm(g, now, emWaitUntil)
      const ctx = canvasRef.current?.getContext('2d')
      if (ctx) draw(ctx, g)
      if (wasFlying !== Boolean(g.shell) || turnBefore !== g.turn || winnerBefore !== g.winner) refresh()
      if (g.winner != null) {
        frame = 0
        return
      }
      frame = requestAnimationFrame(loop)
    }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [gameId, refresh])

  const yourTurn = game.turn === 0 && !game.shell && game.winner == null
  const nudge = (change) => { if (yourTurn) { aim(game, change); refresh() } }
  const shoot = () => {
    if (!yourTurn) return
    fire(game)
    containerRef.current?.focus({ preventScroll: true })
    refresh()
  }
  const restart = () => {
    gameRef.current = createGame()
    setGameId((n) => n + 1)
    containerRef.current?.focus({ preventScroll: true })
    refresh()
  }

  function onKeyDown(event) {
    if ((event.key === ' ' || event.key === 'Enter') && event.target?.closest?.('button')) return
    const keys = {
      ArrowLeft: () => nudge({ angle: event.shiftKey ? 10 : 2 }),
      ArrowRight: () => nudge({ angle: event.shiftKey ? -10 : -2 }),
      ArrowUp: () => nudge({ power: event.shiftKey ? 10 : 2 }),
      ArrowDown: () => nudge({ power: event.shiftKey ? -10 : -2 }),
      ' ': () => (game.winner != null ? restart() : shoot()),
      Enter: () => (game.winner != null ? restart() : shoot()),
      Escape: onClose,
    }
    const run = keys[event.key]
    if (!run) return
    event.preventDefault()
    event.stopPropagation()
    run()
  }

  const you = game.tanks[0]
  const status = gameStatusText(game)

  return (
    <section
      ref={containerRef}
      tabIndex={-1}
      style={{ outline: 'none' }}
      onKeyDown={onKeyDown}
      className="em-play"
      data-testid="em-play"
      aria-label="Tanks, a quick game with Em"
    >
      <header className="em-play__header">
        <span className="em-play__title">Tanks</span>
        <span className="em-play__score" data-testid="em-play-score">
          <span className="em-play__you">You {hearts(you.hp)}</span>
          <span className="em-play__em">Em {hearts(game.tanks[1].hp)}</span>
        </span>
        <button type="button" className="em-play__close" onClick={onClose} aria-label="Close game" data-testid="em-play-close">
          <X size={13} strokeWidth={2} />
        </button>
      </header>
      <canvas
        ref={canvasRef}
        className="em-play__screen"
        width={WIDTH}
        height={HEIGHT}
        tabIndex={0}
        aria-label="Game field. Arrows aim, space fires."
        data-testid="em-play-screen"
      />
      <div className="em-play__hud">
        <span data-testid="em-play-status">{status}</span>
        <span>Wind {windLabel(game.wind)}</span>
      </div>
      <div className="em-play__controls">
        {game.winner != null ? (
          <button type="button" className="em-play__fire" onClick={restart} data-testid="em-play-again">Play again</button>
        ) : (
          <>
            <button type="button" onClick={() => nudge({ angle: 5 })} disabled={!yourTurn} aria-label="Aim higher left">↖</button>
            <span className="em-play__readout">{Math.round(you.angle)}°</span>
            <button type="button" onClick={() => nudge({ angle: -5 })} disabled={!yourTurn} aria-label="Aim right">↗</button>
            <button type="button" onClick={() => nudge({ power: -5 })} disabled={!yourTurn} aria-label="Less power">−</button>
            <span className="em-play__readout">{you.power}</span>
            <button type="button" onClick={() => nudge({ power: 5 })} disabled={!yourTurn} aria-label="More power">+</button>
            <button type="button" className="em-play__fire" onClick={shoot} disabled={!yourTurn} data-testid="em-play-fire">Fire</button>
          </>
        )}
      </div>
      <p className="em-play__hint">Arrows aim · Shift for big steps · Space fires · Esc closes</p>
    </section>
  )
}
