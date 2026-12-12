/**
 * PinTime 캘린더 전체 → 구독용 iCalendar(.ics).
 * 아이폰 캘린더 등에서 주소로 구독하면 일정이 그대로 보이고 위젯에도 나온다.
 *
 * 반복 일정은 RRULE 로 내보내 기간 제한 없이 이어지게 한다.
 * 시각은 한국 표준시(TZID=Asia/Seoul) 벽시계로 적는다.
 */
import type { AllDayEvent, Day, Schedule } from '../types.ts'
import {
  addDaysToKey,
  escapeIcsText,
  foldIcsLine,
  parseClock,
  utcStamp,
  kstToEpochMs,
  weekdayOfKey,
} from './calendarExport.ts'
import { parseRepeatKind } from './recurrence.ts'
import { SEOUL_TIME_ZONE } from './seoulTime.ts'

const DAY_MIN = 24 * 60
const WEEK: Day[] = ['월', '화', '수', '목', '금', '토', '일']

function compactDate(date: string): string {
  return date.replaceAll('-', '')
}

/** 20261220T140000 — TZID 와 함께 쓰는 현지 시각 */
function localStamp(date: string, minutes: number): string {
  const dayShift = Math.floor(minutes / DAY_MIN)
  const rest = minutes - dayShift * DAY_MIN
  const d = dayShift ? addDaysToKey(date, dayShift) : date
  const hh = String(Math.floor(rest / 60)).padStart(2, '0')
  const mm = String(rest % 60).padStart(2, '0')
  return `${compactDate(d)}T${hh}${mm}00`
}

/** `from` 이후(포함) 처음 오는 해당 요일 */
function firstWeekdayOnOrAfter(from: string, day: Day): string {
  for (let i = 0; i < 7; i += 1) {
    const cur = addDaysToKey(from, i)
    if (weekdayOfKey(cur) === day) return cur
  }
  return from
}

/** `anchor` 가 속한 주(월~일)의 해당 요일 */
function weekdayInWeekOf(anchor: string, day: Day): string {
  const offset = WEEK.indexOf(weekdayOfKey(anchor))
  const monday = addDaysToKey(anchor, -offset)
  return addDaysToKey(monday, Math.max(WEEK.indexOf(day), 0))
}

function monthlyRule(dayOfMonth: number): string {
  if (dayOfMonth <= 28) return `FREQ=MONTHLY;BYMONTHDAY=${dayOfMonth}`
  // 29~31일: 짧은 달은 말일로 당긴다 (앱의 월 반복 규칙과 동일)
  const days = Array.from({ length: dayOfMonth - 27 }, (_, i) => 28 + i)
  return `FREQ=MONTHLY;BYMONTHDAY=${days.join(',')};BYSETPOS=-1`
}

type Recurrence = { firstDate: string; rule: string | null }

/** 앱의 expandSchedulesInRange 규칙을 RRULE 로 옮긴다 */
function recurrenceOf(schedule: Schedule, today: string): Recurrence | null {
  const kind = parseRepeatKind(schedule.repeat)
  const until = schedule.repeatUntil?.trim() || null

  if (kind === 'none' || kind === 'custom') {
    if (schedule.date) return { firstDate: schedule.date, rule: null }
    // 날짜 없는 레거시 일정: 앱에서는 매주 그 요일에 보인다
    return {
      firstDate: weekdayInWeekOf(addDaysToKey(today, -28), schedule.day),
      rule: 'FREQ=WEEKLY',
    }
  }

  const anchor = schedule.date ?? weekdayInWeekOf(today, schedule.day)
  if (until && anchor > until) return null
  const untilPart = until
    ? `;UNTIL=${utcStamp(kstToEpochMs(until, '23:59') + 59_000)}`
    : ''

  if (kind === 'daily') {
    return { firstDate: anchor, rule: `FREQ=DAILY${untilPart}` }
  }
  if (kind === 'weekly') {
    const first = firstWeekdayOnOrAfter(anchor, schedule.day)
    if (until && first > until) return null
    return { firstDate: first, rule: `FREQ=WEEKLY${untilPart}` }
  }
  if (kind === 'monthly') {
    const dayOfMonth = Number(anchor.slice(8, 10))
    return { firstDate: anchor, rule: `${monthlyRule(dayOfMonth)}${untilPart}` }
  }
  return { firstDate: anchor, rule: `FREQ=YEARLY${untilPart}` }
}

