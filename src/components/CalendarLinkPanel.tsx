import { CalendarSync, Check, Copy, FileUp, Smartphone } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useCalendar } from '../context/CalendarContext'
import {
  calendarFeedErrorMessage,
  calendarFeedUrls,
  disableCalendarFeed,
  enableCalendarFeed,
  loadFeedToken,
  refreshCalendarFeed,
} from '../lib/calendarFeed'
import {
  type IcsParseResult,
  looksLikeIcs,
  mergeById,
  parseIcs,
  planImport,
} from '../lib/icsImport'
import { loadTodos, saveTodos } from '../lib/todos'
import { toDateKey } from '../types'

const SECTION =
  'rounded-2xl border border-[var(--line)] bg-white p-4 shadow-sm'
const PRIMARY =
  'inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--tomato)] px-3.5 py-2.5 text-sm font-semibold text-white hover:bg-[var(--tomato-deep)] disabled:cursor-not-allowed disabled:opacity-50'
const SECONDARY =
  'inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50'

/** 아이폰 캘린더·위젯에 PinTime 일정을 띄우는 구독 주소 */
function FeedSection() {
  const { configured, user } = useAuth()
  const { schedules, allDay } = useCalendar()
  /** undefined = 확인 중 */
  const [token, setToken] = useState<string | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const calendarRef = useRef({ schedules, allDay })
  calendarRef.current = { schedules, allDay }

  useEffect(() => {
    if (!user) {
      setToken(null)
      return
    }
    let cancelled = false
    setToken(undefined)
    loadFeedToken()
      .then((found) => {
        if (cancelled) return
        setToken(found)
        // 다른 기기에서 켠 구독이면 이 기기의 최신 일정으로 맞춘다
        if (found) void refreshCalendarFeed(calendarRef.current).catch(() => {})
      })
      .catch(() => {
        if (!cancelled) setToken(null)
      })
    return () => {
      cancelled = true
    }
  }, [user])

  const urls = token ? calendarFeedUrls(token) : null

  const handleEnable = async () => {
    setBusy(true)
    setMessage(null)
    try {
      setToken(await enableCalendarFeed(calendarRef.current))
      setMessage('구독 주소를 만들었어요')
    } catch (err) {
      setMessage(calendarFeedErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDisable = async () => {
    if (
      !window.confirm(
        '구독 주소를 끌까요?\n이미 추가한 캘린더에서는 PinTime 일정이 더 이상 갱신되지 않아요.',
      )
    ) {
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      await disableCalendarFeed()
      setToken(null)
      setMessage('구독 주소를 껐어요 · 기존 주소는 더 이상 열리지 않아요')
    } catch (err) {
      setMessage(calendarFeedErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCopy = async () => {
    if (!urls) return
    try {
      await navigator.clipboard.writeText(urls.https)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setMessage('복사에 실패했어요 · 주소를 길게 눌러 복사해 주세요')
    }
  }

  return (
    <section className={SECTION}>
      <div className="flex items-center gap-2">
        <Smartphone size={16} className="text-[var(--tomato)]" />
        <h2 className="text-sm font-bold text-[var(--ink)]">
          아이폰 캘린더 · 위젯에 연결
        </h2>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
        구독 주소를 아이폰 캘린더에 추가하면 PinTime 일정이 기본 캘린더 앱과
        홈 화면 캘린더 위젯에 함께 보여요. 앱을 따로 설치하지 않아도 됩니다.
      </p>

      {!configured || !user ? (
        <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
          위 계정에서 로그인하면 구독 주소를 만들 수 있어요.
        </p>
      ) : token === undefined ? (
        <p className="mt-3 text-xs text-[var(--muted)]">확인하는 중…</p>
      ) : urls ? (
        <>
          <p className="mt-3 break-all rounded-xl bg-slate-50 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-slate-700 ring-1 ring-slate-200">
            {urls.https}
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <a href={urls.webcal} className={PRIMARY}>
              <CalendarSync size={15} />
              캘린더에 구독 추가
            </a>
            <button type="button" onClick={handleCopy} className={SECONDARY}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? '복사 완료' : '주소 복사'}
            </button>
          </div>
          <ol className="mt-3 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-600">
            <li>아이폰에서 「캘린더에 구독 추가」를 누르고 구독을 확인해요.</li>
            <li>
              홈 화면을 길게 눌러 + → 캘린더 위젯을 올리면 PinTime 일정이
              나와요.
            </li>
            <li>
              바꾼 일정은 아이폰이 주기적으로 받아 와서 조금 늦게 보일 수
              있어요.
            </li>
          </ol>
          <p className="mt-2 text-[11px] leading-relaxed text-amber-700">
            이 주소를 아는 사람은 내 일정 제목·시간·장소·메모를 볼 수 있어요.
            다른 사람에게 보내지 마세요.
          </p>
          <button
            type="button"
            onClick={handleDisable}
            disabled={busy}
            className="mt-2 text-[11px] font-semibold text-rose-600 hover:text-rose-700 disabled:opacity-50"
          >
            구독 주소 끄기
          </button>
        </>
      ) : (
        <>
          <p className="mt-3 text-[11px] leading-relaxed text-amber-700">
            주소를 아는 사람은 내 일정 제목·시간·장소·메모를 볼 수 있어요.
            언제든 끌 수 있습니다.
          </p>
          <button
            type="button"
            onClick={handleEnable}
            disabled={busy}
            className={`mt-2 w-full ${PRIMARY}`}
          >
            <CalendarSync size={15} />
            {busy ? '만드는 중…' : '구독 주소 만들기'}
          </button>
        </>
      )}

      {message && (
        <p className="mt-2 text-xs font-medium text-slate-700" role="status">
          {message}
        </p>
      )}
    </section>
  )
}

/** 투두메이트 구독 캘린더·다른 캘린더의 .ics 를 PinTime 으로 옮긴다 */
function ImportSection() {
  const { setSchedules, setAllDay } = useCalendar()
  const [parsed, setParsed] = useState<IcsParseResult | null>(null)
  const [fileName, setFileName] = useState('')
  const [futureOnly, setFutureOnly] = useState(true)
  const [singleDayAs, setSingleDayAs] = useState<'todo' | 'allDay'>('todo')
  const [pasted, setPasted] = useState('')
  const [message, setMessage] = useState<string | null>(null)

  const plan = useMemo(
    () =>
      parsed
        ? planImport(parsed, {
            fromDate: futureOnly ? toDateKey(new Date()) : undefined,
            singleDayAllDayAs: singleDayAs,
          })
        : null,
    [parsed, futureOnly, singleDayAs],
  )
  const total = plan
    ? plan.schedules.length + plan.allDay.length + plan.todos.length
    : 0

  const readText = (text: string, label: string) => {
    setMessage(null)
    if (!looksLikeIcs(text)) {
      setParsed(null)
      setFileName('')
      setMessage('캘린더(.ics) 형식이 아니에요')
      return
    }
    setParsed(parseIcs(text))
    setFileName(label)
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    try {
      readText(await file.text(), file.name)
    } catch {
      setMessage('파일을 읽지 못했어요')
    }
  }

  const handleImport = () => {
    if (!plan || total === 0) return
    if (plan.schedules.length > 0) {
      setSchedules((prev) => mergeById(prev, plan.schedules))
    }
    if (plan.allDay.length > 0) {
      setAllDay((prev) => mergeById(prev, plan.allDay))
    }
    if (plan.todos.length > 0) {
      const current = loadTodos()
      const done = new Map(current.items.map((t) => [t.id, t.done]))
      const now = Date.now()
      saveTodos({
        items: mergeById(
          current.items,
          plan.todos.map((t) => ({
            id: t.id,
            text: t.text,
            // 다시 가져와도 완료 표시는 유지
            done: done.get(t.id) ?? false,
            kind: 'daily' as const,
            date: t.date,
            createdAt: now,
          })),
        ),
      })
    }
    setMessage(
      `가져왔어요 · 일정 ${plan.schedules.length}개 · 종일 일정 ${plan.allDay.length}개 · 할 일 ${plan.todos.length}개`,
    )
    setParsed(null)
    setFileName('')
    setPasted('')
  }

  const singleDayCount = parsed
    ? parsed.allDay.filter((a) => a.startDate === a.endDate).length
    : 0

  return (
    <section className={SECTION}>
      <div className="flex items-center gap-2">
        <FileUp size={16} className="text-[var(--tomato)]" />
        <h2 className="text-sm font-bold text-[var(--ink)]">
          다른 캘린더에서 가져오기 (.ics)
        </h2>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
        투두메이트 구독 캘린더나 Google·Apple 캘린더에서 내보낸 .ics 파일을
        PinTime 일정과 할 일로 옮겨요. 같은 파일을 다시 가져오면 중복되지 않고
        덮어씁니다.
      </p>

      <label className={`mt-3 w-full cursor-pointer ${SECONDARY}`}>
        <FileUp size={15} />
        {fileName || '.ics 파일 선택'}
        <input
          type="file"
          accept=".ics,text/calendar"
          className="sr-only"
          onChange={(e) => {
            void handleFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </label>

      <details className="mt-2 rounded-lg border border-slate-200 bg-slate-50 open:bg-white">
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-slate-600">
          내용 붙여넣기
        </summary>
        <div className="space-y-1.5 border-t border-slate-100 px-2.5 pb-2.5 pt-2">
          <textarea
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder="BEGIN:VCALENDAR 로 시작하는 내용"
            rows={3}
            className="w-full resize-y rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-700 outline-none focus:border-[var(--tomato)]"
          />
          <button
            type="button"
            onClick={() => readText(pasted, '붙여넣은 내용')}
            disabled={!pasted.trim()}
            className={`w-full ${SECONDARY}`}
          >
            붙여넣은 내용 읽기
          </button>
        </div>
      </details>

      {parsed && plan && (
        <div className="mt-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
          <p className="text-xs font-bold text-slate-900">
            {parsed.calendarName ?? fileName}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">
            시간 일정 {parsed.timed.length}개 · 종일 항목 {parsed.allDay.length}
            개(하루짜리 {singleDayCount}개)
            {parsed.skipped > 0 ? ` · 건너뜀 ${parsed.skipped}개` : ''}
            {parsed.simplifiedRepeats > 0
              ? ` · 복잡한 반복 ${parsed.simplifiedRepeats}개는 첫 회만`
              : ''}
          </p>

          <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={futureOnly}
              onChange={(e) => setFutureOnly(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--tomato)]"
            />
            오늘 이후 것만 가져오기
          </label>

          {singleDayCount > 0 && (
            <fieldset className="mt-2.5">
              <legend className="text-[11px] font-semibold text-slate-600">
                하루짜리 종일 항목은
              </legend>
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['todo', '할 일로'],
                    ['allDay', '종일 일정으로'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setSingleDayAs(value)}
                    aria-pressed={singleDayAs === value}
                    className={`rounded-lg px-3 py-2 text-xs font-semibold ring-1 ${
                      singleDayAs === value
                        ? 'bg-[var(--tomato-soft)] text-[var(--tomato-deep)] ring-[var(--tomato)]'
                        : 'bg-white text-slate-600 ring-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {singleDayAs === 'allDay' && (
                <p className="mt-1.5 text-[11px] leading-relaxed text-amber-700">
                  종일 일정은 조율 방에서 그날 전체를 바쁜 시간으로 처리해요.
                </p>
              )}
            </fieldset>
          )}

          <button
            type="button"
            onClick={handleImport}
            disabled={total === 0}
            className={`mt-3 w-full ${PRIMARY}`}
          >
            {total === 0
              ? '가져올 항목이 없어요'
              : `가져오기 · 일정 ${plan.schedules.length} · 종일 ${plan.allDay.length} · 할 일 ${plan.todos.length}`}
          </button>
        </div>
      )}

      {message && (
        <p className="mt-2 text-xs font-medium text-slate-700" role="status">
          {message}
        </p>
      )}
    </section>
  )
}

export function CalendarLinkPanel() {
  return (
    <>
      <FeedSection />
      <ImportSection />
    </>
  )
}
