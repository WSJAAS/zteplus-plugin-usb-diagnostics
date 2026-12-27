import test from 'node:test'
import assert from 'node:assert/strict'
import { sessions, exportSession } from '../plugin/web/archive.js'

const format = 'zteplus-usb-diagnostics-v1'
const point = (session, phase, fields = {}) => ({session, diagnostic: {phase, time: '2026-01-02T03:04:05Z', ...fields}})
const log = (session, message) => ({session, source: 'host/daemon', message, count: 2})

test('selecting a test across segments exports only its own rows, newest test first', () => {
  const a = point('alpha', 'start')
  const b = log('alpha', 'timeout')
  const archive = {format, segments: [[a], [b, point('beta', 'start'), log('beta', 'another test')]]}
  const groups = sessions(archive)
  assert.deepEqual(groups.map(g => g.id), ['beta', 'alpha'])
  assert.deepEqual(exportSession(groups[1]), {format, segments: [[a], [b]]})
  assert.deepEqual(sessions([a, b])[0].rows, [a, b])
})

test('rejects unrelated JSON, incomplete rows and archives beyond the retention limit', () => {
  for (const input of [
    null, {}, [], {format: 'unknown', segments: [[log('x', 'private')]]},
    {format, segments: Array(9).fill([log('x', 'too many')])},
    [{message: 'missing session'}], [{session:'bad', diagnostic: {}}], [{session:'bad', source: {}, count: 1}],
  ]) assert.throws(() => sessions(input), /排障/)
})

test('sample summary compares the same interface across snapshots and ignores counter resets', async () => {
  const { analyze } = await import('../plugin/web/archive.js')
  const sample = (phase, cpu, mem, errors, ethernet) => point('one', phase, {
    cpu_percent: cpu, mem_available_bytes: mem, dns: { errors_today: errors }, ethernet
  })
  const [group] = sessions([
    sample('start', 15, 2048, 43, [{ interface: 'eth0', rx_errors: 9, tx_dropped: 10 }]),
    sample('sample', 91, 1024, 45, [{ interface: 'eth1', rx_errors: 200 }, {interface:'eth0', rx_errors: 12, tx_dropped: 11}]),
    log('one', 'error: retry'),
    sample('stop', 22, 4096, 0, [{ interface: 'eth0', rx_errors: 0, tx_dropped: 12 }]),
  ])
  const a = analyze(group)
  assert.equal(a.cpuPeak, 91)
  assert.equal(a.memLow, 1024)
  assert.equal(a.dnsErrors, 2)
  assert.equal(a.netErrors, 3)
  assert.equal(a.drops, 2)
  assert.equal(a.samples, 3)
  assert.equal(a.partial, true)
  const sparse = analyze(sessions([point('one', 'sample')])[0])
  for (const key of ['cpuPeak', 'memLow', 'netErrors', 'dnsErrors', 'drops']) assert.equal(sparse[key], null)
})

test('uninitialized monitor does not create a false 0 MiB minimum, valid zero CPU is preserved', async () => {
  const { analyze } = await import('../plugin/web/archive.js')
  const boot = point('run', 'start', {sample_time:'0001-01-01T00:00:00Z', cpu_percent:0, mem_available_bytes:0, mem_total_bytes:0})
  const idle = point('run', 'sample', {sample_time:'2026-01-02T03:04:05Z', cpu_percent:0, mem_available_bytes:1024, mem_total_bytes:2048})
  assert.equal(analyze(sessions([boot])[0]).cpuPeak, null)
  const report = analyze(sessions([boot, idle])[0])
  assert.equal(report.cpuPeak, 0)
  assert.equal(report.memLow, 1024)
})

test('history is grouped per incident and never changes live sample counts, counters or export', async () => {
  const {analyze} = await import('../plugin/web/archive.js')
  const before = [
    {time:'2026-01-02T03:04:01Z', cpu_percent:98, mem_available_bytes:1024, plugin_memory_mb:9, dns_errors_today:100},
    {time:'2026-01-02T03:04:03Z', cpu_percent:8, mem_available_bytes:2048, plugin_memory_mb:11, dns_errors_today:101}
  ]
  const start = point('one', 'start', {cpu_percent:3, mem_available_bytes:8192, before, causes:[{code:'plugin_exit'}]})
  const groups = sessions([start,point('old','start')])
  const summary = analyze(groups[1])
  assert.equal(summary.samples, 1)
  assert.equal(summary.cpuPeak, 3)
  assert.equal(summary.memLow, 8192)
  assert.equal(summary.dnsErrors, null)
  assert.deepEqual(summary.history, [start.diagnostic])
  assert.deepEqual(analyze(groups[0]).history, [])
  assert.deepEqual(exportSession(groups[1]).segments, [[start]])
})

