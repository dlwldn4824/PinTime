/**
 * .ics(iCalendar) → PinTime 일정/할 일.
 * 투두메이트 구독 캘린더, Google·Apple 캘린더 내보내기 파일 등을 읽는다.
 *
 * 순수 함수만 둔다 (node --test 대상). 시각은 한국 표준시 벽시계로 맞춘다.
 */
import type { AllDayEvent, Day, Schedule } from '../types.ts'
import {
  addDaysToKey,
  clockLabel,
  epochMsToKst,
  weekdayOfKey,
} from './calendarExport.ts'
import { SEOUL_TIME_ZONE } from './seoulTime.ts'

const MIN_MS = 60_000
const DAY_MS = 24 * 60 * MIN_MS
const MEMO_LIMIT = 2000

const BYDAY_TO_DAY: Record<string, Day> = {
  MO: '월',
  TU: '화',
  WE: '수',
  TH: '목',
  FR: '금',
  SA: '토',
  SU: '일',
}

export type ImportedRepeat = 'daily' | 'weekly' | 'monthly' | 'yearly'

export type ImportedTimed = {
  uid: string
  title: string
  date: string
  day: Day
  start: string
  end: string
  location?: string
  memo?: string
  link?: string
  repeat?: ImportedRepeat
  repeatUntil?: string
}

export type ImportedAllDay = {
  uid: string
  title: string
  startDate: string
  /** inclusive */
  endDate: string
  memo?: string
}

export type IcsParseResult = {
  calendarName?: string
  timed: ImportedTimed[]
  allDay: ImportedAllDay[]
  /** 취소됐거나 시작 시각이 없어 건너뛴 항목 수 */
  skipped: number
  /** 규칙이 복잡해 첫 회만 가져온 반복 일정 수 */
  simplifiedRepeats: number
}

type Property = { name: string; params: Record<string, string>; value: string }

function unfold(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .filter((line) => line.length > 0)
}

function parseProperty(line: string): Property | null {
  let inQuote = false
  let colon = -1
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') inQuote = !inQuote
    else if (ch === ':' && !inQuote) {
      colon = i
      break
    }
  }
  if (colon < 1) return null
  const [rawName, ...rawParams] = line.slice(0, colon).split(';')
  const params: Record<string, string> = {}
  for (const part of rawParams) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    params[part.slice(0, eq).toUpperCase()] = part
      .slice(eq + 1)
      .replace(/^"|"$/g, '')
  }
  return { name: rawName.toUpperCase(), params, value: line.slice(colon + 1) }
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_, ch: string) =>
    ch === 'n' || ch === 'N' ? '\n' : ch,
  )
}

/** 해당 타임존이 그 순간 UTC 보다 몇 분 앞서는지 */
function zoneOffsetMin(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms))
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0)
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MIN_MS)
}

function zonedToEpochMs(wallUtcMs: number, timeZone: string): number {
  const first = zoneOffsetMin(wallUtcMs, timeZone)
  const guess = wallUtcMs - first * MIN_MS
  const second = zoneOffsetMin(guess, timeZone)
  return second === first ? guess : wallUtcMs - second * MIN_MS
}

type ParsedTime =
  | { kind: 'date'; date: string }
  | { kind: 'time'; ms: number }

function parseDateValue(prop: Property): ParsedTime | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(
    prop.value.trim(),
  )
  if (!m) return null
  const [, y, mo, d, hh, mi, ss, z] = m
  if (hh === undefined) return { kind: 'date', date: `${y}-${mo}-${d}` }

  const wallUtc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(hh),
    Number(mi),
    Number(ss ?? 0),
  )
  if (z) return { kind: 'time', ms: wallUtc }
  const tzid = prop.params.TZID
  if (tzid && tzid !== SEOUL_TIME_ZONE) {
    try {
      return { kind: 'time', ms: zonedToEpochMs(wallUtc, tzid) }
    } catch {
      // 알 수 없는 타임존 이름 → 한국 시각으로 본다
    }
  }
  return { kind: 'time', ms: wallUtc - 9 * 60 * MIN_MS }
}

/** P1DT2H30M → ms. 해석 못 하면 null */
function parseDuration(value: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value.trim(),
  )
  if (!m) return null
  const [, w, d, h, mi, s] = m.map((x) => Number(x ?? 0))
  const ms = ((w * 7 + d) * 24 * 60 + h * 60 + mi) * MIN_MS + s * 1000
  return ms > 0 ? ms : null
}

type Rule = {
  repeat?: ImportedRepeat
  until?: string
  /** 매주 여러 요일 */
  days?: Day[]
  simplified: boolean
}

