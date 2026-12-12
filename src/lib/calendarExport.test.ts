import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildIcs,
  busyRangesToSchedules,
  consecutiveDateKeys,
  epochMsToKst,
  googleCalendarTemplateUrl,
  googleEventBody,
  kstRfc3339,
  kstToEpochMs,
  kstWindowForDates,
  utcStamp,
} from './calendarExport.ts'

const event = {
  uid: 'room1-2026-12-20@14:00-60@pintime',
  title: '팀플 회의; 1차, 최종',
  date: '2026-12-20',
  start: '14:00',
  end: '15:00',
  description: '조율 방 확정\n지우',
}

describe('KST conversion', () => {
  it('maps KST wall clock to UTC', () => {
    assert.equal(utcStamp(kstToEpochMs('2026-12-20', '14:00')), '20261220T050000Z')
    // 00:30 KST 는 UTC 로 전날
    assert.equal(utcStamp(kstToEpochMs('2026-01-01', '00:30')), '20251231T153000Z')
  })

  it('round-trips through epoch', () => {
    const ms = kstToEpochMs('2026-02-28', '23:30')
    assert.deepEqual(epochMsToKst(ms), { date: '2026-02-28', minutes: 23 * 60 + 30 })
  })

  it('formats RFC3339 with +09:00 and rolls 24:00 to next day', () => {
    assert.equal(kstRfc3339('2026-12-20', '14:00'), '2026-12-20T14:00:00+09:00')
    assert.equal(kstRfc3339('2026-12-31', '24:00'), '2027-01-01T00:00:00+09:00')
  })
})

describe('buildIcs', () => {
  const ics = buildIcs(event, new Date('2026-12-13T00:00:00Z'))

  it('uses CRLF and UTC times', () => {
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
    assert.ok(!/[^\r]\n/.test(ics))
    assert.ok(ics.includes('DTSTART:20261220T050000Z\r\n'))
    assert.ok(ics.includes('DTEND:20261220T060000Z\r\n'))
    assert.ok(ics.includes('DTSTAMP:20261213T000000Z\r\n'))
  })

  it('escapes text values', () => {
    assert.ok(ics.includes('SUMMARY:팀플 회의\\; 1차\\, 최종\r\n'))
    assert.ok(ics.includes('DESCRIPTION:조율 방 확정\\n지우\r\n'))
  })

  it('folds lines over 75 octets without splitting characters', () => {
    const long = buildIcs({ ...event, title: '가'.repeat(60) })
    const encoder = new TextEncoder()
    for (const line of long.split('\r\n')) {
      assert.ok(encoder.encode(line).length <= 75, line)
    }
    const unfolded = long.replace(/\r\n /g, '')
    assert.ok(unfolded.includes(`SUMMARY:${'가'.repeat(60)}\r\n`))
  })

  it('ends the next day when end is 24:00', () => {
    const late = buildIcs({ ...event, start: '23:00', end: '24:00' })
    assert.ok(late.includes('DTSTART:20261220T140000Z'))
    assert.ok(late.includes('DTEND:20261220T150000Z'))
  })
})

describe('Google links and bodies', () => {
  it('builds a template URL', () => {
    const url = new URL(googleCalendarTemplateUrl(event))
    assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/render')
    assert.equal(url.searchParams.get('action'), 'TEMPLATE')
    assert.equal(url.searchParams.get('text'), event.title)
    assert.equal(url.searchParams.get('dates'), '20261220T050000Z/20261220T060000Z')
    assert.equal(url.searchParams.get('details'), event.description)
  })

  it('builds an events.insert body in Seoul time', () => {
    assert.deepEqual(googleEventBody(event), {
      summary: event.title,
      description: event.description,
      start: { dateTime: '2026-12-20T14:00:00+09:00', timeZone: 'Asia/Seoul' },
      end: { dateTime: '2026-12-20T15:00:00+09:00', timeZone: 'Asia/Seoul' },
    })
  })
})

describe('free/busy window', () => {
  it('covers first day start to day after last', () => {
    assert.deepEqual(kstWindowForDates(['2026-12-22', '2026-12-20']), {
      timeMin: '2026-12-20T00:00:00+09:00',
      timeMax: '2026-12-23T00:00:00+09:00',
    })
    assert.equal(kstWindowForDates([]), null)
  })

  it('lists consecutive days across a month end', () => {
    assert.deepEqual(consecutiveDateKeys('2026-12-30', 3), [
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ])
  })
})

describe('busyRangesToSchedules', () => {
  it('converts UTC busy ranges to KST and snaps to the grid', () => {
    // 14:15–15:10 KST → 14:00–15:30
    const out = busyRangesToSchedules(
      [{ start: '2026-12-20T05:15:00Z', end: '2026-12-20T06:10:00Z' }],
      30,
    )
    assert.deepEqual(out, [
      { day: '일', date: '2026-12-20', start: '14:00', end: '15:30', title: 'Google 캘린더' },
    ])
  })

  it('splits ranges that cross midnight', () => {
    // 22:00 KST 12/20 → 01:00 KST 12/21
    const out = busyRangesToSchedules(
      [{ start: '2026-12-20T22:00:00+09:00', end: '2026-12-21T01:00:00+09:00' }],
      30,
    )
    assert.deepEqual(
      out.map(({ date, day, start, end }) => ({ date, day, start, end })),
      [
        { date: '2026-12-20', day: '일', start: '22:00', end: '24:00' },
        { date: '2026-12-21', day: '월', start: '00:00', end: '01:00' },
      ],
    )
  })

  it('does not emit an empty piece when a range ends exactly at midnight', () => {
    const out = busyRangesToSchedules(
      [{ start: '2026-12-20T23:00:00+09:00', end: '2026-12-21T00:00:00+09:00' }],
      30,
    )
    assert.deepEqual(
      out.map(({ date, start, end }) => ({ date, start, end })),
      [{ date: '2026-12-20', start: '23:00', end: '24:00' }],
    )
  })

  it('marks whole days for multi-day busy blocks', () => {
    const out = busyRangesToSchedules(
      [{ start: '2026-12-20T00:00:00+09:00', end: '2026-12-22T00:00:00+09:00' }],
      30,
    )
    assert.deepEqual(
      out.map(({ date, start, end }) => ({ date, start, end })),
      [
        { date: '2026-12-20', start: '00:00', end: '24:00' },
        { date: '2026-12-21', start: '00:00', end: '24:00' },
      ],
    )
  })

  it('ignores invalid or empty ranges', () => {
    assert.deepEqual(
      busyRangesToSchedules(
        [
          { start: 'nope', end: '2026-12-20T06:00:00Z' },
          { start: '2026-12-20T06:00:00Z', end: '2026-12-20T06:00:00Z' },
        ],
        30,
      ),
      [],
    )
  })
})
