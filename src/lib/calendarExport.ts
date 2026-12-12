/**
 * 외부 캘린더(Google · Apple · Outlook 등)와 주고받는 순수 변환 함수.
 *
 * PinTime 슬롯은 타임존 없는 벽시계 시각이라, 외부로 나갈 때는
 * 앱 전역 기준인 한국 표준시(UTC+9, 서머타임 없음)로 해석한다.
 * node --test 로 직접 돌릴 수 있게 런타임 import 는 .ts 확장자로만 둔다.
 */
import type { Day, Schedule } from '../types.ts'
import { SEOUL_TIME_ZONE } from './seoulTime.ts'

const KST_OFFSET_MIN = 9 * 60
const MIN_MS = 60_000
const DAY_MIN = 24 * 60
const JS_WEEKDAY: Day[] = ['일', '월', '화', '수', '목', '금', '토']

export type ExportEvent = {
  /** 같은 일정을 다시 내보내도 중복되지 않게 하는 고정 ID */
  uid: string
  title: string
  /** YYYY-MM-DD (KST) */
  date: string
  /** HH:MM (KST) */
  start: string
  /** HH:MM (KST). 24:00 이면 다음 날 자정 */
  end: string
  description?: string
  location?: string
  url?: string
}

/** freeBusy 가 돌려주는 바쁜 구간. start 포함, end 제외 */
export type BusyRange = { start: string; end: string }

export function parseClock(label: string): number {
  const [h, m = '0'] = label.split(':')
  return Number(h) * 60 + Number(m)
}

function pad(n: number, len = 2): string {
  return String(n).padStart(len, '0')
}

export function clockLabel(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

/** KST 날짜 + 시각 → epoch ms */
export function kstToEpochMs(date: string, time: string): number {
  const [y, mo, d] = date.split('-').map(Number)
  const minutes = parseClock(time)
  return Date.UTC(y, mo - 1, d) + (minutes - KST_OFFSET_MIN) * MIN_MS
}

/** epoch ms → KST 날짜 키와 자정 기준 분 */
export function epochMsToKst(ms: number): { date: string; minutes: number } {
  const shifted = new Date(ms + KST_OFFSET_MIN * MIN_MS)
  return {
    date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  }
}

export function addDaysToKey(date: string, days: number): string {
  const [y, mo, d] = date.split('-').map(Number)
  const next = new Date(Date.UTC(y, mo - 1, d + days))
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

export function weekdayOfKey(date: string): Day {
  const [y, mo, d] = date.split('-').map(Number)
  return JS_WEEKDAY[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]
}

/** 20261220T050000Z — iCalendar · Google 템플릿 링크 공용 UTC 표기 */
export function utcStamp(ms: number): string {
  const d = new Date(ms)
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  )
}

/** 2026-12-20T14:00:00+09:00 — Google Calendar API 용 */
export function kstRfc3339(date: string, time: string): string {
  const { date: d, minutes } = epochMsToKst(kstToEpochMs(date, time))
  return `${d}T${clockLabel(minutes)}:00+09:00`
}

function eventBounds(event: ExportEvent): { startMs: number; endMs: number } {
  const startMs = kstToEpochMs(event.date, event.start)
  let endMs = kstToEpochMs(event.date, event.end)
  if (endMs <= startMs) endMs += DAY_MIN * MIN_MS
  return { startMs, endMs }
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

/** RFC 5545: 한 줄 75옥텟 초과 시 CRLF + 공백으로 접는다 (멀티바이트 문자는 쪼개지 않음) */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder()
  const parts: string[] = []
  let current = ''
  let bytes = 0
  for (const ch of line) {
    const size = encoder.encode(ch).length
    const limit = parts.length === 0 ? 75 : 74
    if (bytes + size > limit) {
      parts.push(current)
      current = ch
      bytes = size
    } else {
      current += ch
      bytes += size
    }
  }
  parts.push(current)
  return parts.join('\r\n ')
}

/** 단일 일정 .ics 본문. `now` 는 DTSTAMP 테스트용 */
export function buildIcs(event: ExportEvent, now: Date = new Date()): string {
  const { startMs, endMs } = eventBounds(event)
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PinTime//PinTime Calendar//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(event.uid)}`,
    `DTSTAMP:${utcStamp(now.getTime())}`,
    `DTSTART:${utcStamp(startMs)}`,
    `DTEND:${utcStamp(endMs)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
  ]
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`)
  }
  if (event.location) lines.push(`LOCATION:${escapeIcsText(event.location)}`)
  if (event.url) lines.push(`URL:${event.url}`)
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return lines.map(foldIcsLine).join('\r\n') + '\r\n'
}

