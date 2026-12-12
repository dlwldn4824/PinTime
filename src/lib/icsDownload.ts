/** .ics 본문을 파일로 내려받는다 (Apple · 삼성 · Outlook 캘린더에서 열면 일정 추가) */
export function downloadIcsFile(title: string, ics: string) {
  const safe = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'PinTime'
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safe}.ics`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
