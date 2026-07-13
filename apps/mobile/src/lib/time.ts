// Small date/duration formatting helpers shared across the people surfaces.

/** Compact "time since" label, e.g. "just now", "3h ago", "5d ago", "2mo ago". */
export function timeSince(ms: number | undefined): string | null {
  if (!ms) return null
  const diff = Date.now() - ms
  if (diff < 60_000) return 'just now'
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  const weeks = Math.floor(days / 7)
  if (weeks < 5) return `${weeks}w ago`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo ago`
  return `${Math.floor(days / 365)}y ago`
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

/** Ordinal suffix for a day-of-month: 1 -> "st", 2 -> "nd", 3 -> "rd", 21 -> "st". */
function ordinal(n: number): string {
  const mod100 = n % 100
  if (mod100 >= 11 && mod100 <= 13) return 'th'
  switch (n % 10) {
    case 1:
      return 'st'
    case 2:
      return 'nd'
    case 3:
      return 'rd'
    default:
      return 'th'
  }
}

/**
 * Format a stored vCard-style date of birth into a human-readable date.
 * Accepts "YYYY-MM-DD" (with year) or "--MM-DD" (year omitted, RFC 6350).
 * Returns e.g. "July 21st" or "June 3rd 2005". Falls back to the raw value.
 */
export function formatDob(value: string): string {
  const m = value.match(/^(?:(\d{4})|-)?-(\d{2})-(\d{2})$/)
  if (!m) return value
  const [, year, mm, dd] = m
  const month = MONTHS[Number(mm) - 1]
  const day = Number(dd)
  if (!month || !day) return value
  const base = `${month} ${day}${ordinal(day)}`
  return year ? `${base} ${year}` : base
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Days-in-month upper bound, ignoring year (Feb allowed up to 29). */
const MAX_DAY = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/** Build a canonical vCard dob, or null if month/day out of range. */
function toVcard(month: number, day: number, year?: number): string | null {
  if (month < 1 || month > 12) return null
  if (day < 1 || day > MAX_DAY[month - 1]) return null
  if (year != null && (year < 1900 || year > 2100)) return null
  return year != null
    ? `${year}-${pad2(month)}-${pad2(day)}`
    : `--${pad2(month)}-${pad2(day)}`
}

/** Match a month name or 3+ letter prefix → 1-based index, else 0. */
function monthIndex(word: string): number {
  const w = word.toLowerCase()
  return MONTHS.findIndex((m) => m.toLowerCase().startsWith(w) && w.length >= 3) + 1
}

/**
 * Parse free-form date-of-birth input into a canonical vCard string
 * ("--MM-DD" or "YYYY-MM-DD"), or null if unparseable. Year is optional.
 * Accepts: "June 3", "3 June 1995", "Jun 3rd", "06/03", "1995-06-03",
 * "--06-03". Numeric "M/D[/Y]" is read month-first.
 */
export function parseDobInput(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null

  // Already canonical vCard — validate + normalize.
  const v = s.match(/^(?:(\d{4})|-)?-(\d{1,2})-(\d{1,2})$/)
  if (v) return toVcard(Number(v[2]), Number(v[3]), v[1] ? Number(v[1]) : undefined)

  // Named month in either order, optional year. Strip ordinal suffixes.
  const named = s.replace(/(\d+)(st|nd|rd|th)/gi, '$1')
  const mMonthFirst = named.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:[,\s]+(\d{4}))?$/)
  if (mMonthFirst) {
    const mi = monthIndex(mMonthFirst[1])
    if (mi) return toVcard(mi, Number(mMonthFirst[2]), mMonthFirst[3] ? Number(mMonthFirst[3]) : undefined)
  }
  const mDayFirst = named.match(/^(\d{1,2})\s+([A-Za-z]+)\.?(?:[,\s]+(\d{4}))?$/)
  if (mDayFirst) {
    const mi = monthIndex(mDayFirst[2])
    if (mi) return toVcard(mi, Number(mDayFirst[1]), mDayFirst[3] ? Number(mDayFirst[3]) : undefined)
  }

  // Numeric, month-first: M/D, M/D/Y, or Y/M/D (4-digit lead = year).
  const num = s.match(/^(\d{1,4})[/.-](\d{1,2})(?:[/.-](\d{1,4}))?$/)
  if (num) {
    const a = num[1], b = num[2], c = num[3]
    if (a.length === 4) return toVcard(Number(b), Number(c ?? b), Number(a)) // Y/M/D
    if (c && c.length === 4) return toVcard(Number(a), Number(b), Number(c)) // M/D/Y
    if (!c) return toVcard(Number(a), Number(b)) // M/D
  }
  return null
}

/** Absolute, human date — "Jan 5, 2026" (with year only when not the current one). */
export function formatDate(ms: number): string {
  const d = new Date(ms)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}