function scheduleLines(
  schedule: Schedule,
  stamp: string,
  today: string,
): string[] {
  const recurrence = recurrenceOf(schedule, today)
  if (!recurrence) return []

  const startMin = parseClock(schedule.start)
  let endMin = parseClock(schedule.end)
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) return []
  if (endMin <= startMin) endMin += DAY_MIN

  const lines = [
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(schedule.id)}@pintime`,
    `DTSTAMP:${stamp}`,
    `DTSTART;TZID=${SEOUL_TIME_ZONE}:${localStamp(recurrence.firstDate, startMin)}`,
    `DTEND;TZID=${SEOUL_TIME_ZONE}:${localStamp(recurrence.firstDate, endMin)}`,
    `SUMMARY:${escapeIcsText(schedule.title.trim() || '일정')}`,
  ]
  if (recurrence.rule) lines.push(`RRULE:${recurrence.rule}`)
  if (schedule.location?.trim()) {
    lines.push(`LOCATION:${escapeIcsText(schedule.location.trim())}`)
  }
  if (schedule.memo?.trim()) {
    lines.push(`DESCRIPTION:${escapeIcsText(schedule.memo.trim())}`)
  }
  if (/^https?:\/\/\S+$/i.test(schedule.link?.trim() ?? '')) {
    lines.push(`URL:${schedule.link!.trim()}`)
  }
  lines.push('END:VEVENT')
  return lines
}

function allDayLines(event: AllDayEvent, stamp: string): string[] {
  const valid = /^\d{4}-\d{2}-\d{2}$/
  if (!valid.test(event.startDate) || !valid.test(event.endDate)) return []
  const end = event.endDate < event.startDate ? event.startDate : event.endDate
  return [
    'BEGIN:VEVENT',
    `UID:allday-${escapeIcsText(event.id)}@pintime`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compactDate(event.startDate)}`,
    // DTEND 는 제외(exclusive) 날짜
    `DTEND;VALUE=DATE:${compactDate(addDaysToKey(end, 1))}`,
    `SUMMARY:${escapeIcsText(event.title.trim() || '하루 종일')}`,
    'END:VEVENT',
  ]
}

/**
 * @param today 날짜 없는 일정의 기준일 (KST, YYYY-MM-DD)
 * @param now DTSTAMP. 같은 내용이면 같은 결과가 나오게 호출 쪽에서 고정할 수 있다
 */
export function buildCalendarFeedIcs(
  schedules: Schedule[],
  allDay: AllDayEvent[],
  today: string,
  now: Date = new Date(),
): string {
  const stamp = utcStamp(now.getTime())
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PinTime//PinTime Calendar//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:PinTime',
    `X-WR-TIMEZONE:${SEOUL_TIME_ZONE}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT30M',
    'X-PUBLISHED-TTL:PT30M',
    'BEGIN:VTIMEZONE',
    `TZID:${SEOUL_TIME_ZONE}`,
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0900',
    'TZOFFSETTO:+0900',
    'TZNAME:KST',
    'END:STANDARD',
    'END:VTIMEZONE',
  ]
  for (const schedule of schedules) {
    lines.push(...scheduleLines(schedule, stamp, today))
  }
  for (const event of allDay) lines.push(...allDayLines(event, stamp))
  lines.push('END:VCALENDAR')
  return lines.map(foldIcsLine).join('\r\n') + '\r\n'
}
