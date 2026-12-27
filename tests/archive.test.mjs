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
