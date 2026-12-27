import { sessions, analyze, exportSession, hasMonitor, maxBytes, operationLabel, summarizeOperations,
  pluginChoices, selectPlugin, owner, pluginKey } from './archive.js'
import { state, supportsCapture, toggleCapture, saveSettings, readStatus, readArchive } from './host.js'

const el = id => document.getElementById(id)
const node = (tag, text, cls = '') => {
  const item = document.createElement(tag)
  item.textContent = text
  item.className = cls
  return item
}
const units = (n, scale, label) => Number.isFinite(n) ? +(n / scale).toFixed(1) + label : '—'
const time = (raw, date = false) => {
  const d = new Date(raw)
  if (!Number.isFinite(+d)) return '—'
  return (date ? d.toLocaleDateString() + ' ' : '') + d.toLocaleTimeString('zh-CN', {hour12:false})
}

let usb, supported, timer, busy = false, generation = 0
const request = (url, options) => fetch(url, { ...options, signal: globalThis.AbortSignal?.timeout?.(15000) })

function setMessage(id, text) {
  el(id).textContent = text
  el(id).hidden = !text
}

const reasons = { boot:'系统启动', health:'严重健康告警', cpu_high:'CPU 持续过高', memory_low:'可用内存过低',
  plugin_low_space:'插件空间不足', wan_down:'WAN 断线', dns_down:'DNS 监听异常', dns_failed:'DNS 持续失败',
  plugin_exit:'插件异常退出', plugin_quarantine:'插件被隔离', usb_detached:'USB 异常断开',
  update_applied:'更新已应用，待确认', update_confirmed:'升级已确认', update_failed:'升级失败',
  update_rolled_back:'已回退', rollback_failed:'回退失败', clock_set:'系统校时', clock_step:'系统时间跳变' }
const causeNames = items => Array.isArray(items) ? items.map(e => reasons[e?.code] || '其他事件').join('、') : ''

let formKey
function changes() {
  if (el('timing').hidden) return
  const draft = { interval_seconds:+el('interval').value, duration_minutes:+el('duration').value,
    on_boot:el('boot').checked, on_incident:el('incident').checked }
  if (!el('include-row').hidden) draft.include_plugins = el('include').checked
  if (Object.keys(draft).some(k => draft[k] !== usb.test_options[k])) return draft
}

function drawSettings() {
  const p = usb?.test_options
  el('timing').hidden = !p || !usb.bound_volume_id
  if (el('timing').hidden) return
  // Regular status polls must not reset an unfinished selection.
  const key = JSON.stringify([usb.bound_volume_id,usb.test?.session,p])
  if (key !== formKey) {
    el('interval').replaceChildren(...p.intervals.map(n => new Option(n + ' 秒', n)))
    el('duration').replaceChildren(...p.durations.map(n => new Option(n + ' 分钟', n)))
    el('interval').value = p.interval_seconds
    el('duration').value = p.duration_minutes
    el('boot').checked = p.on_boot
    el('incident').checked = p.on_incident
    el('include-row').hidden = el('include-note').hidden = typeof p.include_plugins !== 'boolean'
    el('include').checked = !!p.include_plugins
    formKey = key
  }
  for (const option of el('duration').options) {
    option.disabled = +option.value * 60 <= (usb.test?.elapsed_seconds || 0)
  }
  for (const id of ['interval','duration','boot','incident','include']) el(id).disabled = busy
  el('apply').disabled = busy || !changes()
}
el('timing').onchange = drawSettings

