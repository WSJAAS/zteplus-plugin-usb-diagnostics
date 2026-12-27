const startReserve = 64 * 1024 * 1024 + 64 * 1024

export function state(usb) {
  const { active_volume: disk, bound_volume_id: id, test } = usb
  const ready = !!id && disk?.volume_id === id && !disk.read_only && !usb.ejected
  const low = ready && !test && disk.free_bytes <= startReserve
  let label = test ? '记录中' : '未开启'
  let warning = ''
  if (!id) {
    label = '未绑定'
    warning = '请先在插件中心的「USB 存储」中绑定可写分区。'
  } else if (!ready) {
    label = usb.ejected ? '已弹出' : disk?.read_only ? '只读' : '等待原盘'
    warning = disk?.read_only ? '请将原盘恢复为可写。' : '请接回已绑定的原盘。'
  } else if (low) {
    label = '空间不足'
    warning = '请清理 USB，启动时需留出 64 MiB 以上的可用空间。'
  } else if (test && usb.log_error) {
    label = '写入异常'
    warning = usb.log_error + '。请检查空间和写入权限。'
  }
  if (test && warning) warning += '未写入的记录可能丢失。'
  return { label, warning, canLoad: ready, canToggle: !!id && (!!test || (ready && !low)) }
}

const usbPath = '/api/v1/rpkg/usb'
const capturePath = usbPath + '/diagnostics'
const sameOrigin = { mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error' }

function checkSession(response) {
  if (response.status === 401 || response.status === 403) throw new Error('登录已失效或权限不足，请刷新主面板。')
}

// The host returns a JSON 404 for an empty archive; an unknown route
// returns plain text. HEAD does not transfer the archive into the page.
export async function supportsCapture(request = fetch) {
  const r = await request(capturePath, { ...sameOrigin, method: 'HEAD' })
  checkSession(r)
  return [200, 404, 409].includes(r.status) && /^application\/json\b/i.test(r.headers.get('content-type'))
}

async function json(request, path, options = {}) {
  const r = await request(path, { ...sameOrigin, ...options })
  checkSession(r)
  if (!r.headers.get('content-type')?.includes('application/json')) {
    throw new Error('宿主未提供 USB 排障接口，可以导入本地日志。')
  }
  const value = await r.json()
  if (!r.ok) throw new Error(value.message || 'USB 排障请求失败，请检查原盘。')
  return value
}

export function readStatus(request = fetch) {
  return json(request, usbPath)
}

export function toggleCapture(displayed, request = fetch, settings) {
  return update(displayed, {enabled: !displayed.test, settings: displayed.test ? undefined : settings}, request)
}

export function saveSettings(displayed, settings, request = fetch) {
  return update(displayed, {settings}, request)
}

async function update(displayed, change, request) {
  const auth = await json(request, '/api/v1/auth/state')
  if (!auth.authenticated || !auth.csrf_token) throw new Error('请重新登录主面板。')
  const current = await readStatus(request)
  if (!current.bound_volume_id || (change.enabled !== undefined && !state(current).canToggle) ||
      current.bound_volume_id !== displayed.bound_volume_id ||
      !!current.test !== !!displayed.test || current.test?.session !== displayed.test?.session) {
    throw new Error('USB 或测试状态已变化，请确认当前状态后再操作。')
  }
  if (change.settings) {
    if (!current.test_options || !displayed.test_options) throw new Error('当前宿主不支持调整采样设置。')
    if (Object.keys(change.settings).some(k => current.test_options[k] !== displayed.test_options[k])) {
      throw new Error('采样设置已变化，请核对后再保存。')
    }
  }
  const session = current.test_options ? current.test?.session : undefined
  return json(request, capturePath, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': auth.csrf_token },
    body: JSON.stringify({volume_id: current.bound_volume_id, session, ...change}),
  })
}

export async function readArchive(displayed, request = fetch) {
  async function checkDisk() {
    const current = await readStatus(request)
    if (!state(current).canLoad || current.bound_volume_id !== displayed.bound_volume_id) {
      throw new Error('原盘状态已变化，请检查 USB 连接。')
    }
  }
  await checkDisk()
  const archive = await json(request, capturePath)
  await checkDisk()
  return archive
}
