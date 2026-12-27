// Optional integration test. All browser requests are fulfilled locally.
const { chromium } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const sdk = path.join(process.env.ZTEPLUS_ROOT || '../zteplus', 'src/zteplus/internal/server/assets')
const host = 'http://plugin.test'
const base = '/api/v1/rpkg-ui/usb-diagnostics/'
const usb = '/api/v1/rpkg/usb'
const capture = usb + '/diagnostics'
const disk = { mount_point:'/mnt/usb', fs_type:'ntfs3', volume_id:'demo', free_bytes: 8 * 1024 ** 3 }
const status = { bound_volume_id:'demo', active_volume:disk, events:false, plugin_logs:false }
const writes = []
const errors = []
let supported = true
let reads = 0
async function serve(route) {
  const request = route.request()
  const { origin, pathname } = new URL(request.url())
  const method = request.method()
  const json = value => route.fulfill({json:value})
  if (origin !== host) { errors.push('unexpected external request'); return route.abort() }
  if (pathname === usb && method === 'GET') return json(status)
  if (pathname === '/api/v1/auth/state' && method === 'GET') return json({authenticated:true, csrf_token:'mock'})
  if (pathname === capture) {
    if (!supported) return route.fulfill({status:404,contentType:'text/plain'})
    if (method === 'HEAD') return route.fulfill({status:404,contentType:'application/json'})
    if (method === 'PUT') {
      if (request.headers()['x-csrf-token'] !== 'mock') return route.fulfill({status:403})
      const value = request.postDataJSON()
      writes.push(value)
      status.test = value.enabled ? {session:'focus',samples:4,started:'2026-01-02T03:00:00Z',
        until:'2026-01-02T04:00:00Z',last_write:'2026-01-02T03:00:45Z'} : undefined
      return json(status)
    }
    if (method === 'GET') { reads++; return json(archive) }
  }
  const sdkAsset = {'/api/v1/rpkg-sdk/theme.css':'rpkg-theme.css','/api/v1/rpkg-sdk/bridge.js':'rpkg-bridge.js'}[pathname]
  const file = sdkAsset ? path.join(sdk,sdkAsset) :
    pathname.startsWith(base) && path.join(root,'plugin/web',pathname.slice(base.length)||'index.html')
  if (!file || !fs.existsSync(file)) { errors.push('missing '+pathname);return route.fulfill({status:404}) }
  return route.fulfill({path:file,headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'"}})
}
const at = '2026-01-02T03:00:00Z'
const snap = (phase,cpu,n) => ({session:'focus',diagnostic:{phase, time:at, cpu_percent:cpu,
  mem_available_bytes:128*1024**2, dns:{errors_today:n}, ethernet:[{interface:'eth0',rx_errors:n, tx_dropped:0}]}})
const archive = {format:'zteplus-usb-diagnostics-v1', segments:[[
  {session:'old',source:'demo',message:'other-run',count:1,first:at},snap('start',11,6),
  {session:'focus',event:{wall_time:at,kind:'dns.switch',result:'failed'}},
  {session:'focus',source:'host/init',message:'<img src=x onerror=alert(1)>',count:2,first:at},
  {session:'focus',source:'demo',message:'upstream timeout',count:3,first:at},
  snap('stop',78,8)
]]}

async function main(){
  assert(fs.existsSync(path.join(root,'plugin/web/index.html')),'missing plugin page')
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true})
  try {
    const page = await browser.newPage({viewport:{width:980,height:820},acceptDownloads:true,timezoneId:'Asia/Singapore'})
    page.setDefaultTimeout(6000)
    await page.route('**/*',serve)
    page.on('pageerror',e=>errors.push(e.message))
    const button = name => page.getByRole('button',{name,exact:true})
    const text = str => page.getByText(str,{exact:true}).first().waitFor()
    const screen = async name => {
      await page.waitForTimeout(250)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
      for (const selector of ['#toggle', '#open', '#read']) {
        const contrast = await page.locator(selector).evaluate(btn => {
          const style = getComputedStyle(btn)
          function brightness(rgb) {
            return rgb.match(/\d+/g).slice(0,3).map(n => +n / 255)
              .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
              .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
          }
          const a = brightness(style.color), b = brightness(style.backgroundColor)
          return (Math.max(a,b) + .05)/(Math.min(a,b) + .05)
        })
        assert(contrast>4.49, name+' '+selector+' contrast '+contrast)
      }
      if(process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,'plugin-'+name+'.png'),fullPage:true})
    }
    await page.goto(host+base)
    await text('未开启')
    for (const label of ['说明','注意','警告']) await text(label)
    assert.equal(writes.length,0)
    assert.equal(reads,0)
    await screen('idle')
    await button('开始测试').click()
    await text('记录中')
    assert.deepEqual(writes,[{volume_id:'demo',enabled:true}])
    status.active_volume = null
    await text('等待原盘')
    assert(await button('停止测试').isEnabled())
    assert(await button('读取 USB 日志').isDisabled())
    status.active_volume = disk
    status.log_error = '空间不足'
    await text('写入异常')
    delete status.log_error
    await text('记录中')
    await button('停止测试').click()
    await text('未开启')
    assert.equal(reads,0)
    await button('读取 USB 日志').click()
    await text('upstream timeout')
    await text('<img src=x onerror=alert(1)>')
    assert(!await page.locator('img[src=x]').count())
    await text('78%')
    await page.getByRole('searchbox').fill('timeout')
    await text('1 / 1 条')
    assert.equal(await page.getByText('dns.switch · failed').count(),0)
    await page.getByRole('searchbox').fill('')
    await page.getByLabel('日志类别').selectOption('event')
    await text('dns.switch · failed')
    await page.getByLabel('日志类别').selectOption('')
    await page.getByLabel('选择测试').selectOption('1')
    await text('other-run')
    await page.getByLabel('选择测试').selectOption('0')
    await screen('analysis')
    await page.setViewportSize({width:320,height:700})
    await page.emulateMedia({colorScheme:'dark'})
    await screen('small')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出所选测试').click()])
    const exported = JSON.parse(fs.readFileSync(await download.path(),'utf8'))
    assert.deepEqual(exported.segments.flat(),archive.segments.flat().slice(1))
    assert.equal(writes.length,2)
    supported=false
    await page.reload()
    await text('仅本地分析')
    assert(await button('开始测试').isDisabled())
    await page.locator('input[type=file]').setInputFiles({name:'demo.json', mimeType:'application/json',buffer:Buffer.from(JSON.stringify(archive))})
    await text('upstream timeout')
    assert.equal(writes.length,2)
    assert.equal(reads,1)
    assert.deepEqual(errors,[])
    console.log('PASS: manual capture, recovery, warnings, safe rendering, selected export, local fallback, narrow dark layout')
  } finally {
    await browser.close()
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
