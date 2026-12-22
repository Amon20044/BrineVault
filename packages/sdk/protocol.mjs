import { bundledGzip } from './gzip.mjs'

/** The v1 wire protocol. This module runs in Node or a dedicated browser worker. */
export class VaultError extends Error {
  constructor(code, status = 0) {
    super(code)
    this.name = 'VaultError'
    this.code = code
    this.status = status
  }
}
function requireValue(ok, code = 'invalid_manifest') {
  if (!ok) throw new VaultError(code)
}
export function assetPath(id) {
  requireValue(typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id), 'invalid_id')
  return '/assets/' + id
}

/** Read a bounded stream without trusting Content-Length or compressed input. */
async function readBounded(stream, limit, exact = false) {
  requireValue(stream, 'missing_body')
  const reader = stream.getReader()
  const chunks = []
  let used = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      used += value.byteLength
      requireValue(used <= limit, 'output_limit')
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  requireValue(!exact || used === limit, 'wrong_length')
  const data = new Uint8Array(used)
  let index = 0
  for (const chunk of chunks) {
    data.set(chunk, index)
    index += chunk.length
  }
  return data
}

async function json(response, limit) {
  const body = await readBounded(response.body, limit)
  try {
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body))
  } catch {
    throw new VaultError('invalid_response', response.status)
  }
}

export async function request(session, path, options = {}) {
  const { baseUrl, token, signal } = session
  signal?.throwIfAborted()
  const headers = new Headers(options.headers)
  headers.set('Authorization', 'Bearer ' + token)
  const response = await fetch(baseUrl + '/v1' + path, {
    ...options, headers, signal, credentials: 'omit', redirect: 'error',
    cache: 'no-store', referrerPolicy: 'no-referrer'
  })
  if (!response.ok) {
    const problem = await json(response, 8192).catch(() => ({}))
    const code = typeof problem?.error === 'string' && /^[a-z0-9_]{1,64}$/.test(problem.error)
      ? problem.error : 'request_failed'
    throw new VaultError(code, response.status)
  }
  signal?.throwIfAborted()
  return response
}

export async function api(session, path, options = {}, limit = 4 * 1024 * 1024) {
  const result = await json(await request(session, path, options), limit)
  session.signal?.throwIfAborted()
  return result
}

const MAX_FRAME = 1 << 20
const MAX_PARTS = 65536
const integer = n => Number.isSafeInteger(n) && n >= 0
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const same = (a, b) => a.version === b.version && a.revision === b.revision && a.sha256 === b.sha256

const independent = part => part && typeof part === 'object' &&
  !('base' in part) && !('dictionary' in part) && !('encryption' in part)

export function validateManifest(m, status) {
  requireValue(independent(m) && m.format === 1 && Array.isArray(m.parts) && m.parts.length <= MAX_PARTS)
  requireValue(integer(m.size) && m.size === status.size && digest(m.sha256) && m.sha256 === status.sha256)
  let offset = 0
  for (const [index, p] of m.parts.entries()) {
    requireValue(independent(p) && p.index === index && p.offset === offset)
    requireValue(integer(p.length) && p.length > 0 && p.length <= MAX_FRAME)
    requireValue(integer(p.stored) && p.stored > 0 && p.stored <= MAX_FRAME + 65536)
    requireValue(p.codec === 'gzip' || (p.codec === 'identity' && p.stored === p.length))
    requireValue(digest(p.sha256) && digest(p.checksum))
    offset += p.length
  }
  requireValue(offset === m.size)
}

async function sha256(bytes) {
  requireValue(globalThis.crypto?.subtle, 'secure_context_required')
  const result = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(result, b => b.toString(16).padStart(2, '0')).join('')
}

