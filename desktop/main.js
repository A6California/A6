import { mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, Menu, Notification, dialog, ipcMain, session, shell, systemPreferences } from 'electron'
import { initVault } from '../src/commands/init.js'
import { vaultPaths } from '../src/lib/paths.js'
import { resolveVaultSkillPath } from '../src/vault/skills.js'
import { seedWelcomeBoard } from '../src/vault/welcome-board.js'
import { captureNativeWindow, resolveScreenshotPath } from '../src/desktop/native-screenshot.js'
import { desktopJobNotification, watchRuntimeEvents } from '../src/desktop/job-notify.js'
import { connectDesktopRuntime, resolveDesktopVault } from '../src/desktop/runtime.js'
import { saveThenStopRuntime } from '../src/desktop/quit.js'
import { ignoreBrokenPipe } from '../src/desktop/stdio.js'
import { desktopWindowOptions } from '../src/desktop/window-options.js'
import { installPermissionHandlers } from '../src/desktop/permissions.js'
import { guardWindowNavigation } from '../src/desktop/navigation.js'
import { editMenuTemplate, textContextMenuTemplate } from '../src/desktop/text-menus.js'
import {
  appBundlePath,
  applyCheckoutUpdate,
  bundleBlocker,
  checkCheckoutUpdate,
  checkForAppUpdate,
  downloadUpdate,
  stageAndSwap,
} from '../src/desktop/updates.js'
import { installProcessCapture, recordError } from '../src/lib/error-journal.js'
import { packageInfo } from '../src/lib/package-info.js'
import { startServer } from '../src/runtime/serve.js'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const { version } = packageInfo()
const updateRepo = process.env.A6_UPDATE_REPO || packageInfo().updateRepo

ignoreBrokenPipe(process.stdout)
ignoreBrokenPipe(process.stderr)

let mainWindow = null
let runtime = null
let stopping = false
let stopWatchingJobs = null
let checkingForUpdates = false

function liveMainWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

async function openVaultPath(vaultRoot) {
  if (!vaultRoot) return
  try {
    const error = await shell.openPath(vaultRoot)
    if (error) console.warn(`A6 could not open vault folder: ${error}`)
  } catch (error) {
    console.warn(`A6 could not open vault folder: ${error?.message || error}`)
  }
}

function nodeExecutable(env = process.env) {
  return env.npm_node_execpath || env.A6_NODE || 'node'
}

function spawnServe({ vaultRoot, env }) {
  const child = spawn(nodeExecutable(env), [path.join(packageRoot, 'bin/a6.js'), 'serve', '--vault', vaultRoot], {
    cwd: packageRoot,
    env: { ...env, A6_NO_BROWSER: '1' },
    stdio: 'inherit',
  })
  let closed = false
  return {
    close: async () => {
      if (closed) return
      closed = true
      if (!child.killed) child.kill('SIGTERM')
    },
  }
}

function packagedStaticRoot() {
  return path.join(app.getAppPath(), 'dist')
}

