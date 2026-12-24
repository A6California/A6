import { afterEach, describe, expect, it } from 'vitest'
import { registerBoardSaver, resetBoardSaversForTest, saveOpenBoardsNow } from '../src/services/saveBeforeQuit.js'

afterEach(() => {
  resetBoardSaversForTest()
  delete globalThis.window
})

/** Stands in for the Mac app: it keeps what the window registers, and can ask it to save. */
function macApp() {
  const asked = []
  globalThis.window = { a6Desktop: { onSaveBeforeQuit: (save) => { asked.push(save) } } }
  return { askToSave: () => asked[0](), timesRegistered: () => asked.length }
}

describe('an open board saves when the Mac app asks before quitting', () => {
  it('the answer waits until the board has been saved', async () => {
    const app = macApp()
    let saved = false
    let finishSave
    registerBoardSaver(() => new Promise((resolve) => { finishSave = () => { saved = true; resolve() } }))

    let answered = false
    const answer = app.askToSave().then(() => { answered = true })
    await Promise.resolve()
    expect(answered).toBe(false)

    finishSave()
    await answer
    expect(saved).toBe(true)
    expect(answered).toBe(true)
  })

  it('a board that has closed is not saved again', async () => {
    const app = macApp()
    let saves = 0
    const closeBoard = registerBoardSaver(() => { saves += 1 })
    closeBoard()

    await app.askToSave()
    expect(saves).toBe(0)
  })

  it('one board failing to save does not stop the answer or the other boards', async () => {
    const app = macApp()
    let otherSaved = false
    registerBoardSaver(() => Promise.reject(new Error('runtime is down')))
    registerBoardSaver(() => { throw new Error('broken board') })
    registerBoardSaver(async () => { otherSaved = true })

    await expect(app.askToSave()).resolves.toBeUndefined()
    expect(otherSaved).toBe(true)
  })

  it('a board with nothing to save answers at once', async () => {
    const app = macApp()
    registerBoardSaver(() => null)
    await expect(app.askToSave()).resolves.toBeUndefined()
  })

  it('the window listens to the Mac app once, however many boards open', () => {
    const app = macApp()
    registerBoardSaver(() => null)
    registerBoardSaver(() => null)
    expect(app.timesRegistered()).toBe(1)
  })

  it('in a browser, with no Mac app, registering a board does nothing and does not fail', async () => {
    globalThis.window = {}
    const closeBoard = registerBoardSaver(() => null)
    await expect(saveOpenBoardsNow()).resolves.toBeUndefined()
    closeBoard()
  })
})
