/**
 * Boards that are open register a way to save themselves now. When the Mac
 * app is about to quit it asks the window to save, and the window answers
 * once every open board has been written to the folder (src/desktop/quit.js).
 * In a browser nothing asks, so this does nothing there.
 */

const savers = new Set()
let listening = false

/** Save every open board now. Resolves when each save has finished, or failed. */
export async function saveOpenBoardsNow() {
  await Promise.allSettled([...savers].map((save) => {
    try {
      return Promise.resolve(save())
    } catch (error) {
      return Promise.reject(error)
    }
  }))
}

function listenForQuit() {
  if (listening || typeof window === 'undefined') return
  const ask = window.a6Desktop?.onSaveBeforeQuit
  if (typeof ask !== 'function') return
  listening = true
  ask(saveOpenBoardsNow)
}

/**
 * Register how an open board saves itself now. `save` returns a promise that
 * settles when the folder has the board (or nothing, when there is nothing to
 * save). Returns the function that takes the registration back.
 */
export function registerBoardSaver(save) {
  savers.add(save)
  listenForQuit()
  return () => savers.delete(save)
}

/** For tests: forget every registered board and the quit listener. */
export function resetBoardSaversForTest() {
  savers.clear()
  listening = false
}
