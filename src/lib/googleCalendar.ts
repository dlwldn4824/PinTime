/**
 * Google 캘린더 직접 연결 (웹 전용, 서버 없음).
 *
 * Google Identity Services 토큰 클라이언트로 브라우저에서 바로 액세스 토큰을 받는다.
 * 토큰은 메모리에만 두고(약 1시간) 저장하지 않는다.
 * - 가져오기: freeBusy 만 조회 → 일정 제목·내용은 읽지 않는다.
 * - 등록: 내 소유 캘린더에 일정 추가.
 */
import {
  type BusyRange,
  type ExportEvent,
  busyRangesToSchedules,
  consecutiveDateKeys,
  googleEventBody,
  kstWindowForDates,
} from './calendarExport'
import { isElectronApp } from './platform'
import { seoulDateKey } from './seoulTime'
import {
  SLOT_STEP_MIN,
  busyToAvailableSlotsForRoom,
  roomColumnKeys,
} from './slots'
import {
  type AllDayEvent,
  type Schedule,
  type ShareRoom,
  type SlotKey,
  createId,
} from '../types'

const GIS_SRC = 'https://accounts.google.com/gsi/client'
const API_BASE = 'https://www.googleapis.com/calendar/v3'

/** 바쁜 시간만 조회 (일정 내용 접근 불가) */
export const GOOGLE_SCOPE_FREEBUSY =
  'https://www.googleapis.com/auth/calendar.freebusy'
/** 내가 소유한 캘린더의 일정 추가 */
export const GOOGLE_SCOPE_EVENTS =
  'https://www.googleapis.com/auth/calendar.events.owned'

export type GoogleCalendarErrorCode =
  | 'unavailable'
  | 'load-failed'
  | 'cancelled'
  | 'popup-blocked'
  | 'denied'
  | 'expired'
  | 'api'

export class GoogleCalendarError extends Error {
  code: GoogleCalendarErrorCode

  constructor(code: GoogleCalendarErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'GoogleCalendarError'
    this.code = code
  }
}

type TokenResponse = {
  access_token?: string
  expires_in?: number | string
  scope?: string
  error?: string
}

type TokenClient = {
  requestAccessToken: (overrides?: { prompt?: string }) => void
}

type GoogleOAuth2 = {
  initTokenClient: (config: {
    client_id: string
    scope: string
    include_granted_scopes?: boolean
    callback: (response: TokenResponse) => void
    error_callback?: (error: { type?: string }) => void
  }) => TokenClient
}

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GoogleOAuth2 } }
  }
}

type TokenState = {
  accessToken: string
  expiresAt: number
  scopes: Set<string>
}

let token: TokenState | null = null
let gisLoading: Promise<void> | null = null

export function googleClientId(): string {
  return String(import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim()
}

/**
 * 웹 브라우저에서만 켠다.
 * 데스크톱 앱은 새 창을 기본 브라우저로 넘기고 주소(포트)가 매번 달라 OAuth 팝업을 쓸 수 없다.
 */
export function isGoogleCalendarAvailable(): boolean {
  return typeof window !== 'undefined' && !!googleClientId() && !isElectronApp()
}

/** 클릭 직후 팝업이 막히지 않도록 화면 진입 시 미리 불러 둔다 */
export function preloadGoogleIdentity(): Promise<void> {
  if (!isGoogleCalendarAvailable()) {
    return Promise.reject(new GoogleCalendarError('unavailable'))
  }
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  if (gisLoading) return gisLoading

  gisLoading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = GIS_SRC
    script.async = true
    script.onload = () => {
      if (window.google?.accounts?.oauth2) resolve()
      else reject(new GoogleCalendarError('load-failed'))
    }
    script.onerror = () => {
      script.remove()
      reject(new GoogleCalendarError('load-failed'))
    }
    document.head.appendChild(script)
  }).catch((err) => {
    gisLoading = null
    throw err
  })
  return gisLoading
}

function validToken(scope: string): string | null {
  if (!token) return null
  if (token.expiresAt - 60_000 <= Date.now()) return null
  return token.scopes.has(scope) ? token.accessToken : null
}

/** 이미 이 권한으로 연결돼 있는지 (팝업 없이 바로 쓸 수 있는지) */
export function hasGoogleAccess(scope: string): boolean {
  return validToken(scope) !== null
}

/**
 * 액세스 토큰 요청. 반드시 사용자 클릭 핸들러 안에서 호출해야 팝업이 열린다.
 */
export async function requestGoogleAccess(scope: string): Promise<string> {
  const cached = validToken(scope)
  if (cached) return cached

  await preloadGoogleIdentity()
  const oauth2 = window.google?.accounts?.oauth2
  if (!oauth2) throw new GoogleCalendarError('load-failed')

  return new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: googleClientId(),
      scope,
      include_granted_scopes: true,
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(new GoogleCalendarError('denied', response.error))
          return
        }
        const granted = new Set((response.scope ?? '').split(/\s+/).filter(Boolean))
        if (!granted.has(scope)) {
          // 동의 화면에서 체크를 해제한 경우
          reject(new GoogleCalendarError('denied'))
          return
        }
        token = {
          accessToken: response.access_token,
          expiresAt: Date.now() + (Number(response.expires_in) || 3600) * 1000,
          scopes: granted,
        }
        resolve(response.access_token)
      },
      error_callback: (error) => {
        reject(
          new GoogleCalendarError(
            error.type === 'popup_failed_to_open'
              ? 'popup-blocked'
              : error.type === 'popup_closed'
                ? 'cancelled'
                : 'denied',
            error.type,
          ),
        )
      },
    })
    client.requestAccessToken({ prompt: '' })
  })
}

