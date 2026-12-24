/**
 * Date utility functions for calendar operations
 */

/**
 * Get the number of days in a month
 * @param {number} year - The year
 * @param {number} month - The month (0-indexed)
 * @returns {number} Number of days in the month
 */
export function getDaysInMonth(year, month) {
  return new Date(year, month + 1, 0).getDate()
}

/**
 * Get the day of week the month starts on (0 = Sunday, 6 = Saturday)
 * @param {number} year - The year
 * @param {number} month - The month (0-indexed)
 * @returns {number} Day of week (0-6)
 */
export function getFirstDayOfMonth(year, month) {
  return new Date(year, month, 1).getDay()
}

/**
 * Format a date as YYYY-MM-DD for routing and storage
 * @param {number} year - The year
 * @param {number} month - The month (0-indexed)
 * @param {number} day - The day
 * @returns {string} Formatted date string
 */
export function formatDateKey(year, month, day) {
  const m = String(month + 1).padStart(2, '0')
  const d = String(day).padStart(2, '0')
  return `${year}-${m}-${d}`
}

/**
 * Parse a date key (YYYY-MM-DD) into components
 * @param {string} dateKey - The date key string
 * @returns {{ year: number, month: number, day: number }}
 */
export function parseDateKey(dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number)
  return { year, month: month - 1, day }
}

/**
 * Check if a date is today
 * @param {number} year - The year
 * @param {number} month - The month (0-indexed)
 * @param {number} day - The day
 * @returns {boolean} True if the date is today
 */
export function isToday(year, month, day) {
  const today = new Date()
  return (
    today.getFullYear() === year &&
    today.getMonth() === month &&
    today.getDate() === day
  )
}

/**
 * Get month name from index
 * @param {number} month - The month (0-indexed)
 * @returns {string} Month name
 */
export function getMonthName(month) {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ]
  return months[month]
}

/**
 * Get short month name from index
 * @param {number} month - The month (0-indexed)
 * @returns {string} Short month name
 */
export function getShortMonthName(month) {
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ]
  return months[month]
}

/**
 * Convert JS getDay() (0 = Sunday) to a Monday-first column (0 = Monday, 6 = Sunday).
 * @param {number} sundayBasedDay - Date#getDay() value
 * @returns {number} Column index 0–6
 */
export function mondayFirstColumn(sundayBasedDay) {
  return (sundayBasedDay + 6) % 7
}

/**
 * Get weekday names
 * @returns {string[]} Array of weekday names (Monday first)
 */
export function getWeekdayNames() {
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
}

/**
 * Get weekday initials for compact calendar headers
 * @returns {string[]} Array of weekday initials (Monday first)
 */
export function getWeekdayInitials() {
  return getWeekdayNames().map((name) => name[0])
}

/**
 * Generate calendar grid data for a month
 * @param {number} year - The year
 * @param {number} month - The month (0-indexed)
 * @returns {Array<{ day: number | null, isToday: boolean, dateKey: string | null }>}
 */
export function generateCalendarGrid(year, month) {
  const daysInMonth = getDaysInMonth(year, month)
  const firstDay = getFirstDayOfMonth(year, month)
  const leadingEmpty = mondayFirstColumn(firstDay)
  const grid = []

  // Empty cells so the 1st lands in the Monday-first weekday column
  for (let i = 0; i < leadingEmpty; i++) {
    grid.push({ day: null, isToday: false, dateKey: null })
  }

  // Add cells for each day of the month
  for (let day = 1; day <= daysInMonth; day++) {
    grid.push({
      day,
      isToday: isToday(year, month, day),
      dateKey: formatDateKey(year, month, day)
    })
  }

  return grid
}

/**
 * Get current date components
 * @returns {{ year: number, month: number, day: number }}
 */
export function getCurrentDate() {
  const now = new Date()
  return {
    year: now.getFullYear(),
    month: now.getMonth(),
    day: now.getDate()
  }
}

