import { describe, expect, it } from 'vitest'
import { BLAST_RADIUS, HEIGHT, MAX_HP, WIDTH, aim, createGame, dig, emAim, fire, landingX, step } from './emTanks.js'

function flyOut(game) {
  for (let t = 0; t < 2000 && game.shell; t++) step(game)
  return game
}

describe('Em tanks', () => {
  it('starts with you on the left, Em on the right, your turn', () => {
    const game = createGame(7)
    expect(game.ground).toHaveLength(WIDTH)
    expect(game.tanks[0].x).toBeLessThan(game.tanks[1].x)
    expect(game.tanks.every((t) => t.hp === MAX_HP)).toBe(true)
    expect(game.turn).toBe(0)
  })

  it('is the same game for the same seed', () => {
    expect(createGame(3).ground).toEqual(createGame(3).ground)
  })

  it('keeps angle and power in range', () => {
    const game = createGame(1)
    aim(game, { angle: 999, power: -999 })
    expect(game.tanks[0].angle).toBe(180)
    expect(game.tanks[0].power).toBe(10)
  })

  it('a shot lands and hands the turn to Em', () => {
    const game = createGame(2)
    fire(game)
    expect(game.shell).not.toBeNull()
    flyOut(game)
    expect(game.shell).toBeNull()
    expect(game.turn).toBe(1)
  })

  it('a crater lowers the ground and never digs through the floor', () => {
    const ground = new Array(WIDTH).fill(60)
    dig(ground, 80, 60)
    expect(ground[80]).toBe(60 + BLAST_RADIUS)
    expect(ground[80 - BLAST_RADIUS - 1]).toBe(60)
    dig(ground, 80, HEIGHT)
    expect(Math.max(...ground)).toBeLessThanOrEqual(HEIGHT - 2)
  })

  it('a direct hit costs a life, and three wins', () => {
    const game = createGame(5)
    game.wind = 0
    game.turn = 1
    for (let i = 0; i < MAX_HP; i++) {
      game.turn = 1
      game.shell = { x: game.tanks[0].x, y: game.ground[game.tanks[0].x] - 6, vx: 0, vy: 1, trail: new Array(8) }
      flyOut(game)
    }
    expect(game.tanks[0].hp).toBe(0)
    expect(game.winner).toBe(1)
    fire(game)
    expect(game.shell).toBeNull()
  })

  it('Em aims at you, not at random', () => {
    const game = createGame(11)
    game.turn = 1
    game.emShots = 5 // sharp by now
    const shot = emAim(game)
    expect(Math.abs(landingX(game, shot.angle, shot.power) - game.tanks[0].x)).toBeLessThan(20)
  })
})
