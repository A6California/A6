/**
 * Quitting the Mac app: save first, then stop the runtime.
 *
 * A board saves to the folder a few seconds after the last change. The window
 * also sends a last save as it closes, but by then the runtime that would
 * write it has been stopped. So before the runtime stops, each open window is
 * asked to save its board now and to say when the runtime has confirmed it.
 * A window that does not answer in time does not hold up the quit.
 */

export const SAVE_BEFORE_QUIT_ASK = 'a6:save-before-quit'
export const SAVE_BEFORE_QUIT_DONE = 'a6:saved-before-quit'

/** How long a quit waits for the windows to save. */
export const SAVE_BEFORE_QUIT_MS = 3000

/** A window that can be asked: open, loaded and not crashed. */
function canAnswer(win) {
  const contents = win?.webContents
  if (!contents || win.isDestroyed?.() || contents.isDestroyed?.()) return false
  if (contents.isCrashed?.() || contents.isLoading?.()) return false
  return true
}

/**
 * Ask every open window to save its board, and wait until each has answered
 * or the time is up. Never throws. Resolves to how many were asked and how
 * many answered.
 */
export function saveWindowsBeforeQuit({
  windows = [],
  ipcMain,
  timeoutMs = SAVE_BEFORE_QUIT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const waiting = new Set(windows.filter(canAnswer).map((win) => win.webContents))
  const asked = waiting.size
  if (asked === 0 || !ipcMain) return Promise.resolve({ asked, saved: 0 })
  return new Promise((resolve) => {
    let timer = null
    let saved = 0
    const finish = () => {
      clearTimer(timer)
      ipcMain.removeListener(SAVE_BEFORE_QUIT_DONE, onDone)
      resolve({ asked, saved })
    }
    function onDone(event) {
      if (!waiting.delete(event?.sender)) return
      saved += 1
      if (waiting.size === 0) finish()
    }
    ipcMain.on(SAVE_BEFORE_QUIT_DONE, onDone)
    timer = setTimer(finish, timeoutMs)
    for (const contents of [...waiting]) {
      try {
        contents.send(SAVE_BEFORE_QUIT_ASK)
      } catch {
        waiting.delete(contents)
      }
    }
    if (waiting.size === 0) finish()
  })
}

/** The order of a quit: the windows save, then the runtime stops, whatever the windows did. */
export async function saveThenStopRuntime({ windows, ipcMain, stopRuntime, timeoutMs, setTimer, clearTimer } = {}) {
  try {
    return await saveWindowsBeforeQuit({ windows, ipcMain, timeoutMs, setTimer, clearTimer })
  } finally {
    await stopRuntime?.()
  }
}
