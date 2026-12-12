import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
// @ts-ignore — 배포용 서버리스 함수(JS)를 그대로 불러 검증한다
import handler from '../../api/feed/[token].js'

const TOKEN = 'a'.repeat(32)
const realFetch = globalThis.fetch

type Captured = { status: number; headers: Record<string, string>; body: string }

function call(
  req: { method?: string; query?: Record<string, string>; url?: string },
): Promise<Captured> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = {}
    const res = {
      statusCode: 200,
      setHeader(name: string, value: string) {
        headers[name.toLowerCase()] = value
      },
      end(body: string) {
        resolve({ status: res.statusCode, headers, body })
      },
    }
    void handler({ method: 'GET', ...req }, res)
  })
}

function stubFetch(status: number, json: unknown) {
  const calls: string[] = []
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url))
    return { status, ok: status >= 200 && status < 300, json: async () => json }
  }) as unknown as typeof fetch
  return calls
}

describe('calendar feed endpoint', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
    delete process.env.FIREBASE_PROJECT_ID
  })

  it('rejects malformed tokens without calling Firestore', async () => {
    process.env.FIREBASE_PROJECT_ID = 'demo'
    const calls = stubFetch(200, {})
    const res = await call({ query: { token: '../users/x' } })
    assert.equal(res.status, 404)
    assert.equal(calls.length, 0)
  })

  it('serves the stored calendar as text/calendar', async () => {
    process.env.FIREBASE_PROJECT_ID = 'demo'
    const ics = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'
    const calls = stubFetch(200, { fields: { ics: { stringValue: ics } } })
    const res = await call({ query: { token: `${TOKEN}.ics` } })
    assert.equal(res.status, 200)
    assert.equal(res.body, ics)
    assert.equal(res.headers['content-type'], 'text/calendar; charset=utf-8')
    assert.equal(res.headers['cache-control'], 'private, no-store')
    assert.equal(
      calls[0],
      `https://firestore.googleapis.com/v1/projects/demo/databases/(default)/documents/calendarFeeds/${TOKEN}?mask.fieldPaths=ics`,
    )
  })

  it('reads the token from the path when query is missing', async () => {
    process.env.FIREBASE_PROJECT_ID = 'demo'
    stubFetch(200, { fields: { ics: { stringValue: 'BEGIN:VCALENDAR\r\n' } } })
    const res = await call({ url: `/api/feed/${TOKEN}.ics?x=1` })
    assert.equal(res.status, 200)
  })

  it('returns 404 for unknown or revoked feeds', async () => {
    process.env.FIREBASE_PROJECT_ID = 'demo'
    stubFetch(404, { error: {} })
    assert.equal((await call({ query: { token: TOKEN } })).status, 404)
  })

  it('refuses non-GET methods and missing configuration', async () => {
    assert.equal((await call({ method: 'POST', query: { token: TOKEN } })).status, 405)
    const saved = process.env.VITE_FIREBASE_PROJECT_ID
    delete process.env.VITE_FIREBASE_PROJECT_ID
    assert.equal((await call({ query: { token: TOKEN } })).status, 503)
    if (saved) process.env.VITE_FIREBASE_PROJECT_ID = saved
  })
})