function drawStatus(problem) {
  const offline = supported === false
  const view = usb && state(usb)
  const test = usb?.test
  const disk = usb?.active_volume
  el('status').textContent = problem ? '状态未知' : offline ? '仅本地分析' : view?.label ?? '正在连接'
  el('status').className = 'badge ' + (problem || view?.warning ? 'amber' : test ? 'green' : offline ? 'muted' : 'blue')
  el('disk').textContent = offline ? '宿主未提供 USB 排障接口' : disk ?
    [disk.fs_type, disk.mount_point].filter(Boolean).join(' · ') : 'USB 扩展存储'
  el('capacity').textContent = disk ? '可用 ' + units(disk.free_bytes, 1024 ** 3, ' GiB') : ''
  drawSettings()
  const prefs = usb?.test_options
  const timing = '每 ' + (prefs?.interval_seconds || 15) + ' 秒 · ' + (prefs?.duration_minutes || 60) + ' 分钟'
  el('progress').textContent = test ? timing + ' · 已采样 ' + test.samples + ' 次' +
    (test.samples ? ' · 最近写入 ' + time(test.last_write) : '') + ' · ' + time(test.until) + ' 自动停止' :
    offline ? '可以导入已有 JSON，分析和导出不需要采集接口。' :
    timing + (prefs ? ' · 普通归档开关不变' : ' · 当前宿主采用固定档位')
  const causes = causeNames(test?.causes)
  const pending = causeNames(usb?.pending_triggers)
  setMessage('reason', pending ? '等待写入 · ' + pending : causes ? '触发原因 · ' + causes : '')
  setMessage('issue', problem || view?.warning || '')
  el('toggle').textContent = test ? '停止测试' : '开始测试'
  el('toggle').className = test ? 'btn danger' : 'btn primary'
  el('toggle').disabled = busy || !view?.canToggle
  el('read').disabled = busy || !view?.canLoad
  el('open').disabled = busy
}

function errorText(err) {
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return '请求超时，请核对状态后再操作。'
  if (err instanceof SyntaxError) return 'JSON 格式错误，请检查文件是否完整。'
  if (err instanceof TypeError) return '无法读取数据，请检查文件或面板连接。'
  return err.message
}

async function refresh() {
  clearTimeout(timer)
  if (busy || document.hidden || supported === false) return
  const ticket = ++generation
  try {
    if (supported === undefined) supported = await supportsCapture(request)
    const current = supported && await readStatus(request)
    if (ticket !== generation) return
    usb = current
    drawStatus()
  } catch (err) {
    if (ticket !== generation) return
    usb = undefined
    drawStatus(errorText(err))
  } finally {
    if (ticket === generation && supported !== false && !document.hidden) {
      timer = setTimeout(refresh, usb ? 2000 : 10000)
    }
  }
}

async function run(action) {
  if (busy) return
  busy = true
  generation++
  clearTimeout(timer)
  drawStatus()
  setMessage('result', '')
  el('result').className = ''
  try {
    setMessage('result', await action())
  } catch (err) {
    el('result').className = 'problem'
    setMessage('result', errorText(err))
  } finally {
    busy = false
    drawStatus()
    refresh()
  }
}

el('apply').onclick = () => run(async () => {
  usb = await saveSettings(usb, changes(), request)
  return usb.test ? '设置已生效，本次测试从原开始时间计时。' : '设置已保存。'
})
el('toggle').onclick = () => run(async () => {
  usb = await toggleCapture(usb, request, changes())
  return usb.test ? '已开始测试，首份记录已写入 USB。' : '已停止测试。点「读取 USB 日志」查看最新记录。'
})
el('read').onclick = () => run(async () => {
  load(await readArchive(usb, request), 'USB')
  return '已读取当前快照，继续采集后可重新读取。'
})
el('open').onclick = () => el('file').click()
el('file').onchange = () => {
  const file = el('file').files[0]
  el('file').value = ''
  if (!file) return
  run(async () => {
    if (file.size > maxBytes) throw new Error('文件超过 16 MiB，请选择单段 JSON。')
    load(JSON.parse(await file.text()), '本地文件')
    return '已在浏览器中载入，未上传文件。'
  })
}
document.addEventListener('visibilitychange', refresh)
refresh()

let groups = [], selected, matches, shown
const phases = { start:'开始测试', sample:'定时采样', incident:'重大事件', resumed:'恢复写入', stop:'手动停止',
  expired:'自动停止', eject:'安全弹出', shutdown:'服务退出' }

