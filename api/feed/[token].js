/**
 * 캘린더 구독 주소: /api/feed/<토큰>.ics
 *
 * 로그인한 사용자가 마이페이지에서 구독을 켜면 앱이 Firestore
 * `calendarFeeds/<토큰>` 문서에 .ics 본문을 올려 둔다. 이 함수는 그 문서를
 * 읽어 text/calendar 로 돌려주기만 한다 (관리자 키 불필요 — 규칙상 토큰을
 * 아는 요청만 한 건 조회 가능).
 */
const TOKEN_RE = /^[a-f0-9]{32}$/

function tokenFrom(req) {
  const fromQuery = req.query?.token
  const raw =
    typeof fromQuery === 'string' && fromQuery
      ? fromQuery
      : String(req.url || '').split('?')[0].split('/').pop() || ''
  return decodeURIComponent(raw).replace(/\.ics$/i, '').toLowerCase()
}

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.statusCode = status
  res.setHeader('Content-Type', type)
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Robots-Tag', 'noindex')
  res.end(body)
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    send(res, 405, 'Method not allowed')
    return
  }

  const token = tokenFrom(req)
  if (!TOKEN_RE.test(token)) {
    send(res, 404, 'Not found')
    return
  }

  const projectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID
  if (!projectId) {
    send(res, 503, 'Calendar feed is not configured')
    return
  }

  let upstream
  try {
    upstream = await fetch(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
        `/databases/(default)/documents/calendarFeeds/${token}?mask.fieldPaths=ics`,
    )
  } catch {
    send(res, 502, 'Upstream unavailable')
    return
  }

  if (upstream.status === 404) {
    send(res, 404, 'Not found')
    return
  }
  if (!upstream.ok) {
    send(res, 502, 'Upstream error')
    return
  }

  const doc = await upstream.json().catch(() => null)
  const ics = doc?.fields?.ics?.stringValue
  if (typeof ics !== 'string' || !ics.startsWith('BEGIN:VCALENDAR')) {
    send(res, 404, 'Not found')
    return
  }

  res.setHeader('Content-Disposition', 'inline; filename="pintime.ics"')
  send(res, 200, req.method === 'HEAD' ? '' : ics, 'text/calendar; charset=utf-8')
}