function parseRule(value: string, startDate: string): Rule {
  const parts: Record<string, string> = {}
  for (const piece of value.split(';')) {
    const eq = piece.indexOf('=')
    if (eq > 0) parts[piece.slice(0, eq).toUpperCase()] = piece.slice(eq + 1)
  }
  const freq = parts.FREQ?.toUpperCase()
  const repeat: ImportedRepeat | undefined =
    freq === 'DAILY'
      ? 'daily'
      : freq === 'WEEKLY'
        ? 'weekly'
        : freq === 'MONTHLY'
          ? 'monthly'
          : freq === 'YEARLY'
            ? 'yearly'
            : undefined
  if (!repeat) return { simplified: true }

  const known = new Set(['FREQ', 'INTERVAL', 'WKST', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH'])
  let simple =
    Object.keys(parts).every((k) => known.has(k)) &&
    Number(parts.INTERVAL ?? 1) === 1

  let days: Day[] | undefined
  if (parts.BYDAY) {
    const mapped = parts.BYDAY.split(',').map((c) => BYDAY_TO_DAY[c.toUpperCase()])
    if (repeat === 'weekly' && mapped.every(Boolean)) days = mapped
    else simple = false
  }
  if (parts.BYMONTHDAY) {
    if (repeat !== 'monthly' || Number(parts.BYMONTHDAY) !== Number(startDate.slice(8, 10))) {
      simple = false
    }
  }
  if (parts.BYMONTH) {
    if (repeat !== 'yearly' || Number(parts.BYMONTH) !== Number(startDate.slice(5, 7))) {
      simple = false
    }
  }
  if (!simple) return { simplified: true }

  let until: string | undefined
  if (parts.UNTIL) {
    const parsed = parseDateValue({ name: 'UNTIL', params: {}, value: parts.UNTIL })
    if (parsed?.kind === 'date') until = parsed.date
    else if (parsed?.kind === 'time') until = epochMsToKst(parsed.ms).date
  }
  return { repeat, until, days, simplified: false }
}

function firstOnOrAfter(from: string, day: Day): string {
  for (let i = 0; i < 7; i += 1) {
    const cur = addDaysToKey(from, i)
    if (weekdayOfKey(cur) === day) return cur
  }
  return from
}

function trimmed(value: string | undefined, limit = MEMO_LIMIT): string | undefined {
  const text = value?.trim()
  return text ? text.slice(0, limit) : undefined
}

function convertEvent(
  props: Map<string, Property>,
  index: number,
  out: IcsParseResult,
) {
  const startProp = props.get('DTSTART')
  const start = startProp ? parseDateValue(startProp) : null
  if (
    !start ||
    props.has('RECURRENCE-ID') ||
    props.get('STATUS')?.value.toUpperCase() === 'CANCELLED'
  ) {
    out.skipped += 1
    return
  }

  const title = trimmed(unescapeText(props.get('SUMMARY')?.value ?? ''), 200) ?? '(제목 없음)'
  const memo = trimmed(unescapeText(props.get('DESCRIPTION')?.value ?? ''))
  const location = trimmed(unescapeText(props.get('LOCATION')?.value ?? ''), 200)
  const url = props.get('URL')?.value.trim()
  const link = url && /^https?:\/\//i.test(url) ? url : undefined
  const uid = props.get('UID')?.value.trim() || `${title}#${startProp!.value}#${index}`

  const endProp = props.get('DTEND')
  const end = endProp ? parseDateValue(endProp) : null
  const duration = props.has('DURATION')
    ? parseDuration(props.get('DURATION')!.value)
    : null
  const ruleValue = props.get('RRULE')?.value

  if (start.kind === 'date') {
    let endDate = start.date
    if (end?.kind === 'date' && end.date > start.date) {
      endDate = addDaysToKey(end.date, -1)
    } else if (duration && duration > DAY_MS) {
      endDate = addDaysToKey(start.date, Math.ceil(duration / DAY_MS) - 1)
    }
    if (ruleValue) out.simplifiedRepeats += 1
    out.allDay.push({ uid, title, startDate: start.date, endDate, memo })
    return
  }

  const endMs =
    end?.kind === 'time' && end.ms > start.ms
      ? end.ms
      : start.ms + (duration ?? 60 * MIN_MS)
  const from = epochMsToKst(start.ms)
  const to = epochMsToKst(endMs)

  // 이틀 이상 걸치는 일정은 종일 일정으로 옮긴다
  if (to.date > addDaysToKey(from.date, 1) || (to.date > from.date && endMs - start.ms > DAY_MS)) {
    if (ruleValue) out.simplifiedRepeats += 1
    out.allDay.push({
      uid,
      title,
      startDate: from.date,
      endDate: to.minutes === 0 ? addDaysToKey(to.date, -1) : to.date,
      memo,
    })
    return
  }

  const base = {
    title,
    start: clockLabel(from.minutes),
    // 자정을 넘기면 그날 24:00 까지로 자른다
    end: to.date > from.date ? '24:00' : clockLabel(to.minutes),
    location,
    memo,
    link,
  }
  const rule: Rule = ruleValue
    ? parseRule(ruleValue, from.date)
    : { simplified: false }
  if (rule.simplified) out.simplifiedRepeats += 1
  if (rule.until && rule.until < from.date) {
    out.skipped += 1
    return
  }

  if (rule.days && rule.days.length > 0) {
    for (const day of rule.days) {
      const date = firstOnOrAfter(from.date, day)
      if (rule.until && date > rule.until) continue
      out.timed.push({
        ...base,
        uid: rule.days.length > 1 ? `${uid}#${day}` : uid,
        date,
        day,
        repeat: 'weekly',
        repeatUntil: rule.until,
      })
    }
    return
  }

  out.timed.push({
    ...base,
    uid,
    date: from.date,
    day: weekdayOfKey(from.date),
    repeat: rule.repeat,
    repeatUntil: rule.until,
  })
}

export function parseIcs(text: string): IcsParseResult {
  const out: IcsParseResult = {
    timed: [],
    allDay: [],
    skipped: 0,
    simplifiedRepeats: 0,
  }
  let current: Map<string, Property> | null = null
  let nested = 0
  let index = 0

  for (const line of unfold(text)) {
    const prop = parseProperty(line)
    if (!prop) continue
    if (prop.name === 'BEGIN') {
      const what = prop.value.toUpperCase()
      if (what === 'VEVENT' && !current) current = new Map()
      else if (current) nested += 1 // VALARM 등 하위 블록은 무시
      continue
    }
    if (prop.name === 'END') {
      const what = prop.value.toUpperCase()
      if (current && nested > 0) nested -= 1
      else if (what === 'VEVENT' && current) {
        convertEvent(current, index, out)
        index += 1
        current = null
      }
      continue
    }
    if (current) {
      if (nested === 0 && !current.has(prop.name)) current.set(prop.name, prop)
    } else if (prop.name === 'X-WR-CALNAME') {
      out.calendarName = trimmed(unescapeText(prop.value), 80)
    }
  }
  return out
}

export function looksLikeIcs(text: string): boolean {
  return /BEGIN:VCALENDAR/i.test(text.slice(0, 2000))
}

export type ImportOptions = {
  /** 이 날짜(YYYY-MM-DD) 이후 항목만. 비우면 전부 */
  fromDate?: string
  /** 하루짜리 종일 항목(투두메이트 할 일 등)을 어디에 넣을지 */
  singleDayAllDayAs: 'todo' | 'allDay'
}

export type ImportPlan = {
  schedules: Schedule[]
  allDay: AllDayEvent[]
  todos: Array<{ id: string; text: string; date: string }>
}

/** 같은 파일을 다시 가져와도 중복되지 않게 UID 에서 고정 ID 를 만든다 */
export function importId(uid: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < uid.length; i += 1) {
    const c = uid.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b + c, 0x85ebca6b) ^ (b >>> 13)
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
  return `ics-${hex(a)}${hex(b)}`
}

export function planImport(
  parsed: IcsParseResult,
  options: ImportOptions,
): ImportPlan {
  const from = options.fromDate
  const plan: ImportPlan = { schedules: [], allDay: [], todos: [] }

  for (const item of parsed.timed) {
    if (from) {
      if (item.repeat ? !!item.repeatUntil && item.repeatUntil < from : item.date < from) {
        continue
      }
    }
    plan.schedules.push({
      id: importId(item.uid),
      day: item.day,
      date: item.date,
      start: item.start,
      end: item.end,
      title: item.title,
      ...(item.repeat ? { repeat: item.repeat } : {}),
      ...(item.repeatUntil ? { repeatUntil: item.repeatUntil } : {}),
      ...(item.location ? { location: item.location } : {}),
      ...(item.link ? { link: item.link } : {}),
      ...(item.memo ? { memo: item.memo } : {}),
    })
  }

  for (const item of parsed.allDay) {
    if (from && item.endDate < from) continue
    const id = importId(item.uid)
    if (item.startDate === item.endDate && options.singleDayAllDayAs === 'todo') {
      plan.todos.push({ id, text: item.title, date: item.startDate })
    } else {
      plan.allDay.push({
        id,
        title: item.title,
        startDate: item.startDate,
        endDate: item.endDate,
      })
    }
  }
  return plan
}

/** id 가 같으면 바꾸고, 없으면 뒤에 붙인다 */
export function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const byId = new Map(incoming.map((item) => [item.id, item]))
  const merged = existing.map((item) => {
    const next = byId.get(item.id)
    if (next) byId.delete(item.id)
    return next ?? item
  })
  return [...merged, ...byId.values()]
}
