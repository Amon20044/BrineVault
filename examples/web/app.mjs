import { BrineVault } from '/sdk/index.mjs'
import { bytes, totals, consent, stateLabel } from './view.mjs'

const $ = id => document.getElementById(id)
const sheet = $('sheet')
const text = (id, value) => { $(id).textContent = value }
const show = (id, visible = true) => { $(id).hidden = !visible }
const note = (message, id = 'notice', error = false) => {
  text(id, message)
  $(id).classList.toggle('error', error)
}
const message = error => ({
  forbidden:'This account does not have permission for that action.',
  unauthorized:'Check the access token and try again.',
  not_found:'This file is no longer available. Refresh your vault.',
  provider_unavailable:'The embedding model is unavailable. Files remain restorable.',
  invalid_name:'Choose a shorter file name without slashes or control characters.',
  unsupported:'The file is stored. This format cannot be indexed.',
  worker_unavailable:'This browser cannot run a restore worker. Use the desktop CLI.',
  worker_failed:'Restore worker failed. Check your connection and try again.',
  codec_integrity:'The decoder did not match this SDK. Reload or contact the vault operator.',
  stale_version:'The file changed. Reopen it and try again.',
  secure_context_required:'Open the vault over HTTPS or loopback for a verified restore.',
  missing_object:'A stored part is missing. Contact the vault operator for recovery.',
  too_large:'This file is larger than the vault allows.',
  idempotency_conflict:'The upload changed. Close the sheet and start a new upload.'
}[error?.code] || (error?.name === 'AbortError' ? 'Transfer cancelled.' :
  error?.code ? 'Operation stopped (' + error.code + '). Refresh and retry.' :
  'Could not complete the request. Check the connection and retry.'))

