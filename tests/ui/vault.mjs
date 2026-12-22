// Run with ego lite against a fresh, empty loopback --demo vault. Never use a real account.
// ego-browser nodejs < tests/ui/vault.mjs
const name = 'brinevault'
const base = (typeof process !== 'undefined' && process.env?.APP_URL) || 'http://127.0.0.1:8787'
const space = 'BrineVault verification'
const entry = (await listTaskSpaces()).find(s => s.name === space)
const task = entry ? await useTaskSpace(space) : await createTaskSpace(space)
let step = 'check local origin'
try {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base)) throw Error()
  const page = entry ? task.page('p2') : await task.newPage()
  await page.goto(base + '/')
  const wait = selector => page.waitForSelector(selector,{timeout:15000})
  step = 'open empty demo'
  await wait('#vault:not([hidden]) #empty:not([hidden])')
  if (!await page.evaluate(async () => {
    const response = await fetch('/demo-session',{headers:{'X-BV-Demo':'1'},cache:'no-store'})
    return response.ok && document.querySelector('#count')?.textContent === '0'
  })) throw Error()

  step = 'check defaults and upload sample'
  await page.click('#sample')
  await wait('#sheet[open]')
  if (!await page.evaluate(() => ['inside','ai','external','by-name'].every(id => !document.getElementById(id).checked))) throw Error()
  await page.click('#inside')
  await page.click('#save')
  await wait('#rows .state.ready')
  step = 'search'
  await page.fill('#query','campaign')
  await page.click('#search button[type=submit]')
  await wait('#matches .match')
  if (!await page.evaluate(() => document.querySelector('#matches .match strong').textContent === 'coral-brief.md')) throw Error()

  step = 'verify worker restore'
  if (!await page.evaluate(async () => {
    const {BrineVault} = await import('/sdk/index.mjs')
    const session = await fetch('/demo-session',{headers:{'X-BV-Demo':'1'},cache:'no-store'})
    const vault = new BrineVault({baseUrl:location.origin,token:(await session.json()).token})
    try {
      const {items} = await vault.list()
      if (items.length !== 1 || items[0].name !== 'coral-brief.md') return false
      let bytes = 0, closed = false, decoder
      await vault.restore(items[0].id, new WritableStream({
        write(chunk) { bytes += chunk.length },
        close() { closed = true }
      }), {onProgress(p) { decoder = p.decoder }})
      return decoder === 'wasm' && closed && bytes > 0 && bytes === items[0].size
    } finally { vault.logout() }
  })) throw Error()

  step = 'revoke and confirm removal'
  await page.click('#matches .match')
  await wait('#sheet[open] #revoke:not([hidden])')
  await page.click('#revoke')
  await wait('#rows .state.revoked')
  await page.fill('#query','campaign')
  await page.click('#search button[type=submit]')
  await wait('#results:not([hidden])')
  if (!await page.evaluate(() => document.querySelector('#hits').textContent === '0 results')) throw Error()
  step = 'sign out'
  await page.click('#logout')
  await wait('#connect:not([hidden])')
  if (!await page.evaluate(() => !document.querySelector('#rows').children.length && !document.querySelector('#token').value)) throw Error()
  console.log('MNC-UI PASS ' + name)
} catch {
  console.log('MNC-UI FAIL ' + name + ': ' + step)
  throw Error(step)
}