function parseValidDateKey(dateKey) {
  if (typeof dateKey !== 'string') return null
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(dateKey.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(year, month, day)
  if (Number.isNaN(date.getTime())) return null
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null
  return date
}

/** Calendar date for people: "12 September 2026". */
export function formatReadableDate(dateKey) {
  try {
    const date = parseValidDateKey(dateKey)
    if (!date) return String(dateKey || '')
    return date.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
  } catch {
    return String(dateKey || '')
  }
}

export function todayDateKey() {
  const { year, month, day } = getCurrentDate()
  return formatDateKey(year, month, day)
}

/**
 * Monday (local) of the week containing the given calendar date (Mon–Sun weeks).
 * @param {number} year
 * @param {number} month 0-indexed
 * @param {number} day
 * @returns {Date} Monday at local midnight
 */
export function getMondayOfWeek(year, month, day) {
  const d = new Date(year, month, day)
  const dow = d.getDay()
  const diff = d.getDate() - dow + (dow === 0 ? -6 : 1)
  d.setDate(diff)
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * @param {string} dateKey YYYY-MM-DD
 * @returns {string} dateKey for the Monday starting that week
 */
export function getWeekMondayDateKeyFromDateKey(dateKey) {
  const { year, month, day } = parseDateKey(dateKey)
  const mon = getMondayOfWeek(year, month, day)
  return formatDateKey(mon.getFullYear(), mon.getMonth(), mon.getDate())
}

/**
 * Weeks (Monday–Sunday) that overlap a calendar year. Week 1 is the Mon-based week
 * containing Jan 1 (may start in December, previous year).
 * @param {number} year
 * @returns {Array<{ weekNum: number, startDateKey: string }>}
 */
export function generateYearWeekGrid(year) {
  const jan1 = new Date(year, 0, 1)
  jan1.setHours(0, 0, 0, 0)
  const end = new Date(year, 11, 31)
  end.setHours(23, 59, 59, 999)
  const d = getMondayOfWeek(year, 0, 1)
  const weeks = []
  let weekNum = 1
  while (d <= end) {
    const sun = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6)
    sun.setHours(23, 59, 59, 999)
    if (sun >= jan1 && d <= end) {
      weeks.push({
        weekNum: weekNum++,
        startDateKey: formatDateKey(d.getFullYear(), d.getMonth(), d.getDate()),
      })
    }
    d.setDate(d.getDate() + 7)
  }
  return weeks
}

/**
 * Weeks (same numbering as {@link generateYearWeekGrid}) that overlap a calendar quarter.
 * @param {number} year
 * @param {number} quarter 1–4 (Q1 = Jan–Mar)
 * @returns {Array<{ weekNum: number, startDateKey: string }>}
 */
export function generateQuarterWeekGrid(year, quarter) {
  const q = Math.min(4, Math.max(1, quarter))
  const startM = (q - 1) * 3
  const rangeStart = new Date(year, startM, 1)
  rangeStart.setHours(0, 0, 0, 0)
  const rangeEnd = new Date(year, startM + 3, 0, 23, 59, 59, 999)
  return generateYearWeekGrid(year).filter((w) =>
    weekRangeOverlapsInterval(w.startDateKey, rangeStart, rangeEnd)
  )
}

/** @param {string} mondayDateKey YYYY-MM-DD week start (Monday) */
function weekRangeOverlapsInterval(mondayDateKey, rangeStart, rangeEnd) {
  const { year: y, month: m, day: d } = parseDateKey(mondayDateKey)
  const mon = new Date(y, m, d)
  mon.setHours(0, 0, 0, 0)
  const sun = new Date(y, m, d + 6)
  sun.setHours(23, 59, 59, 999)
  return sun >= rangeStart && mon <= rangeEnd
}

/**
 * Daily canvas route for a week row while viewing a calendar quarter.
 * Uses the first day of that week that falls inside [quarter], so a week starting
 * in late December still opens a date in Q1 when viewing that quarter.
 * @param {string} weekMondayDateKey
 * @param {number} quarterYear e.g. 2026 for "2026 - Q1"
 * @param {number} quarter 1–4
 */
export function getWeekNavDateKeyInQuarter(weekMondayDateKey, quarterYear, quarter) {
  const q = Math.min(4, Math.max(1, quarter))
  const startM = (q - 1) * 3
  const rangeStart = new Date(quarterYear, startM, 1)
  rangeStart.setHours(0, 0, 0, 0)
  const rangeEnd = new Date(quarterYear, startM + 3, 0)
  rangeEnd.setHours(23, 59, 59, 999)

  const { year: y, month: m, day: d } = parseDateKey(weekMondayDateKey)
  for (let i = 0; i < 7; i++) {
    const dt = new Date(y, m, d + i)
    dt.setHours(12, 0, 0, 0) // avoid DST edge when comparing
    if (dt >= rangeStart && dt <= rangeEnd) {
      return formatDateKey(dt.getFullYear(), dt.getMonth(), dt.getDate())
    }
  }
  return weekMondayDateKey
}

