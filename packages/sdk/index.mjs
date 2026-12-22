import { VaultError, assetPath, api, frames, isNode } from './protocol.mjs'
export { VaultError }

function post(body, method = 'POST', headers = {}) {
  return {method, body: JSON.stringify(body), headers: {'Content-Type': 'application/json', ...headers}}
}
function pin(expected) {
  if (!expected) return ''
  const {version, revision} = expected
  if (![version,revision].every(n => Number.isSafeInteger(n) && n > 0)) throw new VaultError('invalid_pin')
  return '?' + new URLSearchParams({version,revision})
}
function keys(requestId) {
  return {'Idempotency-Key': requestId ?? crypto.randomUUID()}
}
function readStream(session, options, onProgress) {
  const cancel = new AbortController()
  const signal = AbortSignal.any([session.signal, cancel.signal])
  let iterator, worker, pending, closed = false
  function close() {
    closed = true
    signal.removeEventListener('abort', abort)
    worker?.terminate()
  }
  function abort() {
    close()
    pending?.reject(signal.reason)
    iterator?.return().catch(() => {})
  }
  function next() {
    if (isNode || typeof document === 'undefined') {
      iterator ??= frames({...session, signal}, options)
      return iterator.next()
    }
    if (typeof Worker !== 'function') throw new VaultError('worker_unavailable')
    const init = !worker
    if (init) {
      worker = new Worker(new URL('./worker.mjs', import.meta.url), {type:'module'})
      worker.onerror = () => pending?.reject(new VaultError('worker_failed'))
      worker.onmessageerror = worker.onerror
      worker.onmessage = ({data}) => data.error
        ? pending.reject(new VaultError(data.error, data.status))
        : pending.resolve(data)
    }
    return new Promise((resolve, reject) => {
      pending = {resolve, reject}
      worker.postMessage(init ? {session: {baseUrl: session.baseUrl, token: session.token}, options} : {})
    })
  }
  return new ReadableStream({
    start(controller) {
      if (signal.aborted) return controller.error(signal.reason)
      signal.addEventListener('abort', abort, {once:true})
    },
    async pull(controller) {
      try {
        signal.throwIfAborted()
        const item = await next()
        signal.throwIfAborted()
        if (item.done) {
          close()
          controller.close()
          return
        }
        onProgress?.(item.value.progress)
        signal.throwIfAborted()
        controller.enqueue(item.value.bytes)
      } catch (error) {
        close()
        controller.error(error)
      }
    },
    cancel(reason) { if (!closed) cancel.abort(reason) }
  }, {highWaterMark: 0})
}

/** Scoped storage client. Use a separate instance for every signed-in workspace. */
export class BrineVault {
  #baseUrl
  #token
  #controller = new AbortController()
  constructor({baseUrl, token}) {
    const url = new URL(baseUrl)
    const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || url.search || url.hash) throw new VaultError('invalid_origin')
    if (typeof token !== 'string' || !token || /\s/.test(token)) throw new VaultError('invalid_token')
    this.#baseUrl = url.href.replace(/\/+$/, '')
    this.#token = token
  }
  #session(signal) {
    const auth = this.#controller.signal
    return {baseUrl: this.#baseUrl, token: this.#token, signal: signal ? AbortSignal.any([auth, signal]) : auth}
  }
  async list({after, limit = 50, signal} = {}) {
    const params = new URLSearchParams({limit})
    if (after) params.set('after', after)
    return api(this.#session(signal), '/assets?' + params)
  }
  put(body, options) { return this.#upload('/assets', body, options) }
  async replace(id, body, options) {
    if (!options?.expected) throw new VaultError('pin_required')
    return this.#upload(assetPath(id) + '/versions' + pin(options.expected), body, options)
  }
  async versions(id, {signal} = {}) {
    return api(this.#session(signal), assetPath(id) + '/versions')
  }
  async #upload(path, body, {name, policy = {}, requestId, codec = 'auto', signal}) {
    if (!name || body == null) throw new VaultError('invalid_upload')
    const headers = {
      'Content-Type':'application/octet-stream', ...keys(requestId),
      'X-BV-Name':encodeURIComponent(name), 'X-BV-Policy':JSON.stringify(policy), 'X-BV-Codec':codec
    }
    return api(this.#session(signal), path, {method:'POST', headers, body, duplex:'half'})
  }
  async reference(id, {name, policy = {}, requestId, signal, expected}) {
    return api(this.#session(signal), assetPath(id) + '/reference' + pin(expected), post({name, policy}, 'POST', keys(requestId)))
  }
  async status(id, {signal} = {}) {
    return api(this.#session(signal), assetPath(id))
  }
  async search(query, {kind = 'lexical', signal} = {}) {
    return api(this.#session(signal), '/search?' + new URLSearchParams({q: query, kind}))
  }
  async updatePolicy(id, policy, {signal, expected} = {}) {
    return api(this.#session(signal), assetPath(id) + '/policy' + pin(expected), post(policy, 'PATCH'))
  }
  async reindex(id, {signal, expected} = {}) {
    return api(this.#session(signal), assetPath(id) + '/reindex' + pin(expected), {method: 'POST'})
  }
  async verify(id, {signal, expected} = {}) {
    return api(this.#session(signal), assetPath(id) + '/verify' + pin(expected), {method: 'POST'})
  }
  async delete(id, {signal, expected} = {}) {
    return api(this.#session(signal), assetPath(id) + pin(expected), {method: 'DELETE'})
  }
  stream(id, {signal, expected, startPart, onProgress} = {}) {
    return readStream(this.#session(signal), {id, expected, startPart}, onProgress)
  }
  range(id, start, endInclusive, {signal, expected, onProgress} = {}) {
    return readStream(this.#session(signal), {id, expected, range:[start, endInclusive]}, onProgress)
  }
  async restore(id, sink, {signal, expected, onProgress} = {}) {
    const session = this.#session(signal)
    await readStream(session, {id, expected}, onProgress).pipeTo(sink, {signal: session.signal})
  }
  async openFile(id, {signal} = {}) {
    const {size, version, revision, sha256} = await this.status(id, {signal})
    const expected = {version, revision, sha256}
    const readAt = async (offset, length, {signal: sub} = {}) => {
      if (![offset,length,size].every(Number.isSafeInteger) || offset < 0 || length < 1 ||
          length > 16 << 20 || offset + length > size) throw new VaultError('invalid_range')
      const result = new Uint8Array(length)
      const combined = signal && sub ? AbortSignal.any([signal, sub]) : signal || sub
      let cursor = 0
      const reader = this.range(id, offset, offset + length - 1, {expected, signal:combined}).getReader()
      for (;;) {
        const {done, value} = await reader.read()
        if (done) break
        result.set(value, cursor)
        cursor += value.length
      }
      if (cursor !== length) throw new VaultError('wrong_length')
      return result
    }
    return {size, readAt}
  }
  logout() {
    this.#token = ''
    this.#controller.abort()
  }
}
export { parquetFooter } from './parquet.mjs'