test('an update is complete only on confirmation, never on upload, preview or staging', async () => {
  const { summarizeOperations } = await import('../plugin/web/archive.js')
  const event = (kind, result) => ({session:'test', event:{kind,result}})
  const outcome = (...rows) => summarizeOperations(sessions(rows)[0])
  const apply = event('ota.apply','success')
  assert.deepEqual(outcome(event('ota.preview','success')), [])
  assert.deepEqual(outcome(apply), ['更新已应用，待确认'])
  assert.deepEqual(outcome(apply,event('ota.confirm','success')), ['升级已确认'])
  assert.deepEqual(outcome(apply,event('ota.confirm','failed')), ['升级确认失败'])
  assert.deepEqual(outcome(event('ota.confirm','failed'),event('ota.rollback','success')), ['已回退'])
  assert.deepEqual(outcome(event('ota.rollback','failed')), ['回退失败'])
  assert.deepEqual(outcome(event('clock.adjust','success')), ['校时写入成功'])
  assert.deepEqual(outcome(event('clock.adjust','failed')), ['校时写入失败'])
  assert.deepEqual(outcome(event('clock.step','success')), ['检测到系统时间跳变'])
  assert.deepEqual(outcome(event('clock.adjust','partial'),event('ota.confirm','success')), ['升级已确认','校时部分成功'])
})

test('a malformed or oversized lookback cannot expand into an unbounded table', () => {
  const p = {time:'2026-01-02T03:04:03Z'}
  for (const before of [{}, [null], [{time:5}], Array(91).fill(p)]) {
    assert.throws(() => sessions([point('bad', 'start', {before})]), /排障/)
  }
  assert.equal(sessions([point('ok','start',{before:Array(90).fill(p)})]).length,1)
})

test('selecting one plugin retains its operations, output, error and pre-incident states only', async () => {
  const { pluginChoices, selectPlugin } = await import('../plugin/web/archive.js')
  const demo = {id:'demo', name:'社区示例',version:'2.1.0',origin:'market'}
  const other = {id:'another',name:'旁路工具',version:'2.1.0',origin:'local'}
  const before = [{time:'2026-01-02T03:04:03Z',cpu_percent:50,plugins:[
    {...demo, state:'running',rss_bytes:4194304},{...other,state:'running',rss_bytes:1024000}]}]
  const event = { session:'alpha', plugin:demo, event:{kind:'plugin.update',result:'failed'}, message:'disk full' }
  const old = log('alpha','legacy output')
  old.source='demo'
  const data = {format,segments:[
    [event,{session:'alpha',plugin:other,source:'another',message:'private-output',count:1},old],
    [point('alpha','start',{before,plugins:[{...demo,state:'failed',last_error:'service down'},other],network_error:'private-network'}),
      log('alpha','host-only')]]}
  const group = sessions(data)[0]
  assert.deepEqual(pluginChoices(group).map(p=>p.id).sort(),['another','demo'])
  const result = selectPlugin(group,'demo')
  assert.deepEqual(result.rows.slice(0,2),[event,old])
  const snapshot = result.rows[2].diagnostic
  assert.equal(snapshot.plugins[0].last_error,'service down')
  assert.equal(snapshot.before[0].plugins[0].rss_bytes,4194304)
  const exported = exportSession(result)
  assert.equal(exported.plugin,'demo')
  assert.doesNotMatch(JSON.stringify(exported), /private-|another|旁路工具|host-only/)
  assert.equal(sessions(exported)[0].rows.length,3)
  assert.deepEqual(exportSession(selectPlugin(group,'')), data)
})

test('inconsistent source tags cannot attach host or other plugin messages to a plugin export', async () => {
  const {selectPlugin} = await import('../plugin/web/archive.js')
  const plugin = {id:'demo'}
  const [group] = sessions([
    {session:'s', source:'host/daemon', plugin, message:'host-only', count:1},
    {session:'s', source:'other', plugin, message:'other-only', count:1},
    {session:'s', event:{kind:'ota.confirm'}, plugin, message:'system-only'},
    {session:'s', source:'demo', plugin, message:'good', count:1},
  ])
  assert.deepEqual(selectPlugin(group,'demo').rows.map(r=>r.message),['good'])
})