/** 로그인·권한 없이 Google 캘린더 새 일정 화면을 채워서 여는 링크 */
export function googleCalendarTemplateUrl(event: ExportEvent): string {
  const { startMs, endMs } = eventBounds(event)
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${utcStamp(startMs)}/${utcStamp(endMs)}`,
    ctz: SEOUL_TIME_ZONE,
  })
  const details = [event.description, event.url].filter(Boolean).join('\n')
  if (details) params.set('details', details)
  if (event.location) params.set('location', event.location)
  return `https://calendar.google.com/calendar/render?${params.toString()}`
}

/** Google Calendar API events.insert 본문 */
export function googleEventBody(event: ExportEvent): Record<string, unknown> {
  const { startMs, endMs } = eventBounds(event)
  const start = epochMsToKst(startMs)
  const end = epochMsToKst(endMs)
  const description = [event.description, event.url].filter(Boolean).join('\n')
  return {
    summary: event.title,
    ...(description ? { description } : {}),
    ...(event.location ? { location: event.location } : {}),
    start: {
      dateTime: kstRfc3339(start.date, clockLabel(start.minutes)),
      timeZone: SEOUL_TIME_ZONE,
    },
    end: {
      dateTime: kstRfc3339(end.date, clockLabel(end.minutes)),
      timeZone: SEOUL_TIME_ZONE,
    },
  }
}

/** 날짜 키 목록 전체를 덮는 조회 구간 (첫날 00:00 ~ 마지막 날 다음 자정, KST) */
export function kstWindowForDates(
  dates: string[],
): { timeMin: string; timeMax: string } | null {
  if (dates.length === 0) return null
  const sorted = [...dates].sort()
  return {
    timeMin: kstRfc3339(sorted[0], '00:00'),
    timeMax: kstRfc3339(addDaysToKey(sorted[sorted.length - 1], 1), '00:00'),
  }
}

/** `from` 부터 연속 `count` 일의 날짜 키 */
export function consecutiveDateKeys(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDaysToKey(from, i))
}

/**
 * 바쁜 구간 → PinTime Schedule 조각.
 * 자정을 넘으면 날짜별로 쪼개고, 조율 표 칸에 맞게 시작은 내림·끝은 올림한다.
 */
export function busyRangesToSchedules(
  ranges: BusyRange[],
  stepMin: number,
  title = 'Google 캘린더',
): Array<Omit<Schedule, 'id'>> {
  const out: Array<Omit<Schedule, 'id'>> = []
  for (const range of ranges) {
    const startMs = Date.parse(range.start)
    const endMs = Date.parse(range.end)
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      continue
    }
    let cursor = epochMsToKst(startMs)
    const last = epochMsToKst(endMs)
    let guard = 0
    while (guard < 400) {
      guard += 1
      const sameDay = cursor.date === last.date
      const from = Math.floor(cursor.minutes / stepMin) * stepMin
      const until = sameDay
        ? Math.min(Math.ceil(last.minutes / stepMin) * stepMin, DAY_MIN)
        : DAY_MIN
      if (until > from) {
        out.push({
          day: weekdayOfKey(cursor.date),
          date: cursor.date,
          start: clockLabel(from),
          end: clockLabel(until),
          title,
        })
      }
      if (sameDay) break
      cursor = { date: addDaysToKey(cursor.date, 1), minutes: 0 }
    }
  }
  return out
}