function stamp(row) {
  return row.diagnostic?.time || row.event?.wall_time || row.first
}

function load(data, origin) {
  const parsed = sessions(data)
  groups = parsed
  el('session').replaceChildren(...groups.map((g, index) =>
    new Option(time(stamp(g.rows[0]), true) + ' · ' + g.id.slice(0, 6) + ' · ' + g.rows.length + ' 条', index)))
  el('origin').textContent = origin + ' · 共 ' + groups.length + ' 次测试'
  el('empty').hidden = true
  el('report').hidden = false
  choose(data.plugin)
}

function choose(preferred) {
  const all = groups[el('session').selectedIndex]
  const choices = pluginChoices(all)
  el('plugin').hidden = !choices.length
  el('plugin').replaceChildren(new Option('全部插件与系统',''),
    ...choices.map(p => new Option(pluginName(p),pluginKey(p))))
  if (choices.length === 1 && pluginKey(choices[0]) === preferred) el('plugin').value = preferred
  select()
}

const sources = { market:'社区', script:'脚本', local:'本地' }
const states = { running:'运行中', stopped:'已停止', starting:'启动中', stopping:'停止中',
  failed:'失败', waiting_usb:'等待原盘', usb_detached:'已断开', backoff:'等待重试' }
const actions = { install:'安装', update:'更新', start:'启动', stop:'停止', action:'执行动作',
  healthcheck:'健康检查', quarantine:'隔离', rollback:'回退', uninstall:'卸载', configure:'配置',
  usb_detached:'USB 断开', exit:'进程退出' }
const results = { success:'成功', failed:'失败', pending:'进行中', rolled_back:'已回退' }
const pluginName = p => [p.name || p.id || '未识别插件', p.name && p.id !== p.name && p.id].filter(Boolean).join(' · ')
const pluginLabel = p => [pluginName(p),p.version && 'v'+p.version,sources[p.origin]].filter(Boolean).join(' · ')
const pluginState = p => p.kind === 'page' ? '静态页面' : p.kind === 'runtime' ? '公共组件' : states[p.state] || p.state || '—'
const memory = p => p.kind === 'page' || p.kind === 'runtime' ? '—' : units(p.rss_bytes,1024**2,' MiB')

function select() {
  selected = selectPlugin(groups[el('session').selectedIndex],el('plugin').value)
  const a = analyze(selected)
  const latest = new Map()
  for (const row of selected.rows) {
    const plugins = row.diagnostic?.plugins
    if (Array.isArray(plugins)) for (const p of plugins) if (pluginKey(p)) latest.set(pluginKey(p),p)
  }
  el('plugin-status').hidden = !latest.size
  el('plugin-status').replaceChildren(...[...latest.values()].map(p => {
    const box = node('div','','inset')
    const crashes = Number.isFinite(p.crashes) && p.kind !== 'page' && p.kind !== 'runtime' ? ' · 崩溃 '+p.crashes+' 次' : ''
    box.append(node('strong',pluginLabel(p)),node('div',pluginState(p)+' · '+memory(p)+crashes,'muted'))
    if (p.last_error) box.append(node('div',p.last_error,'problem'))
    return box
  }))
  el('save').textContent = selected.plugin ? '导出所选插件' : '导出所选测试'
  el('metrics').hidden = el('coverage').hidden = !!selected.plugin
  setMessage('outcomes', summarizeOperations(selected).join(' · '))
  el('history').hidden = !a.history.length
  el('history').replaceChildren(...a.history.map(historyPanel))
  el('scope').textContent = (selected.plugin ? '仅导出该插件在本次测试中的记录。' : '导出本次测试的全部记录。') +
    '搜索和类别筛选只影响显示。共 ' + a.samples + ' 个采样点。'
  const values = [
    ['CPU 峰值', units(a.cpuPeak, 1, '%')],
    ['最低可用内存', units(a.memLow, 1024 ** 2, ' MiB')],
    ['DNS 新增错误', a.dnsErrors ?? '—'],
    ['网口错误 / 丢包', (a.netErrors ?? '—') + ' / ' + (a.drops ?? '—')],
  ]
  el('metrics').replaceChildren(...values.map(([label, value]) => {
    const item = node('div', '', 'metric')
    item.append(node('small', label), node('strong', value))
    return item
  }))
  el('coverage').textContent = (a.partial ? '记录缺少开头或计数已重置，结果可能不完整。' : '') +
    '错误与丢包仅统计相邻样本的可比增量，— 表示数据不足。'
  el('filter').value = el('type').value = ''
  filter()
}

