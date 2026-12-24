export const RECIPES_USER_INDEX_KEY = 'recipes:users'
export const RECIPES_KEY_PREFIX = 'recipes:'
export const RECIPE_RUN_LOCK_TTL_SECONDS = 60 * 60 * 24 * 3

export function recipesKey(userId) {
  return `${RECIPES_KEY_PREFIX}${userId}`
}

export function recipeRunLockKey(userId, recipeId, dayKey) {
  return `recipe-run:${userId}:${recipeId}:${dayKey}`
}

export function recipeJobIndexKey(userId, surfaceId) {
  return `muse-recipe-jobs:${userId}:${surfaceId}`
}

export function recipeEnrollmentId(enrollment = {}) {
  return enrollment.userRecipeId || enrollment.recipeId
}

export function getLocalDateParts(date = new Date(), timeZone = 'UTC') {
  let parts
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    }).formatToParts(date)
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    }).formatToParts(date)
  }

  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const dayKey = `${byType.year}-${byType.month}-${byType.day}`
  const weekdayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(byType.weekday)

  return {
    dayKey,
    hour: Number(byType.hour),
    minute: Number(byType.minute),
    weekday: weekdayIndex >= 0 ? weekdayIndex : 0,
  }
}

function parseNumberField(field, min, max) {
  if (field === '*') return { any: true }
  const num = Number(field)
  if (!Number.isInteger(num) || num < min || num > max) return null
  return { values: new Set([num]) }
}

function parseDayOfWeekField(field) {
  if (field === '*') return { any: true }
  const values = new Set()
  for (const part of String(field).split(',')) {
    const range = part.split('-').map((n) => Number(n))
    if (range.length === 2 && range.every((n) => Number.isInteger(n) && n >= 0 && n <= 6)) {
      const [start, end] = range
      if (start > end) return null
      for (let n = start; n <= end; n += 1) values.add(n)
    } else {
      const n = Number(part)
      if (!Number.isInteger(n) || n < 0 || n > 6) return null
      values.add(n)
    }
  }
  return { values }
}

export function parseSimpleCron(schedule) {
  const parts = String(schedule || '').trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts
  const parsedMinute = parseNumberField(minute, 0, 59)
  const parsedHour = parseNumberField(hour, 0, 23)
  const parsedDayOfWeek = parseDayOfWeekField(dayOfWeek)
  if (!parsedMinute || !parsedHour || !parsedDayOfWeek) return null

  // V1 supports daily/weekly schedules only. Keep DOM/month wildcards to avoid
  // subtle Vercel-cron incompatibilities while recipes are hardcoded.
  if (dayOfMonth !== '*' || month !== '*') return null

  return { minute: parsedMinute, hour: parsedHour, dayOfWeek: parsedDayOfWeek }
}

function fieldMatches(field, value) {
  return field.any || field.values?.has(value)
}

export function shouldRunEnrollment(enrollment, now = new Date()) {
  const cron = parseSimpleCron(enrollment?.schedule)
  if (!cron) return { due: false, reason: 'invalid_schedule' }

  const parts = getLocalDateParts(now, enrollment.timezone || 'UTC')
  if (!fieldMatches(cron.dayOfWeek, parts.weekday)) {
    return { due: false, reason: 'wrong_day', dayKey: parts.dayKey }
  }

  const scheduleMinute = [...(cron.minute.values || [0])][0] ?? 0
  const scheduleHour = [...(cron.hour.values || [0])][0] ?? 0
  const localMinuteOfDay = parts.hour * 60 + parts.minute
  const scheduledMinuteOfDay = scheduleHour * 60 + scheduleMinute

  if (localMinuteOfDay < scheduledMinuteOfDay) {
    return { due: false, reason: 'before_schedule', dayKey: parts.dayKey }
  }

  const runKey = `${enrollment.recipeId}:${parts.dayKey}`
  if (enrollment.runs?.[runKey]?.status === 'enqueued' || enrollment.runs?.[runKey]?.status === 'done') {
    return { due: false, reason: 'already_enqueued', dayKey: parts.dayKey, runKey }
  }

  return { due: true, dayKey: parts.dayKey, runKey }
}

export async function getRecipeState(kv, userId) {
  const state = await kv.get(recipesKey(userId)).catch(() => null)
  if (!state || typeof state !== 'object') {
    return { userId, enrollments: [], userRecipes: [], drafts: [], runs: {}, updatedAt: null }
  }
  return {
    userId,
    enrollments: Array.isArray(state.enrollments) ? state.enrollments : [],
    userRecipes: Array.isArray(state.userRecipes) ? state.userRecipes : [],
    drafts: Array.isArray(state.drafts) ? state.drafts : [],
    runs: state.runs && typeof state.runs === 'object' ? state.runs : {},
    updatedAt: state.updatedAt || null,
  }
}

export async function saveRecipeState(kv, userId, state) {
  const next = {
    userId,
    enrollments: Array.isArray(state.enrollments) ? state.enrollments : [],
    userRecipes: Array.isArray(state.userRecipes) ? state.userRecipes : [],
    drafts: Array.isArray(state.drafts) ? state.drafts : [],
    runs: state.runs && typeof state.runs === 'object' ? state.runs : {},
    updatedAt: new Date().toISOString(),
  }
  await kv.set(recipesKey(userId), next)
  await kv.sadd(RECIPES_USER_INDEX_KEY, userId)
  return next
}

