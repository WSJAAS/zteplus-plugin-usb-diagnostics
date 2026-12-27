const format = 'zteplus-usb-diagnostics-v1'
export const maxBytes = 16 * 1024 * 1024

function requireValid(ok) {
  if (!ok) throw new Error('排障日志格式不正确，请选择下载的 JSON 或 USB 中的单段记录。')
}

function validRecord(row) {
  if (typeof row?.session !== 'string' || !/^[\w-]{1,64}$/.test(row.session)) return false
  if (row.diagnostic) return typeof row.diagnostic.phase === 'string' && typeof row.diagnostic.time === 'string'
  if (row.event) return typeof row.event.kind === 'string'
  return typeof row.source === 'string' && (row.message == null || typeof row.message === 'string')
    && Number.isSafeInteger(row.count) && row.count > 0
}

// One file can straddle tests and one test can span multiple files.
// Preserve file order even when the router clock changes during a test.
export function sessions(archive) {
  const segments = Array.isArray(archive) ? [archive] : archive?.format === format && archive.segments
  requireValid(Array.isArray(segments) && segments.length > 0 && segments.length <= 8)
  const groups = new Map()
  for (const segment of segments) {
    requireValid(Array.isArray(segment) && segment.length > 0)
    const parts = new Map()
    for (const row of segment) {
      requireValid(validRecord(row))
      const id = row.session
      if (!groups.has(id)) groups.set(id, { id, rows: [], segments: [] })
      const group = groups.get(id)
      if (!parts.has(id)) {
        parts.set(id, [])
        group.segments.push(parts.get(id))
      }
      parts.get(id).push(row)
      group.rows.push(row)
    }
  }
  return [...groups.values()].reverse()
}

export function exportSession(group) {
  return { format, segments: group.segments }
}

const usable = n => Number.isFinite(n) && n >= 0
const links = sample => Array.isArray(sample?.ethernet) ? sample.ethernet.filter(v => typeof v?.interface === 'string') : []

// A Go zero timestamp marks a snapshot taken before the monitor's first poll.
export function hasMonitor(sample) {
  return !String(sample.sample_time).startsWith('0001-01-01T00:00:00')
}

// These are cumulative counters, not counts per sample. Never attribute an
// earlier test's errors or a daily reset to the currently selected test.
export function analyze(group) {
  const out = { samples: 0, cpuPeak: null, memLow: null, dnsErrors: null, netErrors: null, drops: null, partial: false }
  function add(key, before, after) {
    if (!usable(before) || !usable(after)) return
    if (after < before) {
      out.partial = true
      return
    }
    out[key] = (out[key] ?? 0) + (after - before)
  }
  let last
  for (const { diagnostic: s } of group.rows) {
    if (!s) continue
    if (!last && s.phase !== 'start') out.partial = true
    out.samples++
    if (hasMonitor(s)) {
      if (usable(s.cpu_percent)) out.cpuPeak = Math.max(out.cpuPeak ?? 0, s.cpu_percent)
      if (usable(s.mem_available_bytes) && s.mem_total_bytes !== 0) {
        out.memLow = Math.min(out.memLow ?? Infinity, s.mem_available_bytes)
      }
    }
    add('dnsErrors', last?.dns?.errors_today, s.dns?.errors_today)
    const prev = new Map(links(last).map(v => [v.interface, v]))
    for (const port of links(s)) {
      const old = prev.get(port.interface)
      if (!old) continue
      for (const dir of ['rx', 'tx']) {
        add('netErrors', old[dir + '_errors'], port[dir + '_errors'])
        add('drops', old[dir + '_dropped'], port[dir + '_dropped'])
      }
    }
    last = s
  }
  return out
}