function historyPanel(sample) {
  const panel = node('details', '', 'inset')
  const points = sample.before
  const summary = '事前回看 · ' + points.length + ' 个点 · ' + time(points[0]?.time) + ' – ' + time(points.at(-1)?.time)
  panel.append(node('summary', summary))
  panel.ontoggle = () => {
    if (!panel.open || panel.childElementCount > 1) return
    const byPlugin = !!selected.plugin
    panel.append(node('p', byPlugin ? '仅显示所选插件的事前状态和进程内存。' :
      '最多回看 3 分钟。插件内存为合计值，上方可选择单个插件查看。', 'muted'))
    const plots = node('div', '', 'presets')
    const series = byPlugin ? [['rss_bytes','插件内存峰值',1024**2,' MiB']] :
      [['cpu_percent','CPU 峰值',1,'%'],['mem_available_bytes','最低可用内存',1024**2,' MiB']]
    for (const [key,title,scale,suffix] of series) {
      const values = points.map(p => (byPlugin ? p.plugins[0] : p)[key]).filter(Number.isFinite)
      if (values.length < 2) continue
      const cpu = key === 'cpu_percent'
      const peak = cpu || byPlugin ? Math.max(...values) : Math.min(...values)
      const plot = node('div', title + ' ' + units(peak,scale,suffix))
      const ns = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(ns,'svg')
      svg.setAttribute('viewBox','0 0 240 40')
      svg.setAttribute('aria-hidden','true')
      const path = document.createElementNS(ns,'polyline')
      const high = cpu ? 100 : Math.max(...values)
      const low = cpu ? 0 : Math.min(...values)
      path.setAttribute('points', values.map((v,i) =>
        (i*240/(values.length-1)).toFixed(1) + ',' + (37 - 34*(v-low)/Math.max(1,high-low)).toFixed(1)).join(' '))
      svg.append(path)
      plot.append(svg)
      plots.append(plot)
    }
    panel.append(plots)
    const scroll = node('div', '', 'history-table')
    scroll.tabIndex = 0
    const table = node('table', '', 'table')
    const head = table.createTHead().insertRow()
    const labels = byPlugin ? ['时间','运行状态','插件内存','版本'] : ['时间','CPU','可用内存','收 / 发 Mbps','连接数','运行插件','插件内存','DNS 当日错误']
    for (const label of labels) head.append(node('th',label))
    const body = table.createTBody()
    for (const p of points) {
      const row = body.insertRow()
      const plug = byPlugin && p.plugins[0]
      for (const value of plug ? [time(p.time),pluginState(plug),memory(plug),plug.version || '—'] :
        [time(p.time),units(p.cpu_percent,1,'%'),units(p.mem_available_bytes,1024**2,' MiB'),
        units(p.rx_bps,1e6,'') + ' / ' + units(p.tx_bps,1e6,''),units(p.conntrack_entries,1,''),
        units(p.plugins_running,1,''),units(p.plugin_memory_mb,1,' MiB'),units(p.dns_errors_today,1,'')]) {
        row.insertCell().textContent = value
      }
    }
    scroll.append(table)
    panel.append(scroll)
  }
  return panel
}

function category(row) {
  return row.diagnostic ? 'sample' : row.event ? row.plugin ? 'operation' : 'event' : row.source.startsWith('host/') ? 'host' : 'plugin'
}

