export function isDesktopShell(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  return /\bElectron\//.test(String(userAgent || ''))
}

export function isA6DesktopApp(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  return /\bA6Desktop\//.test(String(userAgent || ''))
}