export async function upsertRecipeEnrollment(kv, userId, enrollment) {
  const state = await getRecipeState(kv, userId)
  const now = new Date().toISOString()
  const normalized = {
    recipeId: enrollment.recipeId,
    userRecipeId: enrollment.userRecipeId || null,
    recipeKind: enrollment.recipeKind || (enrollment.userRecipeId ? 'user' : 'registry'),
    enabled: enrollment.enabled !== false,
    schedule: enrollment.schedule,
    timezone: enrollment.timezone || 'UTC',
    params: enrollment.params && typeof enrollment.params === 'object' ? enrollment.params : {},
    recipeConfig: enrollment.recipeConfig && typeof enrollment.recipeConfig === 'object' ? enrollment.recipeConfig : null,
    version: enrollment.version || 1,
    createdAt: enrollment.createdAt || now,
    updatedAt: now,
  }

  const normalizedId = recipeEnrollmentId(normalized)
  const existingIdx = state.enrollments.findIndex((item) => recipeEnrollmentId(item) === normalizedId)
  if (existingIdx >= 0) {
    state.enrollments[existingIdx] = { ...state.enrollments[existingIdx], ...normalized }
  } else {
    state.enrollments.push(normalized)
  }
  return saveRecipeState(kv, userId, state)
}

export async function disableRecipeEnrollment(kv, userId, recipeId) {
  const state = await getRecipeState(kv, userId)
  state.enrollments = state.enrollments.map((item) =>
    recipeEnrollmentId(item) === recipeId
      ? { ...item, enabled: false, updatedAt: new Date().toISOString() }
      : item
  )
  return saveRecipeState(kv, userId, state)
}

export async function upsertUserRecipeDraft(kv, userId, recipeConfig, patch = {}) {
  const state = await getRecipeState(kv, userId)
  const now = new Date().toISOString()
  const draft = {
    id: recipeConfig.id,
    recipeConfig,
    status: patch.status || 'draft',
    createdAt: patch.createdAt || now,
    updatedAt: now,
    lastPreviewJobId: patch.lastPreviewJobId || null,
    warnings: Array.isArray(patch.warnings) ? patch.warnings : [],
  }
  const existingIdx = state.drafts.findIndex((item) => item.id === draft.id)
  if (existingIdx >= 0) {
    state.drafts[existingIdx] = { ...state.drafts[existingIdx], ...draft, createdAt: state.drafts[existingIdx].createdAt || draft.createdAt }
  } else {
    state.drafts.push(draft)
  }
  return saveRecipeState(kv, userId, state)
}

export async function getUserRecipeDraft(kv, userId, draftId) {
  const state = await getRecipeState(kv, userId)
  return state.drafts.find((item) => item.id === draftId) || null
}

export async function upsertUserRecipeDefinition(kv, userId, recipeConfig, patch = {}) {
  const state = await getRecipeState(kv, userId)
  const now = new Date().toISOString()
  const definition = {
    id: recipeConfig.id,
    recipeConfig,
    version: recipeConfig.schemaVersion || patch.version || 1,
    enabled: patch.enabled !== false,
    createdAt: patch.createdAt || now,
    updatedAt: now,
    approvedAt: patch.approvedAt || now,
    lastError: patch.lastError || null,
  }
  const existingIdx = state.userRecipes.findIndex((item) => item.id === definition.id)
  if (existingIdx >= 0) {
    state.userRecipes[existingIdx] = { ...state.userRecipes[existingIdx], ...definition, createdAt: state.userRecipes[existingIdx].createdAt || definition.createdAt }
  } else {
    state.userRecipes.push(definition)
  }
  state.drafts = state.drafts.map((item) =>
    item.id === definition.id ? { ...item, status: 'approved', updatedAt: now } : item
  )
  return saveRecipeState(kv, userId, state)
}

export async function getUserRecipeDefinition(kv, userId, recipeId) {
  const state = await getRecipeState(kv, userId)
  return state.userRecipes.find((item) => item.id === recipeId) || null
}

export async function markRecipeRun(kv, userId, runKey, patch) {
  const state = await getRecipeState(kv, userId)
  state.runs = {
    ...(state.runs || {}),
    [runKey]: {
      ...(state.runs?.[runKey] || {}),
      ...patch,
      updatedAt: new Date().toISOString(),
    },
  }
  return saveRecipeState(kv, userId, state)
}

export async function acquireRecipeRunLock(kv, userId, recipeId, dayKey) {
  const result = await kv.set(recipeRunLockKey(userId, recipeId, dayKey), '1', {
    nx: true,
    ex: RECIPE_RUN_LOCK_TTL_SECONDS,
  }).catch(() => null)
  return result === 'OK'
}

export async function indexRecipeJobForSurface(kv, userId, surfaceId, jobId) {
  const key = recipeJobIndexKey(userId, surfaceId)
  await kv.lpush(key, jobId)
  await kv.ltrim(key, 0, 19)
  await kv.expire(key, RECIPE_RUN_LOCK_TTL_SECONDS)
}

export async function listRecipeJobsForSurface(kv, userId, surfaceId) {
  const key = recipeJobIndexKey(userId, surfaceId)
  const ids = await kv.lrange(key, 0, 19).catch(() => [])
  return Array.from(new Set((ids || []).map(String).filter(Boolean)))
}
