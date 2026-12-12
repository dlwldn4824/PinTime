/**
 * 캘린더 구독 주소(피드) 관리.
 *
 * 구독을 켜면 임의 토큰을 만들고, 캘린더가 바뀔 때마다 .ics 본문을
 * Firestore `calendarFeeds/<토큰>` 에 올린다. 아이폰 캘린더는
 * `/api/feed/<토큰>.ics` 를 주기적으로 받아 와 일정과 위젯에 보여 준다.
 *
 * 주소를 아는 사람은 일정을 볼 수 있으므로, 끄면 문서를 지워 즉시 무효화한다.
 */
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore'
import { buildCalendarFeedIcs } from './calendarFeedIcs'
import { getFirebaseAuth, getFirestoreDb } from './firebase'
import { getPublicWebOrigin } from './publicUrl'
import { seoulDateKey } from './seoulTime'
import type { CalendarState } from './storage'

const TOKEN_KEY = 'pintime:feedToken'
const HASH_KEY = 'pintime:feedHash'
/** Firestore 문서 한도(1MiB)보다 넉넉히 작게 */
const MAX_ICS_BYTES = 900_000
const PUBLISH_DELAY_MS = 3000

export class CalendarFeedError extends Error {
  code: 'signed-out' | 'too-large' | 'failed'

  constructor(code: CalendarFeedError['code']) {
    super(code)
    this.name = 'CalendarFeedError'
    this.code = code
  }
}

let cached: { uid: string; token: string | null } | null = null
let publishTimer: ReturnType<typeof setTimeout> | null = null

function currentUid(): string | null {
  return getFirebaseAuth()?.currentUser?.uid ?? null
}

function settingsRef(uid: string) {
  const db = getFirestoreDb()
  return db ? doc(db, 'users', uid, 'data', 'feed') : null
}

function feedRef(token: string) {
  const db = getFirestoreDb()
  return db ? doc(db, 'calendarFeeds', token) : null
}

function readLocalToken(uid: string): string | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY)
    if (!raw) return null
    const [owner, token] = raw.split(':')
    return owner === uid && token ? token : null
  } catch {
    return null
  }
}

function writeLocalToken(uid: string, token: string | null) {
  cached = { uid, token }
  try {
    if (token) localStorage.setItem(TOKEN_KEY, `${uid}:${token}`)
    else {
      localStorage.removeItem(TOKEN_KEY)
      localStorage.removeItem(HASH_KEY)
    }
  } catch {
    /* ignore */
  }
}

function newToken(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hashOf(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i += 1) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0
  }
  return `${text.length}:${h}`
}

/** 이 계정의 구독 토큰. 없으면 null (다른 기기에서 켠 경우 클라우드에서 읽어 온다) */
export async function loadFeedToken(): Promise<string | null> {
  const uid = currentUid()
  if (!uid) return null
  if (cached?.uid === uid) return cached.token

  const local = readLocalToken(uid)
  if (local) {
    cached = { uid, token: local }
    return local
  }

  const ref = settingsRef(uid)
  if (!ref) return null
  const snap = await getDoc(ref)
  const token = snap.exists() ? String(snap.data().token ?? '') : ''
  writeLocalToken(uid, /^[a-f0-9]{32}$/.test(token) ? token : null)
  return cached?.token ?? null
}

async function publish(
  uid: string,
  token: string,
  state: CalendarState,
  force = false,
) {
  const today = seoulDateKey()
  // DTSTAMP 를 고정한 본문으로 변경 여부만 비교해, 내용이 같으면 쓰지 않는다
  const fingerprint = `${token}:${hashOf(
    buildCalendarFeedIcs(state.schedules, state.allDay, today, new Date(0)),
  )}`
  if (!force) {
    try {
      if (localStorage.getItem(HASH_KEY) === fingerprint) return
    } catch {
      /* ignore */
    }
  }

  const ics = buildCalendarFeedIcs(state.schedules, state.allDay, today)
  if (new TextEncoder().encode(ics).length > MAX_ICS_BYTES) {
    throw new CalendarFeedError('too-large')
  }
  const ref = feedRef(token)
  if (!ref) throw new CalendarFeedError('failed')
  await setDoc(ref, { uid, ics, updatedAt: Date.now() })
  try {
    localStorage.setItem(HASH_KEY, fingerprint)
  } catch {
    /* ignore */
  }
}

/** 구독 켜기: 새 주소를 만들고 지금 캘린더를 올린다 */
export async function enableCalendarFeed(state: CalendarState): Promise<string> {
  const uid = currentUid()
  const ref = uid ? settingsRef(uid) : null
  if (!uid || !ref) throw new CalendarFeedError('signed-out')

  const token = newToken()
  await publish(uid, token, state, true)
  await setDoc(ref, { token, createdAt: Date.now() })
  writeLocalToken(uid, token)
  return token
}

/** 구독 끄기: 올려 둔 일정을 지워 기존 주소를 즉시 무효화한다 */
export async function disableCalendarFeed(): Promise<void> {
  const uid = currentUid()
  const ref = uid ? settingsRef(uid) : null
  if (!uid || !ref) throw new CalendarFeedError('signed-out')

  const token = await loadFeedToken()
  if (token) {
    const published = feedRef(token)
    if (published) await deleteDoc(published)
  }
  await deleteDoc(ref)
  writeLocalToken(uid, null)
}

/** 지금 바로 다시 올리기 (마이페이지 진입 · 수동 새로고침) */
export async function refreshCalendarFeed(state: CalendarState): Promise<boolean> {
  const uid = currentUid()
  if (!uid) return false
  const token = await loadFeedToken()
  if (!token) return false
  await publish(uid, token, state)
  return true
}

/** 캘린더가 바뀔 때마다 호출. 구독을 켠 계정만 잠시 뒤 올린다 */
export function scheduleFeedPublish(state: CalendarState) {
  if (publishTimer) clearTimeout(publishTimer)
  publishTimer = setTimeout(() => {
    publishTimer = null
    void refreshCalendarFeed(state).catch(() => {
      /* 다음 변경 때 다시 시도 */
    })
  }, PUBLISH_DELAY_MS)
}

export function calendarFeedUrls(token: string): { https: string; webcal: string } {
  const https = `${getPublicWebOrigin()}/api/feed/${token}.ics`
  return { https, webcal: https.replace(/^https?:\/\//i, 'webcal://') }
}

export function calendarFeedErrorMessage(err: unknown): string {
  const code = err instanceof CalendarFeedError ? err.code : 'failed'
  if (code === 'signed-out') return '로그인한 뒤에 구독 주소를 만들 수 있어요'
  if (code === 'too-large') return '일정이 너무 많아 구독 주소로 내보낼 수 없어요'
  return '구독 주소를 처리하지 못했어요 · 잠시 후 다시 시도해 주세요'
}
