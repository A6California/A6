const { contextBridge, ipcRenderer } = require('electron')

// Fixed capabilities only: no renderer-supplied paths or generic IPC access.
// Quit: the app asks this window to save its open board and waits for the
// answer. The answer is always sent, so a page with no board cannot hold up
// the quit.
const quitSavers = new Set()
ipcRenderer.on('a6:save-before-quit', async () => {
  try {
    await Promise.all([...quitSavers].map((save) => save()))
  } catch {
    // A failed save must not stop the answer.
  } finally {
    ipcRenderer.send('a6:saved-before-quit')
  }
})

contextBridge.exposeInMainWorld('a6Desktop', {
  onSaveBeforeQuit: (save) => {
    if (typeof save !== 'function') return () => {}
    quitSavers.add(save)
    return () => quitSavers.delete(save)
  },
  onFullScreenChange: (callback) => {
    let active = true
    let receivedEvent = false
    const listener = (_event, fullScreen) => {
      receivedEvent = true
      if (active) callback(Boolean(fullScreen))
    }
    ipcRenderer.on('a6:full-screen-changed', listener)
    ipcRenderer.invoke('a6:get-full-screen').then((fullScreen) => {
      if (active && !receivedEvent) callback(Boolean(fullScreen))
    }).catch(() => {})
    return () => {
      active = false
      ipcRenderer.removeListener('a6:full-screen-changed', listener)
    }
  },
  openVault: () => ipcRenderer.invoke('a6:open-vault'),
  openSkillsFolder: () => ipcRenderer.invoke('a6:open-skills-folder'),
  openSkillFile: (slug) => ipcRenderer.invoke('a6:open-skill-file', String(slug || '')),
  // A notification click asks the window to open a board. The route is checked
  // again in the window before it navigates.
  onOpenRoute: (callback) => {
    const listener = (_event, route) => {
      if (typeof route === 'string') callback(route)
    }
    ipcRenderer.on('a6:open-route', listener)
    return () => ipcRenderer.removeListener('a6:open-route', listener)
  },
  onOpenSettings: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('a6:open-settings', listener)
    return () => ipcRenderer.removeListener('a6:open-settings', listener)
  },
})