async function readFrame(session, path, query, part, total) {
  let mode = 'identity'
  let wasm, native, bytes
  if (part.codec === 'gzip') {
    try { wasm = await bundledGzip() }
    catch { throw new VaultError('codec_integrity') }
    mode = wasm ? 'wasm' : 'native'
    if (!wasm) {
      try { native = new DecompressionStream('gzip') }
      catch { mode = 'server' }
    }
  }
  if (mode === 'server') {
    const end = part.offset + part.length - 1
    const interval = part.offset + '-' + end
    const response = await request(session, path + '/bytes' + query, {headers:{Range:'bytes=' + interval}})
    if (response.status !== 206 || response.headers.get('Content-Range') !== 'bytes ' + interval + '/' + total ||
        response.headers.get('Content-Encoding')) {
      await response.body?.cancel()
      throw new VaultError('invalid_range_response')
    }
    bytes = await readBounded(response.body, part.length, true)
  } else {
    const response = await request(session, path + '/parts/' + part.index + query)
    requireValue(!response.headers.get('Content-Encoding'), 'unexpected_encoding')
    const encoded = await readBounded(response.body, part.stored, true)
    requireValue(await sha256(encoded) === part.checksum, 'stored_checksum')
    try {
      if (wasm) bytes = wasm(encoded, part.length)
      else if (native) bytes = await readBounded(new Blob([encoded]).stream().pipeThrough(native), part.length, true)
      else bytes = encoded
    } catch (error) {
      if (error instanceof VaultError) throw error
      throw new VaultError(error.code === 'output_limit' ? 'output_limit' : 'decode_failed')
    }
  }
  requireValue(await sha256(bytes) === part.sha256, 'original_checksum')
  return {bytes,mode}
}

export const isNode = typeof process !== 'undefined' && process.release?.name === 'node'

/** Yield one verified part per pull. A full stream completes only after the final hash check. */
export async function* frames(session, options) {
  const {id, expected, startPart = 0, range} = options
  const path = assetPath(id)
  const status = await api(session, path)
  requireValue(status?.id === id && integer(status.version) && integer(status.revision), 'invalid_response')
  requireValue(!expected || same(status, expected), 'stale_version')
  const pin = {version: status.version, revision: status.revision, sha256: status.sha256}
  const query = '?' + new URLSearchParams({version: pin.version, revision: pin.revision})
  const manifest = await api(session, path + '/manifest' + query, {}, 32 << 20)
  validateManifest(manifest, status)
  const {parts, size} = manifest
  requireValue(integer(startPart) && startPart <= parts.length && (!startPart || expected), 'invalid_resume')
  if (range) {
    requireValue(integer(range[0]) && integer(range[1]) && range[0] <= range[1] && range[1] < size, 'invalid_range')
  }
  const full = !range && startPart === 0
  const hash = full && isNode ? (await import('node:crypto')).createHash('sha256') : undefined
  let delivered = 0
  for (let i = startPart; i < parts.length; i++) {
    const part = parts[i]
    if (range && part.offset + part.length <= range[0]) continue
    if (range && part.offset > range[1]) break
    const {bytes: decoded, mode} = await readFrame(session, path, query, part, size)
    session.signal?.throwIfAborted()
    hash?.update(decoded)
    const bytes = range ? decoded.slice(Math.max(0, range[0] - part.offset), range[1] + 1 - part.offset) : decoded
    delivered += bytes.length
    yield {bytes, progress: {decoder: mode, bytes: delivered, total: range ? range[1] - range[0] + 1 : size - (parts[startPart]?.offset ?? size), nextPart: i + 1, pin: {...pin}}}
  }
  if (full) {
    requireValue(delivered === size, 'wrong_length')
    if (hash) {
      requireValue(hash.digest('hex') === pin.sha256, 'whole_checksum')
    } else {
      // Web Crypto accepts complete buffers only. Bind the separately verified frames
      // to a current, server-verified original without buffering an entire file.
      const check = await api(session, path + '/verify' + query, {method: 'POST'})
      requireValue(check.verified === true && check.sha256 === pin.sha256 && check.size === size, 'whole_checksum')
    }
    requireValue(same(await api(session, path), pin), 'stale_version')
  }
}
