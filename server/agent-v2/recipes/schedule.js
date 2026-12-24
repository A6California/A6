const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY_NAME_TO_INDEX = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
}

export function isValidTimeZone(timezone) {
  if (!timezone || typeof timezone !== 'string') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
    return true
  } catch {
    return false
  }
}

export function parseLocalTime(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute, value: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }
}

export function normalizeDayOfWeek(day) {
  if (Number.isInteger(day) && day >= 0 && day <= 6) return day
  const lowered = String(day || '').trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(DAY_NAME_TO_INDEX, lowered)
    ? DAY_NAME_TO_INDEX[lowered]
    : null
}

export function normalizeSchedule(input = {}) {
  const errors = []
  const warnings = []
  const type = String(input.type || '').trim() || 'manual'

  if (type === 'manual') {
    return {
      ok: true,
      schedule: { type: 'manual', cron: null, human: 'Manual runs only' },
      errors,
      warnings,
    }
  }

  if (!['daily', 'weekdays', 'weekly'].includes(type)) {
    errors.push(`Unsupported schedule type: ${type}`)
    return { ok: false, schedule: null, errors, warnings }
  }

  const time = parseLocalTime(input.time)
  if (!time) errors.push('Schedule time must be HH:mm in 24-hour local time.')

  const timezone = input.timezone || 'UTC'
  if (!isValidTimeZone(timezone)) errors.push(`Invalid timezone: ${timezone}`)

  let daysOfWeek = []
  if (type === 'daily') {
    daysOfWeek = [0, 1, 2, 3, 4, 5, 6]
  } else if (type === 'weekdays') {
    daysOfWeek = [1, 2, 3, 4, 5]
  } else {
    const rawDays = Array.isArray(input.daysOfWeek) ? input.daysOfWeek : []
    daysOfWeek = [...new Set(rawDays.map(normalizeDayOfWeek).filter((day) => day !== null))].sort()
    if (!daysOfWeek.length) errors.push('Weekly schedules need at least one dayOfWeek.')
  }

  if (errors.length) return { ok: false, schedule: null, errors, warnings }

  const cronDay = daysOfWeek.length === 7
    ? '*'
    : daysOfWeek.join(',')
  const cron = `${time.minute} ${time.hour} * * ${cronDay}`

  return {
    ok: true,
    schedule: {
      type,
      time: time.value,
      timezone,
      daysOfWeek,
      cron,
      human: humanizeSchedule({ type, time: time.value, timezone, daysOfWeek }),
    },
    errors,
    warnings,
  }
}

export function humanizeSchedule({ type, time, timezone, daysOfWeek = [] }) {
  if (type === 'manual') return 'Manual runs only'
  const dayText = type === 'daily'
    ? 'Daily'
    : type === 'weekdays'
      ? 'Weekdays'
      : daysOfWeek.map((day) => DAY_LABELS[day]).join(', ')
  return `${dayText} at ${time} ${timezone}`
}
