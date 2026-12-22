// The complete, pinned client binary is served alongside this module.
// See browser-codec/README.md for the reproducible build and verification commands.
const SHA256 = 'b727e0b7b547b6bb9897344c3fac47ae400a54fa87970ac084db471587455e77'
const SIZE = 73922
let loading

function failure(code) {
  throw Object.assign(new Error(code), {code})
}

async function binary() {
  const url = new URL('./gzip.wasm', import.meta.url)
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.release?.name === 'node') {
    return (await import('node:fs/promises')).readFile(url)
  }
  const response = await fetch(url, {
    credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer'
  })
  if (!response.ok || !response.body) return null
  // Never buffer arbitrarily large responses, even if a proxy replaces the asset.
  const bytes = new Uint8Array(SIZE)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      if (offset + value.length > SIZE) {
        await reader.cancel()
        failure('codec_integrity')
      }
      bytes.set(value, offset)
      offset += value.length
    }
  } finally { reader.releaseLock() }
  if (offset !== SIZE) failure('codec_integrity')
  return bytes
}

async function instantiate() {
  const bytes = await binary()
  if (!bytes) return null
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (bytes.length !== SIZE || Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('') !== SHA256) {
    failure('codec_integrity')
  }
  const {instance} = await WebAssembly.instantiate(bytes, {})
  const {memory, bv_input, bv_output, bv_gzip} = instance.exports
  const input = bv_input()
  const output = bv_output()
  return (encoded, expected) => {
    if (!(encoded instanceof Uint8Array) || encoded.length > 1114112 || !Number.isSafeInteger(expected) ||
        expected < 0 || expected > 1048576) failure('output_limit')
    new Uint8Array(memory.buffer, input, encoded.length).set(encoded)
    const status = bv_gzip(encoded.length, expected)
    if (status === -2 || status === -3) failure('output_limit')
    if (status !== expected) failure('decode_failed')
    // Copy out before the next call. The WebAssembly memory must never be transferred.
    return new Uint8Array(memory.buffer, output, expected).slice()
  }
}

/** Return a per-worker decoder or null if this runtime cannot load WebAssembly. */
export async function bundledGzip() {
  if (typeof globalThis.WebAssembly?.instantiate !== 'function') return null
  loading ??= instantiate().catch(error => {
    if (error.code === 'codec_integrity') throw error
    // The module may be unavailable under a restricted worker or CSP.
    return null
  })
  return loading
}