function element(tag, content, className) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (content != null) el.textContent = content
  return el
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns,'svg')
  const use = document.createElementNS(ns,'use')
  use.setAttribute('href','#i-' + name)
  svg.append(use)
  svg.setAttribute('aria-hidden','true')
  return svg
}
let client, session, next, items = [], selected, file, requestId, transfer
let pending = false, serial = 0, searchSeq = 0, refreshTimer
const active = state => ['queued','extracting','indexing'].includes(state)
function clearSearch() {
  searchSeq++
  $('query').value = ''
  $('matches').replaceChildren()
  show('results',false)
  show('catalog')
}
function signOut() {
  client?.logout()
  clearTimeout(refreshTimer)
  client = session = next = selected = file = undefined
  serial++
  transfer?.abort()
  sheet.close()
  items = []
  $('rows').replaceChildren()
  $('properties').replaceChildren()
  clearSearch()
  for (const id of ['workspace','destination','detail-name','filename','notice','auth-error','operation','target','hits','logical','physical','duplicates','indexes','savings','count','scope','estimate','consent']) text(id,'')
  for (const id of ['vault','workspace','destination','logout','busy']) show(id,false)
  show('connect')
  $('token').focus()
}
async function connect(token) {
  const button = $('auth').querySelector('button')
  button.disabled = true
  $('token').value = ''
  note('','auth-error')
  try {
    client = new BrineVault({baseUrl:location.origin, token})
    await load()
    show('connect',false)
    for (const id of ['vault','workspace','destination','logout']) show(id)
  } catch (error) {
    signOut()
    note(message(error),'auth-error',true)
  } finally {
    show('busy',false)
    button.disabled = false
  }
}
function render() {
  text('workspace', session.workspace)
  text('destination', session.deployment === 'server' ? 'Self-hosted vault' : 'Local vault')
  const summary = totals(items)
  for (const id of ['logical','physical','duplicates','indexes']) text(id,bytes(summary[id]))
  const reduced = summary.logical - summary.physical
  text('savings', reduced ? bytes(reduced) + ' saved' : '')
  text('scope', (next ? 'Loaded files only. ' : '') + 'Counts each original once. Excludes catalog overhead and shared-frame savings.')
  text('count', items.length + (next ? '+' : ''))
  show('empty', !items.length)
  show('more', Boolean(next))
  const rows = document.createDocumentFragment()
  for (const asset of items) {
    const row = element('button',null,'row')
    const glyph = element('span',null,'file-icon')
    glyph.append(icon('file'))
    const name = element('span',null,'name')
    const label = asset.policy.database === 'fulltext' ? 'Text search' : asset.policy.database === 'metadata' ? 'Name search' : ''
    const search = [label, asset.policy.ai_search !== 'off' ? 'AI search' : ''].filter(Boolean).join(' + ')
    name.append(element('strong',asset.name),element('small',bytes(asset.size) + ' · ' + (search || 'Storage only')))
    row.append(glyph, name, element('span',bytes(asset.stored) + ' stored','size'),
      element('span',stateLabel(asset.state),'state ' + asset.state), icon('right'))
    row.onclick = () => inspect(asset.id)
    rows.append(row)
  }
  $('rows').replaceChildren(rows)
}
async function load(append = false) {
  const current = client
  const run = ++serial
  clearTimeout(refreshTimer)
  const result = await current.list({limit:100,after:append ? next : undefined})
  if (run !== serial || current !== client) return
  session = result
  next = result.next
  items = append ? [...items, ...result.items] : result.items
  render()
  if (items.some(a => active(a.state))) {
    refreshTimer = setTimeout(async () => {
      if (current !== client || run !== serial) return
      try {
        for (const item of items.filter(a => active(a.state))) {
          const value = await current.status(item.id)
          if (current !== client || run !== serial) return
          Object.assign(item,value)
          if (selected?.id === item.id && selected.version === value.version && selected.revision === value.revision && sheet.open && !pending) {
            selected = value
            properties()
          }
        }
        render()
        if (items.some(a => active(a.state))) scheduleLoad()
      } catch { scheduleLoad() }
    },1500)
  }
}
function scheduleLoad() {
  refreshTimer = setTimeout(() => refresh(), 2500)
}
async function refresh(append = false) {
  clearSearch()
  note('')
  try { await load(append) }
  catch (error) {
    if (error.status === 401 || error.status === 403) {
      signOut()
      note(message(error),'auth-error',true)
    } else if (client) note(message(error),'notice',true)
  }
}
$('search').onsubmit = async event => {
  event.preventDefault()
  const query = $('query').value.trim()
  if (!query) return
  const seq = ++searchSeq
  note('Searching…')
  $('matches').replaceChildren()
  show('catalog',false)
  show('results',false)
  try {
    const {items:hits} = await client.search(query, {kind:$('kind').value})
    if (seq !== searchSeq) return
    note('')
    show('results')
    text('hits', hits.length === 1 ? '1 result' : hits.length + ' results')
    for (const hit of hits) {
      const row = element('button',null,'match')
      row.append(element('strong',hit.name || 'Indexed file'),element('span',hit.snippet),element('small',hit.citation))
      row.onclick = () => inspect(hit.id)
      $('matches').append(row)
    }
  } catch (error) {
    if (seq !== searchSeq) return
    show('catalog')
    note(message(error),'notice',true)
  }
}
$('clear').onclick = () => refresh()
$('query').oninput = () => {
  if (!$('query').value) { clearSearch(); note('') }
}
$('kind').onchange = () => {
  if ($('query').value.trim()) $('search').requestSubmit()
}
$('auth').onsubmit = event => { event.preventDefault(); connect($('token').value.trim()) }
$('logout').onclick = signOut
$('refresh').onclick = () => refresh()
$('more').onclick = () => refresh(true)

