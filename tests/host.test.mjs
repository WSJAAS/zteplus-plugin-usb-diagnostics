import test from 'node:test'
import assert from 'node:assert/strict'
import { state } from '../plugin/web/host.js'

const disk = { volume_id: 'one', free_bytes: 128 * 1024 * 1024 }
const usb = { bound_volume_id: 'one', active_volume: disk, events: true, plugin_logs: false }
const active = { ...usb, test: {session: 'active', samples: 4} }

test('only a bound, writable USB can start a test; a paused test can always be stopped', () => {
  assert.equal(state(usb).canToggle, true)
  for (const change of [
    { active_volume: undefined }, {active_volume: {...disk, volume_id:'two'}},
    { active_volume: {...disk, read_only:true} }, {ejected:true},
  ]) {
    assert.equal(state({...usb, ...change}).canToggle, false)
    const running = state({...active, ...change})
    assert.equal(running.canToggle, true)
    assert.equal(running.canLoad, false)
    assert.match(running.warning, /未写入/)
  }
  assert.equal(state({...usb, active_volume: {...disk, free_bytes: 1}}).canToggle, false)
  assert.equal(state({...usb, active_volume: {...disk, free_bytes: 1}}).canLoad, true)
  assert.equal(state({...active, log_error:'空间不足'}).label, '写入异常')
  assert.equal(state(active).label, '记录中')
  assert.equal(state(usb).label, '未开启')
})

test('checking capability never downloads history or triggers collection', async () => {
  const { supportsCapture } = await import('../plugin/web/host.js')
  for (const [status, type, expected] of [[404,'text/plain',false], [404,'application/json; charset=utf-8',true],
    [200,'application/json',true], [409,'application/json',true], [200,'text/html',false], [501,'application/json',false]]) {
    const probe = async (url, opts) => {
      assert.equal(url, '/api/v1/rpkg/usb/diagnostics')
      assert.equal(opts.method, 'HEAD')
      assert.equal(opts.mode, 'same-origin')
      return new Response(null, {status, headers: {'Content-Type': type}})
    }
    assert.equal(await supportsCapture(probe), expected)
  }
})

test('start and stop use a fresh session and exactly the displayed volume, never change ordinary archives', async () => {
  const { toggleCapture } = await import('../plugin/web/host.js')
  for (const current of [usb, {...active, active_volume:null}]) {
    const writes = []
    const request = async (url, opts) => {
      assert.equal(opts.mode, 'same-origin')
      if (url === '/api/v1/auth/state') return Response.json({authenticated:true, csrf_token:'demo'})
      if (url === '/api/v1/rpkg/usb') return Response.json(current)
      assert.equal(url, '/api/v1/rpkg/usb/diagnostics')
      assert.equal(opts.method, 'PUT')
      assert.equal(opts.headers['X-CSRF-Token'], 'demo')
      writes.push(JSON.parse(opts.body))
      return Response.json(current.test ? usb : active)
    }
    const result = await toggleCapture(current, request)
    assert.equal(!!result.test, !current.test)
    assert.deepEqual(writes, [{volume_id:'one',enabled:!current.test}])
  }
})

test('a replaced disk or a different test in another tab cancels the command before mutation', async () => {
  const { toggleCapture } = await import('../plugin/web/host.js')
  for (const [before, now] of [[usb,{...usb,bound_volume_id:'other'}], [usb, active],
    [active,{...active,test:{session:'replacement'}}], [active,usb], [usb,{...usb,ejected:true}]]) {
    let writes = 0
    await assert.rejects(toggleCapture(before,async (url,opts) => {
      if (opts.method === 'PUT') writes++
      return Response.json(url.endsWith('/auth/state') ? {authenticated:true,csrf_token:'demo'} : now)
    }), /状态已变化/)
    assert.equal(writes, 0)
  }
})

test('reading the archive does not mix up a newly bound volume with the one on screen', async () => {
  const { readArchive } = await import('../plugin/web/host.js')
  const archive = {format:'zteplus-usb-diagnostics-v1',segments:[[ {session:'s',source:'demo',count:1} ]]}
  let replacement = false
  const request = async (url, opts) => {
    assert.equal(opts.method ?? 'GET', 'GET')
    if (url.endsWith('/diagnostics')) return Response.json(archive)
    return Response.json(replacement ? {...usb, bound_volume_id:'different'} : usb)
  }
  assert.deepEqual(await readArchive(usb, request), archive)
  replacement = true
  await assert.rejects(readArchive(usb, request), /原盘/)
})
