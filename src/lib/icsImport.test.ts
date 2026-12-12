import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildCalendarFeedIcs } from './calendarFeedIcs.ts'
import {
  importId,
  looksLikeIcs,
  mergeById,
  parseIcs,
  planImport,
} from './icsImport.ts'

function cal(...events: string[][]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'X-WR-CALNAME:투두메이트',
    ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']),
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}

describe('parseIcs', () => {
  it('reads all-day todos and timed events like a todo feed', () => {
    const out = parseIcs(
      cal(
        [
          'UID:t1',
          'SUMMARY:[운동] 아침 러닝 30분',
          'DTSTART;VALUE=DATE:20261102',
          'DESCRIPTION:한강 5km',
        ],
        [
          'UID:t2',
          'SUMMARY:[업무] 주간 회의 준비',
          'DTSTART;TZID=Asia/Seoul:20261102T093000',
          'DTEND;TZID=Asia/Seoul:20261102T100000',
        ],
      ),
    )
    assert.equal(out.calendarName, '투두메이트')
    assert.deepEqual(out.allDay, [
      {
        uid: 't1',
        title: '[운동] 아침 러닝 30분',
        startDate: '2026-11-02',
        endDate: '2026-11-02',
        memo: '한강 5km',
      },
    ])
    assert.equal(out.timed.length, 1)
    assert.deepEqual(
      { ...out.timed[0] },
      {
        title: '[업무] 주간 회의 준비',
        start: '09:30',
        end: '10:00',
        location: undefined,
        memo: undefined,
        link: undefined,
        uid: 't2',
        date: '2026-11-02',
        day: '월',
        repeat: undefined,
        repeatUntil: undefined,
      },
    )
  })

  it('converts UTC and other time zones to Seoul time', () => {
    const out = parseIcs(
      cal(
        ['UID:u', 'SUMMARY:utc', 'DTSTART:20261220T050000Z', 'DTEND:20261220T063000Z'],
        // 뉴욕 12/19 20:00 (EST, UTC-5) = 서울 12/20 10:00
        [
          'UID:ny',
          'SUMMARY:ny',
          'DTSTART;TZID=America/New_York:20261219T200000',
          'DURATION:PT45M',
        ],
        // 알 수 없는 타임존 이름은 한국 시각으로
        ['UID:win', 'SUMMARY:win', 'DTSTART;TZID=Korea Standard Time:20261220T130000'],
      ),
    )
    const by = Object.fromEntries(out.timed.map((t) => [t.uid, t]))
    assert.deepEqual([by.u.date, by.u.start, by.u.end], ['2026-12-20', '14:00', '15:30'])
    assert.deepEqual([by.ny.date, by.ny.start, by.ny.end], ['2026-12-20', '10:00', '10:45'])
    assert.deepEqual([by.win.date, by.win.start, by.win.end], ['2026-12-20', '13:00', '14:00'])
  })

  it('unfolds lines, unescapes text and ignores alarms', () => {
    const out = parseIcs(
      cal([
        'UID:f',
        'SUMMARY:긴 제목\\, 쉼표와 줄바',
        ' 꿈',
        'DESCRIPTION:첫 줄\\n둘째 줄',
        'LOCATION:도서관\\; 3층 C:\\\\자료',
        'URL:https://example.com/x',
        'DTSTART:20261220T050000Z',
        'BEGIN:VALARM',
        'TRIGGER:-PT10M',
        'DESCRIPTION:알림',
        'END:VALARM',
      ]),
    )
    const [e] = out.timed
    assert.equal(e.title, '긴 제목, 쉼표와 줄바꿈')
    assert.equal(e.memo, '첫 줄\n둘째 줄')
    assert.equal(e.location, '도서관; 3층 C:\\자료')
    assert.equal(e.link, 'https://example.com/x')
  })

  it('maps simple repeats and splits weekly multi-day rules', () => {
    const out = parseIcs(
      cal(
        // 2026-12-14 는 월요일
        [
          'UID:class',
          'SUMMARY:수업',
          'DTSTART;TZID=Asia/Seoul:20261214T090000',
          'DTEND;TZID=Asia/Seoul:20261214T103000',
          'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261231T145959Z',
        ],
        ['UID:pay', 'SUMMARY:월세', 'DTSTART:20261225T010000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=25'],
        ['UID:odd', 'SUMMARY:격주', 'DTSTART:20261225T010000Z', 'RRULE:FREQ=WEEKLY;INTERVAL=2'],
      ),
    )
    const by = Object.fromEntries(out.timed.map((t) => [t.uid, t]))
    assert.deepEqual(
      [by['class#월'].date, by['class#월'].repeat, by['class#월'].repeatUntil],
      ['2026-12-14', 'weekly', '2026-12-31'],
    )
    assert.deepEqual([by['class#수'].date, by['class#수'].day], ['2026-12-16', '수'])
    assert.equal(by.pay.repeat, 'monthly')
    assert.equal(by.odd.repeat, undefined)
    assert.equal(out.simplifiedRepeats, 1)
  })

  it('handles multi-day spans, midnight ends and skipped entries', () => {
    const out = parseIcs(
      cal(
        ['UID:trip', 'SUMMARY:여행', 'DTSTART;VALUE=DATE:20261230', 'DTEND;VALUE=DATE:20270103'],
        ['UID:camp', 'SUMMARY:합숙', 'DTSTART:20261220T010000Z', 'DTEND:20261222T030000Z'],
        ['UID:late', 'SUMMARY:야간', 'DTSTART:20261220T130000Z', 'DTEND:20261220T160000Z'],
        ['UID:gone', 'SUMMARY:취소', 'DTSTART:20261220T010000Z', 'STATUS:CANCELLED'],
        ['UID:none', 'SUMMARY:시작 없음'],
      ),
    )
    const days = Object.fromEntries(out.allDay.map((a) => [a.uid, a]))
    assert.deepEqual([days.trip.startDate, days.trip.endDate], ['2026-12-30', '2027-01-02'])
    assert.deepEqual([days.camp.startDate, days.camp.endDate], ['2026-12-20', '2026-12-22'])
    // 22:00–01:00 KST → 그날 24:00 까지
    assert.deepEqual([out.timed[0].start, out.timed[0].end], ['22:00', '24:00'])
    assert.equal(out.skipped, 2)
  })

  it('round-trips a PinTime feed', () => {
    const ics = buildCalendarFeedIcs(
      [
        { id: 'a', day: '일', date: '2026-12-20', start: '14:00', end: '15:30', title: '회의', repeat: 'weekly', repeatUntil: '2026-12-31' },
        { id: 'b', day: '목', date: '2026-12-31', start: '10:00', end: '11:00', title: '말일', repeat: 'monthly' },
      ],
      [{ id: 'c', title: '여행', startDate: '2026-12-30', endDate: '2027-01-02' }],
      '2026-12-13',
    )
    const out = parseIcs(ics)
    const a = out.timed.find((t) => t.uid === 'a@pintime')!
    assert.deepEqual(
      [a.date, a.start, a.end, a.repeat, a.repeatUntil],
      ['2026-12-20', '14:00', '15:30', 'weekly', '2026-12-31'],
    )
    // 말일 반복(BYSETPOS)은 단순 규칙이 아니라 첫 회만
    assert.equal(out.timed.find((t) => t.uid === 'b@pintime')!.repeat, undefined)
    assert.deepEqual(
      [out.allDay[0].startDate, out.allDay[0].endDate],
      ['2026-12-30', '2027-01-02'],
    )
  })
})