async function callApi<T>(
  accessToken: string,
  path: string,
  body: unknown,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  } catch {
    throw new GoogleCalendarError('api', 'network')
  }
  if (response.status === 401) {
    token = null
    throw new GoogleCalendarError('expired')
  }
  if (!response.ok) {
    throw new GoogleCalendarError('api', `HTTP ${response.status}`)
  }
  return (await response.json()) as T
}

type FreeBusyResponse = {
  calendars?: Record<
    string,
    { busy?: BusyRange[]; errors?: Array<{ reason?: string }> }
  >
}

/** 기본 캘린더의 바쁜 구간 */
export async function fetchGoogleBusy(
  accessToken: string,
  timeMin: string,
  timeMax: string,
): Promise<BusyRange[]> {
  const data = await callApi<FreeBusyResponse>(accessToken, '/freeBusy', {
    timeMin,
    timeMax,
    items: [{ id: 'primary' }],
  })
  const primary = data.calendars?.primary
  if (primary?.errors?.length) {
    throw new GoogleCalendarError('api', primary.errors[0]?.reason)
  }
  return primary?.busy ?? []
}

export type GoogleBusyImport = {
  /** 방 범위 안에서 가능한 칸 (PinTime 일정 + Google 바쁜 시간 제외) */
  slots: SlotKey[]
  /** Google 에서 받은 바쁜 구간 수 */
  busyCount: number
}

/**
 * 방 날짜 범위의 Google 바쁜 시간을 빼고 가능한 칸을 계산한다.
 * 요일 방은 오늘부터 7일을 기준으로 삼는다.
 */
export async function importGoogleBusyForRoom(
  room: ShareRoom,
  schedules: Schedule[],
  allDay: AllDayEvent[],
): Promise<GoogleBusyImport> {
  const dates =
    room.mode === 'weekdays'
      ? consecutiveDateKeys(seoulDateKey(), 7)
      : roomColumnKeys(room).map((c) => c.key)
  const range = kstWindowForDates(dates)
  if (!range) return { slots: [], busyCount: 0 }

  const accessToken = await requestGoogleAccess(GOOGLE_SCOPE_FREEBUSY)
  const busy = await fetchGoogleBusy(accessToken, range.timeMin, range.timeMax)
  const googleSchedules: Schedule[] = busyRangesToSchedules(
    busy,
    SLOT_STEP_MIN,
  ).map((s) => ({ ...s, id: createId() }))

  return {
    slots: busyToAvailableSlotsForRoom(
      [...schedules, ...googleSchedules],
      allDay,
      room,
    ),
    busyCount: busy.length,
  }
}

/** 기본 캘린더에 일정 추가. 만들어진 일정의 Google 캘린더 링크를 돌려준다 */
export async function addEventToGoogleCalendar(
  event: ExportEvent,
): Promise<string | null> {
  const accessToken = await requestGoogleAccess(GOOGLE_SCOPE_EVENTS)
  const created = await callApi<{ htmlLink?: string }>(
    accessToken,
    '/calendars/primary/events',
    googleEventBody(event),
  )
  return created.htmlLink ?? null
}

/** 사용자에게 보여 줄 오류 문구 */
export function googleCalendarErrorMessage(err: unknown): string {
  const code = err instanceof GoogleCalendarError ? err.code : 'api'
  switch (code) {
    case 'cancelled':
      return 'Google 연결을 취소했어요'
    case 'popup-blocked':
      return '팝업이 차단됐어요 · 팝업을 허용한 뒤 다시 눌러 주세요'
    case 'denied':
      return 'Google 캘린더 권한이 허용되지 않았어요'
    case 'expired':
      return 'Google 연결이 만료됐어요 · 다시 눌러 주세요'
    case 'load-failed':
      return 'Google 로그인을 불러오지 못했어요 · 네트워크를 확인해 주세요'
    case 'unavailable':
      return '이 환경에서는 Google 캘린더 연결을 쓸 수 없어요'
    default:
      return 'Google 캘린더 요청에 실패했어요 · 잠시 후 다시 시도해 주세요'
  }
}

const AUTO_ADD_KEY = 'pintime:gcalAutoAdd'
const ADDED_PREFIX = 'pintime:gcalAdded:'

/** 확정할 때 Google 캘린더에도 등록할지 (기기별 설정) */
export function loadGoogleAutoAdd(): boolean {
  try {
    return localStorage.getItem(AUTO_ADD_KEY) === '1'
  } catch {
    return false
  }
}

export function saveGoogleAutoAdd(enabled: boolean) {
  try {
    localStorage.setItem(AUTO_ADD_KEY, enabled ? '1' : '0')
  } catch {
    /* ignore */
  }
}

/** 이 기기에서 Google 캘린더에 이미 등록한 확정 구간 (중복 등록 방지) */
export function loadGoogleAddedKey(roomId: string): string | null {
  try {
    return localStorage.getItem(ADDED_PREFIX + roomId)
  } catch {
    return null
  }
}

export function saveGoogleAddedKey(roomId: string, key: string) {
  try {
    localStorage.setItem(ADDED_PREFIX + roomId, key)
  } catch {
    /* ignore */
  }
}
