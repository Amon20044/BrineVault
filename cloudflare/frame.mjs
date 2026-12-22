export const maximum = 1 << 20
export const maxStored = maximum + 65536
export const security = {
  'cache-control':'private, no-store',
  'content-security-policy':"default-src 'none'; sandbox",
  'cross-origin-resource-policy':'same-origin',
  'x-content-type-options':'nosniff',
  'referrer-policy':'no-referrer'
}
export const fail = (status, error) => Response.json({error},{status,headers:security})
const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
export function validFrame(f) {
  return f && ['gzip','identity'].includes(f.codec) && digest(f.sha256) && digest(f.checksum) &&
    Number.isSafeInteger(f.length) && f.length > 0 && f.length <= maximum
}
export function frameHeaders(f) {
  return {
    'content-type':'application/octet-stream','x-bv-codec':f.codec,
    'x-bv-length':String(f.length),'x-bv-sha256':f.sha256,'x-bv-checksum':f.checksum
  }
}
export async function checkedBytes(body, limit, checksum, exact = true) {
  if (!body) throw Error('missing_body')
  const target = new Uint8Array(limit)
  const reader = body.getReader()
  let used = 0
  try {
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      if (used + value.byteLength > limit) {
        await reader.cancel()
        throw Error('frame_limit')
      }
      target.set(value,used)
      used += value.byteLength
    }
  } finally { reader.releaseLock() }
  if (!used || (exact && used !== limit)) throw Error('wrong_length')
  const data = target.subarray(0,used)
  const sha = new Uint8Array(await crypto.subtle.digest('SHA-256',data))
  if (Array.from(sha,x=>x.toString(16).padStart(2,'0')).join('') !== checksum) throw Error('integrity')
  return data
}
