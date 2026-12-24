import { fileURLToPath } from 'node:url'

export function desktopWindowOptions({ platform = process.platform } = {}) {
  const mac = platform === 'darwin'
  return {
    width: 1280,
    height: 840,
    minWidth: 880,
    minHeight: 560,
    title: '',
    backgroundColor: '#FDFCFB',
    show: false,
    ...(mac
      ? {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 16, y: 14 },
      }
      : {}),
    webPreferences: {
      preload: fileURLToPath(new URL('../../desktop/preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  }
}
