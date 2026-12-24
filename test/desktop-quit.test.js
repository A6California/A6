import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { SAVE_BEFORE_QUIT_ASK, SAVE_BEFORE_QUIT_DONE, saveThenStopRuntime, saveWindowsBeforeQuit } from '../src/desktop/quit.js'

/** A window that answers the save request the way the preload does, unless told not to. */
function fakeWindow(ipcMain, { answers = true, destroyed = false, crashed = false, loading = false, onAsk } = {}) {
  const webContents = {
    asked: 0,
    isDestroyed: () => destroyed,
    isCrashed: () => crashed,
    isLoading: () => loading,
    send(channel) {
      if (channel !== SAVE_BEFORE_QUIT_ASK) return
      webContents.asked += 1
      onAsk?.()
      if (answers) queueMicrotask(() => ipcMain.emit(SAVE_BEFORE_QUIT_DONE, { sender: webContents }))
    },
  }
  return { webContents, isDestroyed: () => destroyed }
}

/** A clock the test moves by hand, so no test waits for real time. */
function handClock() {
  const timers = new Set()
  return {
    setTimer: (fn) => { const timer = { fn }; timers.add(timer); return timer },
    clearTimer: (timer) => timers.delete(timer),
    runOut: () => { for (const timer of [...timers]) { timers.delete(timer); timer.fn() } },
    pending: () => timers.size,
  }
}

describe('quitting the Mac app saves the open board first', () => {
  it('stops the runtime only after the window says its board is saved', async () => {
    const ipcMain = new EventEmitter()
    const order = []
    const win = fakeWindow(ipcMain, { onAsk: () => order.push('window asked to save') })
    ipcMain.on(SAVE_BEFORE_QUIT_DONE, () => order.push('window saved'))

    const result = await saveThenStopRuntime({
      windows: [win],
      ipcMain,
      stopRuntime: async () => { order.push('runtime stopped') },
    })

    expect(order).toEqual(['window asked to save', 'window saved', 'runtime stopped'])
    expect(result).toEqual({ asked: 1, saved: 1 })
  })

  it('waits for every open window', async () => {
    const ipcMain = new EventEmitter()
    const first = fakeWindow(ipcMain)
    const second = fakeWindow(ipcMain)

    expect(await saveWindowsBeforeQuit({ windows: [first, second], ipcMain })).toEqual({ asked: 2, saved: 2 })
    expect(first.webContents.asked).toBe(1)
    expect(second.webContents.asked).toBe(1)
  })

  it('a window that never answers does not hold up the quit past the time limit', async () => {
    const ipcMain = new EventEmitter()
    const clock = handClock()
    const stuck = fakeWindow(ipcMain, { answers: false })
    let stopped = false

    const quitting = saveThenStopRuntime({ windows: [stuck], ipcMain, stopRuntime: async () => { stopped = true }, ...clock })
    await Promise.resolve()
    expect(stopped).toBe(false)

    clock.runOut()
    expect(await quitting).toEqual({ asked: 1, saved: 0 })
    expect(stopped).toBe(true)
  })

  it('does not ask a window that is gone, crashed or still loading', async () => {
    const ipcMain = new EventEmitter()
    const gone = fakeWindow(ipcMain, { destroyed: true })
    const crashed = fakeWindow(ipcMain, { crashed: true })
    const loading = fakeWindow(ipcMain, { loading: true })

    expect(await saveWindowsBeforeQuit({ windows: [gone, crashed, loading], ipcMain })).toEqual({ asked: 0, saved: 0 })
    expect(gone.webContents.asked + crashed.webContents.asked + loading.webContents.asked).toBe(0)
  })

  it('with no window open, the runtime stops straight away', async () => {
    let stopped = false
    const result = await saveThenStopRuntime({ windows: [], ipcMain: new EventEmitter(), stopRuntime: async () => { stopped = true } })
    expect(result).toEqual({ asked: 0, saved: 0 })
    expect(stopped).toBe(true)
  })

  it('an answer from some other page does not count as the window having saved', async () => {
    const ipcMain = new EventEmitter()
    const clock = handClock()
    const win = fakeWindow(ipcMain, { answers: false })

    const saving = saveWindowsBeforeQuit({ windows: [win], ipcMain, ...clock })
    ipcMain.emit(SAVE_BEFORE_QUIT_DONE, { sender: { not: 'the window' } })
    await Promise.resolve()
    expect(clock.pending()).toBe(1)

    clock.runOut()
    expect(await saving).toEqual({ asked: 1, saved: 0 })
  })

  it('a window that cannot be reached is not waited for', async () => {
    const ipcMain = new EventEmitter()
    const win = fakeWindow(ipcMain)
    win.webContents.send = () => { throw new Error('Object has been destroyed') }

    expect(await saveWindowsBeforeQuit({ windows: [win], ipcMain })).toEqual({ asked: 1, saved: 0 })
  })

  it('leaves no listener or timer behind', async () => {
    const ipcMain = new EventEmitter()
    const clock = handClock()
    await saveWindowsBeforeQuit({ windows: [fakeWindow(ipcMain)], ipcMain, ...clock })
    expect(ipcMain.listenerCount(SAVE_BEFORE_QUIT_DONE)).toBe(0)
    expect(clock.pending()).toBe(0)
  })

  it('the runtime still stops when asking the windows goes wrong', async () => {
    let stopped = false
    const ipcMain = { on: () => { throw new Error('ipc is gone') }, removeListener: () => {} }
    await expect(saveThenStopRuntime({
      windows: [fakeWindow(new EventEmitter())],
      ipcMain,
      stopRuntime: async () => { stopped = true },
    })).rejects.toThrow('ipc is gone')
    expect(stopped).toBe(true)
  })
})
