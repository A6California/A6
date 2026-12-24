/** Where an Em surface (board) lives in the app. Shared by the runtime, the window and the Mac host. */
export function surfaceHref(surfaceId) {
  const id = String(surfaceId || 'home')
  if (id === 'home') return '/home'
  if (id.startsWith('daily-')) return `/canvas/${id.slice('daily-'.length)}`
  if (id.startsWith('project-')) return `/project/${id.slice('project-'.length)}`
  return '/home'
}

/** Routes the Mac host may open from a notification click. Anything else is ignored. */
export function isBoardRoute(route) {
  return typeof route === 'string'
    && /^\/(home|canvas\/\d{4}-\d{2}-\d{2}|project\/[A-Za-z0-9._-]{1,120})$/.test(route)
}
