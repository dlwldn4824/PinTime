import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Schedule } from '../types.ts'
import { buildCalendarFeedIcs } from './calendarFeedIcs.ts'

const NOW = new Date('2026-12-13T00:00:00Z')
const TODAY = '2026-12-13' // 일요일

function base(over: Partial<Schedule>): Schedule {
  return { id: 's1', day: '일', start: '14:00', end: '15:30', title: '회의', ...over }
}

function eventOf(ics: string, uid: string): string[] {
  const lines = ics.replace(/\r\n /g, '').split('\r\n')
  const at = lines.indexOf(`UID:${uid}`)
  assert.ok(at > 0, `missing ${uid}`)
  return lines.slice(at - 1, lines.indexOf('END:VEVENT', at) + 1)
}

describe('buildCalendarFeedIcs', () => {
  it('wraps events in a calendar with a Seoul timezone', () => {
    const ics = buildCalendarFeedIcs([], [], TODAY, NOW)
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'))
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
    assert.ok(ics.includes('X-WR-CALNAME:PinTime\r\n'))
    assert.ok(ics.includes('TZID:Asia/Seoul\r\n'))
    assert.ok(!ics.includes('BEGIN:VEVENT'))
  })

  it('writes a one-off schedule in local Seoul time with extras', () => {
    const ics = buildCalendarFeedIcs(
      [
        base({
          date: '2026-12-20',
          location: '도서관, 3층',
          memo: '자료 준비\n노트북',
          link: 'https://example.com/a',
        }),
      ],
      [],
      TODAY,
      NOW,
    )
    assert.deepEqual(eventOf(ics, 's1@pintime'), [
      'BEGIN:VEVENT',
      'UID:s1@pintime',
      'DTSTAMP:20261213T000000Z',
      'DTSTART;TZID=Asia/Seoul:20261220T140000',
      'DTEND;TZID=Asia/Seoul:20261220T153000',
      'SUMMARY:회의',
      'LOCATION:도서관\\, 3층',
      'DESCRIPTION:자료 준비\\n노트북',
      'URL:https://example.com/a',
      'END:VEVENT',
    ])
  })

  it('maps repeats to RRULE with an inclusive UNTIL', () => {
    const ics = buildCalendarFeedIcs(
      [
        base({ id: 'd', date: '2026-12-20', repeat: 'daily', repeatUntil: '2026-12-31' }),
        // 앵커(일요일)와 요일(수요일)이 다르면 첫 수요일부터
        base({ id: 'w', date: '2026-12-20', day: '수', repeat: 'weekly' }),
        base({ id: 'y', date: '2026-12-25', repeat: '매년' }),
      ],
      [],
      TODAY,
      NOW,
    )
    // 12/31 23:59:59 KST = 14:59:59Z
    assert.ok(eventOf(ics, 'd@pintime').includes('RRULE:FREQ=DAILY;UNTIL=20261231T145959Z'))
    const weekly = eventOf(ics, 'w@pintime')
    assert.ok(weekly.includes('DTSTART;TZID=Asia/Seoul:20261223T140000'))
    assert.ok(weekly.includes('RRULE:FREQ=WEEKLY'))
    assert.ok(eventOf(ics, 'y@pintime').includes('RRULE:FREQ=YEARLY'))
  })

  it('clamps month-end monthly repeats to the last day', () => {
    const ics = buildCalendarFeedIcs(
      [
        base({ id: 'm15', date: '2026-12-15', repeat: 'monthly' }),
        base({ id: 'm31', date: '2026-12-31', repeat: 'monthly' }),
      ],
      [],
      TODAY,
      NOW,
    )
    assert.ok(eventOf(ics, 'm15@pintime').includes('RRULE:FREQ=MONTHLY;BYMONTHDAY=15'))
    assert.ok(
      eventOf(ics, 'm31@pintime').includes(
        'RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1',
      ),
    )
  })

  it('treats undated legacy schedules as weekly from four weeks back', () => {
    const ics = buildCalendarFeedIcs([base({ id: 'l', day: '화' })], [], TODAY, NOW)
    const legacy = eventOf(ics, 'l@pintime')
    // 2026-11-15(일)이 속한 주의 화요일 = 11/10
    assert.ok(legacy.includes('DTSTART;TZID=Asia/Seoul:20261110T140000'))
    assert.ok(legacy.includes('RRULE:FREQ=WEEKLY'))
  })

  it('skips repeats that end before they start and rolls overnight ends', () => {
    const ics = buildCalendarFeedIcs(
      [
        base({ id: 'gone', date: '2026-12-20', repeat: 'weekly', repeatUntil: '2026-12-01' }),
        base({ id: 'night', date: '2026-12-20', start: '23:00', end: '01:00' }),
      ],
      [],
      TODAY,
      NOW,
    )
    assert.ok(!ics.includes('UID:gone@pintime'))
    assert.ok(eventOf(ics, 'night@pintime').includes('DTEND;TZID=Asia/Seoul:20261221T010000'))
  })

  it('writes all-day events with an exclusive end date', () => {
    const ics = buildCalendarFeedIcs(
      [],
      [{ id: 'trip', title: '여행', startDate: '2026-12-30', endDate: '2027-01-02' }],
      TODAY,
      NOW,
    )
    const trip = eventOf(ics, 'allday-trip@pintime')
    assert.ok(trip.includes('DTSTART;VALUE=DATE:20261230'))
    assert.ok(trip.includes('DTEND;VALUE=DATE:20270103'))
  })
})