describe('planImport', () => {
  const parsed = parseIcs(
    cal(
      ['UID:old', 'SUMMARY:지난 할 일', 'DTSTART;VALUE=DATE:20261101'],
      ['UID:new', 'SUMMARY:다음 할 일', 'DTSTART;VALUE=DATE:20261220'],
      ['UID:trip', 'SUMMARY:여행', 'DTSTART;VALUE=DATE:20261230', 'DTEND;VALUE=DATE:20270103'],
      ['UID:past', 'SUMMARY:지난 회의', 'DTSTART:20261101T010000Z'],
      ['UID:rep', 'SUMMARY:매주', 'DTSTART:20261101T010000Z', 'RRULE:FREQ=WEEKLY'],
    ),
  )

  it('sends single-day all-day items to todos and filters by date', () => {
    const plan = planImport(parsed, { fromDate: '2026-12-13', singleDayAllDayAs: 'todo' })
    assert.deepEqual(plan.todos, [{ id: importId('new'), text: '다음 할 일', date: '2026-12-20' }])
    assert.deepEqual(plan.allDay.map((a) => a.title), ['여행'])
    // 끝나지 않는 반복은 과거에 시작했어도 남긴다
    assert.deepEqual(plan.schedules.map((s) => s.title), ['매주'])
    assert.equal(plan.schedules[0].repeat, 'weekly')
  })

  it('keeps everything as calendar events when asked', () => {
    const plan = planImport(parsed, { singleDayAllDayAs: 'allDay' })
    assert.equal(plan.todos.length, 0)
    assert.equal(plan.allDay.length, 3)
    assert.equal(plan.schedules.length, 2)
  })

  it('makes stable ids so re-importing replaces instead of duplicating', () => {
    assert.equal(importId('abc'), importId('abc'))
    assert.notEqual(importId('abc'), importId('abd'))
    assert.match(importId('abc'), /^ics-[0-9a-f]{16}$/)
    const merged = mergeById(
      [{ id: 'x', v: 1 }, { id: importId('abc'), v: 1 }],
      [{ id: importId('abc'), v: 2 }, { id: 'y', v: 3 }],
    )
    assert.deepEqual(merged.map((m) => [m.id === 'x' || m.id === 'y' ? m.id : 'abc', m.v]), [
      ['x', 1],
      ['abc', 2],
      ['y', 3],
    ])
  })

  it('detects calendar text', () => {
    assert.ok(looksLikeIcs('BEGIN:VCALENDAR\r\nVERSION:2.0'))
    assert.ok(!looksLikeIcs('{"source":"PinTime"}'))
  })
})
