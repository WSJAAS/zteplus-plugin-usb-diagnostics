const format = 'zteplus-usb-diagnostics-v1'
export const maxBytes = 16 * 1024 * 1024

function requireValid(ok) {
  if (!ok) throw new Error('排障日志格式不正确，请选择下载的 JSON 或 USB 中的单段记录。')
}

function validRecord(row) {
  if (typeof row?.session !== 'string' || !/^[\w-]{1,64}$/.test(row.session)) return false
  if (row.diagnostic) {
    const {phase, time, before} = row.diagnostic
    return typeof phase === 'string' && typeof time === 'string' &&
      (before == null || (Array.isArray(before) && before.length <= 90 && before.every(p => typeof p?.time === 'string')))
  }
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
  const out = { format, segments: group.segments }
  if (group.plugin) out.plugin = group.plugin
  return out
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
  const out = { samples: 0, cpuPeak: null, memLow: null, dnsErrors: null, netErrors: null, drops: null, partial: false, history: [] }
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
    if (Array.isArray(s.before) && s.before.length) out.history.push(s)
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

const outcomes = {
  'ota.apply': { pending:'正在应用更新', success:'更新已应用，待确认', failed:'更新应用失败' },
  'ota.confirm': { pending:'等待升级确认', success:'升级已确认', failed:'升级确认失败' },
  'ota.rollback': { pending:'正在回退', success:'已回退', failed:'回退失败' },
  'clock.adjust': { success:'校时写入成功', failed:'校时写入失败', partial:'校时部分成功' },
  'clock.step': { success:'检测到系统时间跳变' },
}

export function operationLabel({kind, result}) {
  if (!Object.hasOwn(outcomes, kind) || !Object.hasOwn(outcomes[kind], result)) return ''
  return outcomes[kind][result]
}

// File order is authoritative even if a clock adjustment moved time backwards.
export function summarizeOperations(group) {
  let update, clock
  for (const {event} of group.rows) {
    if (!event) continue
    const label = operationLabel(event)
    if (!label) continue
    if (event.kind.startsWith('ota.')) update = label
    else clock = label
  }
  return [update, clock].filter(Boolean)
}

// Older log lines have a source ID only. Never infer ownership of an
// anonymous system event from the plugins that happen to be installed now.
export function owner(row) {
  if (row.diagnostic) return null
  if (row.event) return row.event.kind.startsWith('plugin.') && !row.source ? row.plugin : null
  if (row.source.startsWith('host/') || (row.plugin && row.plugin.id !== row.source)) return null
  return row.plugin || {id:row.source}
}

export function pluginKey(p) {
  if (typeof p?.id === 'string' && p.id) return p.id
  return typeof p?.name === 'string' && p.name ? '@' + p.name : ''
}

const entries = list => Array.isArray(list) ? list : []

export function pluginChoices(group) {
  const plugins = new Map()
  function add(p) {
    const key = pluginKey(p)
    if (key && (p.name || !plugins.has(key))) plugins.set(key,p)
  }
  for (const row of group.rows) {
    add(owner(row))
    for (const point of entries(row.diagnostic?.before)) entries(point.plugins).forEach(add)
    entries(row.diagnostic?.plugins).forEach(add)
  }
  return [...plugins.values()]
}

export function selectPlugin(group, id) {
  if (!id) return group
  const match = p => pluginKey(p) === id
  const segments = []
  for (const part of group.segments) {
    const selected = []
    for (const row of part) {
      const s = row.diagnostic
      if (!s) {
        if (match(owner(row))) selected.push(row)
        continue
      }
      const plugins = entries(s.plugins).filter(match)
      const before = entries(s.before).map(p => ({time:p.time,plugins:entries(p.plugins).filter(match)}))
        .filter(p => p.plugins.length)
      if (plugins.length || before.length) {
        selected.push({session:row.session,diagnostic:{phase:s.phase,time:s.time,sample_time:s.sample_time,plugins,before}})
      }
    }
    if (selected.length) segments.push(selected)
  }
  return {id:group.id,plugin:id,segments,rows:segments.flat()}
}