function filter() {
  const search = el('filter').value.trim().toLowerCase()
  const type = el('type').value
  matches = selected.rows.filter(row => (!type || category(row) === type) &&
    (!search || JSON.stringify(row).toLowerCase().includes(search)))
  shown = 0
  el('rows').replaceChildren()
  more()
}

function line(row) {
  const item = document.createElement('li')
  const dt = node('time', time(stamp(row)), 'muted')
  dt.title = time(stamp(row), true)
  const { diagnostic: s, event, source, message, count } = row
  if (s) {
    const info = document.createElement('details')
    const p = selected.plugin && s.plugins[0]
    const summary = selected.plugin ? (p ? [pluginState(p),memory(p),p.last_error].filter(Boolean).join(' · ') : '事前记录') :
      hasMonitor(s) ? 'CPU ' + units(s.cpu_percent, 1, '%') + ' · 下行 ' +
      units(s.rx_bps, 1e6, ' Mbps') + ' · 上行 ' + units(s.tx_bps, 1e6, ' Mbps') : '监控数据不足，展开查看原始记录'
    const causes = causeNames(s.causes)
    info.append(node('summary', causes ? causes + ' · ' + summary : summary))
    info.ontoggle = () => {
      if (info.open && !info.querySelector('pre')) info.append(node('pre', JSON.stringify(s, null, 2)))
    }
    item.append(dt, node('span', Object.hasOwn(phases, s.phase) ? phases[s.phase] : '采样', 'badge blue'), info)
  } else if (owner(row)) {
    const plugin = owner(row)
    const content = node('div','','plugin-content')
    content.append(node('div',pluginLabel(plugin),'muted'))
    if (event) {
      const action = actions[event.kind.split('.')[1]] || event.kind
      content.append(node('strong',action+' · '+(results[event.result] || event.result || '—'),event.result === 'failed' ? 'problem' : ''))
    }
    if (message || !event) content.append(node('span',message || '（空行）'))
    if (count > 1) content.append(node('span',' × '+count,'muted'))
    item.append(dt, node('span',event ? '插件操作' : '插件输出','badge teal'),content)
  } else if (event) {
    const label = operationLabel(event) || event.kind + ' · ' + (event.result || '—')
    item.append(dt, node('span', '系统事件', 'badge violet'), node('span', label, event.result === 'failed' ? 'problem' : ''))
  } else {
    const label = source === 'host/init' ? '启动' : source === 'host/daemon' ? '主程序' : source
    const content = node('div', '')
    content.append(node('span', message || '（空行）'))
    if (count > 1) content.append(node('span', ' × ' + count, 'muted'))
    item.append(dt, node('span', label, 'badge teal'), content)
  }
  return item
}

function more() {
  const page = matches.slice(shown, shown + 40)
  el('rows').append(...page.map(line))
  shown += page.length
  el('more').hidden = shown >= matches.length
  el('count').textContent = shown + ' / ' + matches.length + ' 条'
}

el('session').onchange = choose
el('plugin').onchange = select
el('filter').oninput = el('type').onchange = filter
el('more').onclick = more
el('save').onclick = () => {
  const a = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(exportSession(selected))], {type:'application/json'}))
  a.href = url
  const suffix = selected.plugin ? '-' + selected.plugin.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,64) : ''
  a.download = 'usb-diagnostics-' + selected.id + suffix + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
el('clear').onclick = () => {
  groups = []
  selected = matches = undefined
  el('session').replaceChildren()
  el('plugin').replaceChildren()
  el('plugin-status').replaceChildren()
  el('rows').replaceChildren()
  el('metrics').replaceChildren()
  el('history').replaceChildren()
  setMessage('outcomes', '')
  el('filter').value = ''
  el('report').hidden = true
  el('empty').hidden = false
  el('origin').textContent = '仅在此浏览器中处理'
  setMessage('result', '')
  el('open').focus()
}