function buildMenu() {
  const isMac = process.platform === 'darwin'
  const vaultRoot = runtime?.vaultRoot
  const template = [
    ...(isMac
      ? [{
        label: app.name,
        submenu: [
          { role: 'about' },
          { label: 'Check for Updates…', click: () => { checkForUpdates() } },
          { type: 'separator' },
          {
            label: 'Settings…',
            accelerator: 'CommandOrControl+,',
            click: () => liveMainWindow()?.webContents.send('a6:open-settings'),
          },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: process.platform === 'darwin' ? 'Open Vault in Finder' : 'Open Vault Folder',
          click: () => { void openVaultPath(vaultRoot) },
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    editMenuTemplate({ isMac, sendAction: (action) => Menu.sendActionToFirstResponder(action) }),
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function updateDialog(options) {
  const win = liveMainWindow()
  const opts = { title: 'A6 updates', buttons: ['OK'], ...options }
  return win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)
}

function attachedNote() {
  return runtime?.mode === 'attach'
    ? '\n\nThis window is using an A6 server that was already running (usually `a6 serve` in Terminal). Restart that server too, or the board keeps the old version.'
    : ''
}

function shortNotes(text, max = 600) {
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

/** Packaged A6.app: newest GitHub Release → download → swap after quit → reopen. */
async function updatePackagedApp() {
  if (process.platform !== 'darwin') {
    await updateDialog({ message: 'Updates from the menu work on the Mac app only.' })
    return
  }
  const token = process.env.A6_UPDATE_TOKEN || ''
  const found = await checkForAppUpdate({ currentVersion: version, repo: updateRepo, token })
  if (found.kind === 'up-to-date') {
    await updateDialog({ message: 'A6 is up to date.', detail: `You have version ${version}, the newest one.` })
    return
  }
  if (found.kind === 'none') {
    await updateDialog({ message: 'No update to install.', detail: `${found.reason}\n\nYou have version ${version}.` })
    return
  }
  const bundlePath = await replaceableBundle(`A6 ${found.version} is available.`)
  if (!bundlePath) return
  const sizeMb = found.zip.size ? ` (${Math.round(found.zip.size / 1e6)} MB)` : ''
  const ask = await updateDialog({
    message: `A6 ${found.version} is available.`,
    detail: [
      `You have ${version}. A6 will download the new version${sizeMb}, close, and open again.`,
      'Your boards, vault and keys are not touched.',
      shortNotes(found.notes),
    ].filter(Boolean).join('\n\n') + attachedNote(),
    buttons: ['Update and Restart', 'Later'],
    defaultId: 0,
    cancelId: 1,
  })
  if (ask.response !== 0) return
  await installAndQuit(bundlePath, (onProgress) => downloadUpdate(found, {
    dir: path.join(app.getPath('temp'), `a6-update-${found.version}`),
    token,
    onProgress,
  }))
}

/** The running A6.app when it can be swapped in place; otherwise explains why and returns ''. */
async function replaceableBundle(message) {
  if (!app.isPackaged || process.platform !== 'darwin') {
    await updateDialog({ message: 'This works in the Mac app (A6.app) only.' })
    return ''
  }
  const bundlePath = appBundlePath(app.getPath('exe'))
  const blocker = await bundleBlocker(bundlePath)
  if (blocker) {
    await updateDialog({ type: 'warning', message, detail: blocker })
    return ''
  }
  return bundlePath
}

function setWindowProgress(fraction) {
  try {
    liveMainWindow()?.setProgressBar(fraction)
  } catch {
    // Window closed mid-update; never block staging or app.quit().
  }
}

/** Download (showing progress on the Dock icon), swap the app after A6 quits, and quit. */
async function installAndQuit(bundlePath, download) {
  try {
    const { zipPath } = await download((fraction) => setWindowProgress(fraction))
    setWindowProgress(-1)
    await stageAndSwap({
      zipPath,
      bundlePath,
      pid: process.pid,
      spawnDetached: (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(),
    })
  } finally {
    setWindowProgress(-1)
  }
  app.quit()
}

/**
 * Since Electron 42 macOS shows a notification only for a code-signed app; for
 * any other it emits `failed`. Say so in the log, so a missing notification on
 * a test build has a reason next to it.
 */
function showNotification(notification) {
  notification.on('failed', (_event, error) => console.warn(`A6 could not show a notification: ${error || 'macOS refused it'}`))
  notification.show()
}

function notify(title, body) {
  if (Notification.isSupported()) showNotification(new Notification({ title, body }))
}

/** Checkout (`npm run desktop`): git pull on main, npm install, relaunch. */
async function updateCheckout() {
  const found = await checkCheckoutUpdate({ root: packageRoot })
  if (found.kind === 'up-to-date') {
    await updateDialog({ message: 'A6 is up to date.', detail: 'This folder already has the latest main from GitHub.' })
    return
  }
  if (found.kind === 'not-main') {
    await updateDialog({
      message: 'This folder is on another branch.',
      detail: `You are on "${found.branch}". Updates come from main. Switch to main (git checkout main), then check again.`,
    })
    return
  }
  if (found.kind === 'diverged') {
    await updateDialog({
      type: 'warning',
      message: 'This folder has its own commits.',
      detail: `main here has ${found.ahead} commit(s) that are not on GitHub, and GitHub has ${found.behind} new one(s). A6 will not merge these for you.`,
    })
    return
  }
  if (found.kind === 'dirty') {
    await updateDialog({
      type: 'warning',
      message: `${found.behind} update(s) are waiting, but this folder has unsaved code edits.`,
      detail: `A6 will not touch them. Edited files:\n${found.files.slice(0, 8).join('\n')}\n\nCommit or stash them (git stash -u), then check again.`,
    })
    return
  }
  const ask = await updateDialog({
    message: `${found.behind} update(s) are ready from GitHub.`,
    detail: [
      'A6 will pull main, run npm install, and restart. Your boards, vault and keys are not touched.',
      found.summary.map((line) => `• ${line}`).join('\n'),
    ].filter(Boolean).join('\n\n') + attachedNote(),
    buttons: ['Update and Restart', 'Later'],
    defaultId: 0,
    cancelId: 1,
  })
  if (ask.response !== 0) return
  await applyCheckoutUpdate({ root: packageRoot })
  app.relaunch()
  app.quit()
}

/** One update task at a time; any failure becomes a dialog. */
async function runUpdateTask(task, { message = 'A6 could not finish that.', retry = 'try again' } = {}) {
  if (checkingForUpdates) return
  checkingForUpdates = true
  try {
    await task()
  } catch (error) {
    await updateDialog({
      type: 'error',
      message,
      detail: `${error.message || error}\n\nCheck your internet connection, then ${retry}.`,
    })
  } finally {
    checkingForUpdates = false
  }
}

function checkForUpdates() {
  return runUpdateTask(app.isPackaged ? updatePackagedApp : updateCheckout, {
    message: 'A6 could not update.',
    retry: 'try A6 → Check for Updates… again',
  })
}

async function maybeWriteNativeScreenshot(win) {
  const dest = resolveScreenshotPath(process.env, packageRoot)
  if (!dest) return
  await new Promise((resolve) => setTimeout(resolve, 900))
  try {
    const result = await captureNativeWindow(win, dest)
    if (result.method === 'capturePage') {
      console.warn(`A6_SCREENSHOT used capturePage (no traffic lights). Grant Screen Recording to Electron and retry: ${dest}`)
    } else {
      console.log(`A6_SCREENSHOT wrote ${dest}`)
    }
  } catch (error) {
    console.warn(`A6_SCREENSHOT failed: ${error.message || error}`)
  }
  if (process.env.A6_SCREENSHOT_QUIT === '1') app.quit()
}

function handleMainFrameLoadFailure(win, { errorCode, errorDescription, validatedURL, isMainFrame }) {
  if (!isMainFrame || errorCode === -3) return
  const target = validatedURL || runtime?.url || 'the local A6 runtime'
  const reason = `${errorDescription || 'Load failed'} (${errorCode})`
  console.error(`A6 window failed to load ${target}: ${reason}`)
  if (captured) {
    recordError(captured.vaultRoot, {
      source: 'window-did-fail-load',
      name: 'DidFailLoad',
      message: `Window failed to load ${target}: ${reason}`,
    }, captured.ctx)
  }
  if (!win.isDestroyed() && !win.isVisible()) win.show()
  dialog.showErrorBox(
    'A6 could not load the board',
    `Could not load ${target}.\n\n${reason}\n\nTry View → Reload or restart A6.`,
  )
}

function createWindow(url) {
  const win = new BrowserWindow(desktopWindowOptions())
  const ua = win.webContents.getUserAgent()
  if (!/\bA6Desktop\//.test(ua)) {
    win.webContents.setUserAgent(`${ua} A6Desktop/1`)
  }
  const publishFullScreen = () => {
    if (!win.isDestroyed()) win.webContents.send('a6:full-screen-changed', win.isFullScreen())
  }
  win.on('enter-full-screen', publishFullScreen)
  win.on('leave-full-screen', publishFullScreen)
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  win.setTitle('')
  win.on('page-title-updated', (event) => {
    event.preventDefault()
    win.setTitle('')
  })
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    win.show()
    maybeWriteNativeScreenshot(win)
  })
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    handleMainFrameLoadFailure(win, { errorCode, errorDescription, validatedURL, isMainFrame })
  })
  guardWindowNavigation(win.webContents, new URL(url).origin, (next) => shell.openExternal(next))
  installTextContextMenu(win)
  win.loadURL(url)
  return win
}

/** Right-click in text: spelling suggestions, Learn Spelling, Look Up, Cut/Copy/Paste. */
function installTextContextMenu(win) {
  const contents = win.webContents
  contents.on('context-menu', (_event, params) => {
    const template = textContextMenuTemplate(params, {
      isMac: process.platform === 'darwin',
      replace: (word) => contents.replaceMisspelling(word),
      learn: (word) => contents.session.addWordToSpellCheckerDictionary(word),
      lookUp: () => contents.showDefinitionForSelection(),
    })
    if (template) Menu.buildFromTemplate(template).popup({ window: win })
  })
}

/** Bring A6 forward on a board, opening a window if the last one was closed. */
function openRoute(route) {
  if (!runtime?.url) return
  const win = liveMainWindow()
  if (!win) {
    mainWindow = createWindow(new URL(route, runtime.url).toString())
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.send('a6:open-route', route)
}

/** Research the person asked for: notify when it is ready and A6 is not in front. */
function watchJobsForNotifications() {
  stopWatchingJobs?.()
  stopWatchingJobs = watchRuntimeEvents(runtime.url, (event) => {
    const win = liveMainWindow()
    const focused = Boolean(win && win.isFocused())
    const note = desktopJobNotification(event, { focused })
    if (!note || !Notification.isSupported()) return
    const notification = new Notification({ title: note.title, body: note.body })
    notification.on('click', () => openRoute(note.route))
    showNotification(notification)
  })
}

function desktopHome() {
  try {
    return app.getPath('home')
  } catch {
    return process.env.HOME || homedir()
  }
}

let captured = null

/** Electron-level failures the web page cannot report itself: a renderer or GPU process dying. */
function watchProcessCrashes() {
  app.on('render-process-gone', (_event, _contents, details) => {
    if (!captured) return
    recordError(captured.vaultRoot, {
      source: 'render-process-gone',
      name: 'RenderProcessGone',
      message: `Window process ended: ${details.reason} (exit ${details.exitCode})`,
    }, captured.ctx)
  })
  app.on('child-process-gone', (_event, details) => {
    if (!captured || details.reason === 'clean-exit') return
    recordError(captured.vaultRoot, {
      source: 'child-process-gone',
      name: 'ChildProcessGone',
      message: `${details.type} process ended: ${details.reason} (exit ${details.exitCode})`,
    }, captured.ctx)
  })
}

async function openVaultSkillsFolder(vaultRoot) {
  const dir = vaultPaths(vaultRoot).skillsDir
  await mkdir(dir, { recursive: true })
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
}

async function openVaultSkillFile(vaultRoot, slug) {
  const absPath = await resolveVaultSkillPath(vaultRoot, slug)
  if (!absPath) throw new Error('Skill file not found in skills/')
  const error = await shell.openPath(absPath)
  if (error) throw new Error(error)
}

function registerWindowIpc(onlyA6Window, runtime) {
  ipcMain.handle('a6:open-vault', onlyA6Window(async () => {
    const error = await shell.openPath(runtime.vaultRoot)
    if (error) throw new Error(error)
  }))
  ipcMain.handle('a6:open-skills-folder', onlyA6Window(() => openVaultSkillsFolder(runtime.vaultRoot)))
  ipcMain.handle('a6:open-skill-file', onlyA6Window((slug) => openVaultSkillFile(runtime.vaultRoot, slug)))
}

async function boot() {
  const home = desktopHome()
  const env = { ...process.env, HOME: home }
  const vaultRoot = resolveDesktopVault(env, home)
  captured = { vaultRoot, ctx: { env, platform: process.platform } }
  installProcessCapture({ ...captured, source: 'electron-main', rejections: true })
  const made = await initVault(vaultRoot, { env, platform: process.platform })
  if (made.created) await seedWelcomeBoard(vaultRoot, { env, platform: process.platform }).catch(() => null)
  runtime = await connectDesktopRuntime({
    vaultRoot,
    packaged: app.isPackaged,
    staticRoot: app.isPackaged ? packagedStaticRoot() : '',
    env,
    startServer,
    spawnServe,
  })
  if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
      applicationName: 'A6',
      applicationVersion: version,
      version,
      copyright: 'Apache-2.0. Local-first. No account.',
    })
  }
  installPermissionHandlers(session.defaultSession, { runtimeUrl: runtime.url, systemPreferences })
  buildMenu()
  const fromA6Window = (event) => {
    const win = liveMainWindow()
    return Boolean(win && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
      && new URL(event.senderFrame.url).origin === new URL(runtime.url).origin)
  }
  const onlyA6Window = (handler) => (event, ...args) => {
    if (!fromA6Window(event)) throw new Error('Unavailable outside the A6 window')
    return handler(...args)
  }
  ipcMain.handle('a6:get-full-screen', (event) => Boolean(fromA6Window(event) && liveMainWindow()?.isFullScreen()))
  registerWindowIpc(onlyA6Window, runtime)
  mainWindow = createWindow(runtime.url)
  watchJobsForNotifications()
}

function focusOrReopenMainWindow() {
  const win = liveMainWindow()
  if (!win) {
    if (runtime?.url) openRoute(new URL(runtime.url).pathname)
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', focusOrReopenMainWindow)
  watchProcessCrashes()
  app.whenReady().then(async () => {
    app.setName('A6')
    try {
      await boot()
    } catch (error) {
      if (captured) {
        recordError(captured.vaultRoot, { source: 'electron-main', name: error?.name, message: `Could not start: ${error?.message || error}`, stack: error?.stack }, captured.ctx)
      }
      dialog.showErrorBox('A6 could not start', error.message || String(error))
      app.quit()
    }
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && runtime?.url) {
      mainWindow = createWindow(runtime.url)
    }
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', async (event) => {
  if (stopping || !runtime) return
  event.preventDefault()
  stopping = true
  stopWatchingJobs?.()
  const closing = runtime
  try {
    // The windows save their boards while the runtime can still write them.
    await saveThenStopRuntime({
      windows: BrowserWindow.getAllWindows(),
      ipcMain,
      stopRuntime: () => closing.close(),
    })
  } finally {
    runtime = null
    app.quit()
  }
})