function chosenPolicy() {
  return consent({name:$('by-name').checked, inside:$('inside').checked, ai:$('ai').checked, deployment:session.deployment})
}
function permissions() {
  const p = chosenPolicy()
  const enabled = p.database !== 'off' || p.ai_search !== 'off'
  const extraction = p.database === 'fulltext' || p.ai_search !== 'off'
  const target = p.processing === 'self_hosted' ? 'on this workspace server' : 'on this device'
  const name = file?.name || selected?.name || ''
  const size = file?.size ?? selected?.size
  text('consent', !enabled ? 'Storage only. This copy will stay out of database and AI search.' :
    (extraction ? 'Process supported plain text up to 4 MiB ' + target + ' for this copy only.' : 'Index only this copy’s file name.') +
    ' Only your authorized account can retrieve it. Saving keeps model context off.')
  let estimate = 'No search data added.'
  if (enabled && name) {
    const nameSize = p.database === 'off' ? 0 : new TextEncoder().encode(name).length
    const copies = Number(p.database === 'fulltext') + Number(p.ai_search !== 'off')
    estimate = extraction && size > 4 * 1024 * 1024 ? 'Too large for text indexing. Storage and restore still work.' :
      extraction ? 'Estimated source text ' + bytes(size * copies + nameSize) + ', plus overlapping passages and index overhead.' :
      'Estimated name data ' + bytes(nameSize) + ', plus index overhead.'
    if (p.ai_search !== 'off') estimate += ' Vector size depends on the model.'
  } else if (enabled) estimate = 'Choose a file for an estimate.'
  text('estimate',estimate)
  $('save').disabled = !selected && !file
}
function setFile(value) {
  if (!value || pending) return
  file = value
  requestId = crypto.randomUUID()
  text('filename',file.name)
  text('filesize',bytes(file.size) + ' · Choose another')
  permissions()
}
function properties() {
  const a = selected
  text('detail-name',a.name)
  const facts = [
    ['File type',a.mediaType],['Original',bytes(a.size)],['Stored',bytes(a.stored)],
    ['Search data',bytes(a.derivativeBytes)],['Index',stateLabel(a.state)],
    ['Version',a.version + ' · Policy ' + a.revision]
  ]
  if (a.reused) facts.push(['Reuse','Matched an existing original on upload'])
  $('properties').replaceChildren(...facts.map(([label,value]) => {
    const row = element('div')
    row.append(element('dt',label),element('dd',value))
    return row
  }))
  show('retry',['failed','stale','provider_unavailable','dead_letter'].includes(a.state))
  show('revoke',a.policy.database !== 'off' || a.policy.ai_search !== 'off')
}
function openSheet(asset, upload) {
  clearSearch()
  note('')
  note('','operation')
  $('manage').reset()
  selected = asset
  file = undefined
  const editing = Boolean(asset)
  text('sheet-title', editing ? 'File details' : 'Upload file')
  text('save', editing ? 'Save permissions' : 'Upload file')
  text('target', 'Destination · ' + session.workspace + (session.deployment === 'server' ? ' / Server storage' : ' / Local storage'))
  for (const id of ['choose','compression']) show(id,!editing)
  for (const id of ['detail','danger']) show(id,editing)
  if (asset) {
    properties()
    $('by-name').checked = asset.policy.database !== 'off'
    $('inside').checked = asset.policy.database === 'fulltext'
    $('ai').checked = asset.policy.ai_search !== 'off'
  } else {
    text('filename','Choose a file or drop it here')
    text('filesize','One file at a time')
    if (upload) setFile(upload)
  }
  permissions()
  if (!sheet.open) sheet.showModal()
}
async function inspect(id) {
  const current = client
  try {
    const asset = await current.status(id)
    if (current === client && !sheet.open) openSheet(asset)
  } catch (error) { if (client === current) note(message(error),'notice',true) }
}
$('new').onclick = () => openSheet()
$('browse').onclick = () => { openSheet(); $('file').click() }
$('choose').onclick = () => $('file').click()
$('file').onchange = () => setFile($('file').files[0])
$('sample').onclick = () => openSheet(null,new File([
  '# Coral launch campaign\n\n', 'Share the campaign brief and design ideas with the review team.\n'.repeat(18)
], 'coral-brief.md',{type:'text/markdown'}))
for (const id of ['choose','empty']) {
  const zone = $(id)
  zone.ondragover = event => { event.preventDefault(); zone.classList.add('drag') }
  zone.ondragleave = () => zone.classList.remove('drag')
  zone.ondrop = event => {
    event.preventDefault()
    zone.classList.remove('drag')
    const entries = event.dataTransfer.files
    if (entries.length !== 1) {
      note('Choose one file at a time.',sheet.open ? 'operation' : 'notice',true)
      return
    }
    if (sheet.open) setFile(entries[0])
    else openSheet(null,entries[0])
  }
}
for (const id of ['by-name','inside','ai','codec']) {
  $(id).onchange = () => {
    if (id === 'inside' && $('inside').checked) $('by-name').checked = true
    if (id === 'by-name' && !$('by-name').checked) $('inside').checked = false
    if (!selected && file) requestId = crypto.randomUUID()
    permissions()
  }
}
$('close').onclick = () => sheet.close()
sheet.oncancel = event => { if (pending) event.preventDefault() }
sheet.onclose = () => {
  file = selected = undefined
  $('file').value = ''
  $('properties').replaceChildren()
  for (const id of ['detail-name','filename','operation','estimate']) text(id,'')
}
function block(on) {
  pending = on
  for (const control of sheet.querySelectorAll('button,input,select')) {
    if (!['cancel','external'].includes(control.id)) control.disabled = on
  }
  if (!on && sheet.open && !selected && !file) $('save').disabled = true
}
async function execute(task, initial, cancellable = false) {
  if (pending || !client) return
  const current = client
  block(true)
  note(initial,'operation')
  transfer = new AbortController()
  show('cancel',cancellable)
  try {
    await task(transfer.signal)
  } catch (error) {
    if (current !== client) return
    note(message(error),'operation',true)
  } finally {
    transfer = undefined
    show('cancel',false)
    show('progress',false)
    block(false)
  }
}
$('cancel').onclick = () => transfer?.abort()
async function publish(value, success) {
  if (!client) return
  sheet.close()
  await refresh()
  if (!client || $('notice').classList.contains('error')) return
  note(success + (value ? ' Index state · ' + stateLabel(value.state) + '.' : ''))
}
$('manage').onsubmit = event => {
  event.preventDefault()
  if (!selected && !file) return
  const editing = Boolean(selected)
  execute(async signal => {
    const policy = chosenPolicy()
    const result = editing ? await client.updatePolicy(selected.id, policy, {signal,expected:selected}) :
      await client.put(file, {name:file.name, policy, requestId, codec:$('codec').value, signal})
    await publish(result, editing ? 'Search permissions saved.' : 'File stored.')
  },editing ? 'Saving permissions…' : 'Uploading and checking bytes…',!editing)
}
$('verify').onclick = () => execute(async signal => {
  const result = await client.verify(selected.id,{signal,expected:selected})
  if (!result.verified || result.sha256 !== selected.sha256 || result.size !== selected.size) throw {code:'whole_checksum'}
  note('The vault verified every byte against the original SHA-256.','operation')
},'Checking the stored original…',true)
$('retry').onclick = () => execute(async signal => {
  await publish(await client.reindex(selected.id,{signal,expected:selected}),'Index retry requested.')
},'Queueing a new attempt…')
$('revoke').onclick = () => execute(async signal => {
  const result = await client.updatePolicy(selected.id,{database:'off',ai_search:'off',model_context:false,external_egress:false},{signal,expected:selected})
  await publish(result,'Search access revoked.')
},'Revoking search…')
$('remove').onclick = () => {
  if (!confirm('Delete this file from the vault? This removes your access to this copy.')) return
  execute(async signal => {
    await client.delete(selected.id,{signal,expected:selected})
    await publish(null,'File deleted.')
  },'Deleting…')
}
$('restore').onclick = () => execute(async signal => {
  const current = selected
  let viaServer = false
  const onProgress = ({bytes:written,total,decoder}) => {
    if (decoder === 'server') viaServer = true
    $('progress').max = total || 1
    $('progress').value = written
    show('progress')
    note((viaServer ? 'Server decode · Checking ' : 'Checking ') + bytes(written) + ' of ' + bytes(total) + '…','operation')
  }
  if (typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({suggestedName: current.name})
    signal.throwIfAborted()
    const stream = await handle.createWritable()
    await client.restore(current.id, stream, {expected:current,signal,onProgress})
    note('Verified and saved ' + bytes(current.size) + (viaServer ? ' with server decoding.' : '.'),'operation')
    return
  }
  if (current.size > 12 * 1024 * 1024) {
    note('This browser cannot stream to disk. Use bv get or a browser with the file save picker for files over 12 MiB.','operation',true)
    return
  }
  const parts = []
  await client.restore(current.id,new WritableStream({write(chunk) {parts.push(new Blob([chunk]))}}),
    {expected:current,signal,onProgress})
  signal.throwIfAborted()
  const link = element('a')
  link.href = URL.createObjectURL(new Blob(parts,{type:'application/octet-stream'}))
  link.download = current.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href),1000)
  note((viaServer ? 'Server decode verified.' : 'Verified.') + ' Your browser will handle the download.','operation')
},'Preparing a verified restore…',true)

async function start() {
  const token = new URLSearchParams(location.hash.slice(1)).get('token')
  if (location.hash) history.replaceState(null,'',location.pathname)
  if (token) return connect(token)
  try {
    const result = await fetch('/demo-session',{headers:{'X-BV-Demo':'1'},cache:'no-store',credentials:'omit',redirect:'error'})
    if (result.ok) return connect((await result.json()).token)
  } catch { /* The token form remains available when the demo is disabled. */ }
  signOut()
}
start()
