export class VaultError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status }
}
export function check(condition, code = 'invalid_request', status = 400) {
  if (!condition) throw new VaultError(code, status)
}
export const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s)
export const record = x => !!x && typeof x === 'object' && !Array.isArray(x)
export const defaults = Object.freeze({
  destination:'local', database:'off', ai_search:'off', processing:'local',
  external_egress:false, model_context:false, extract:['text'], retention_days:null
})
export function policy(input = {}, prior = defaults) {
  check(record(input) && Object.keys(input).every(k => Object.hasOwn(defaults,k)), 'invalid_policy')
  const p = {...prior,...input}
  check(p.destination === 'local' && ['off','metadata','fulltext'].includes(p.database)
    && ['off','semantic','hybrid'].includes(p.ai_search)
    && ['local','self_hosted','approved_provider'].includes(p.processing)
    && (p.retention_days === null || (Number.isSafeInteger(p.retention_days) && p.retention_days>0 && p.retention_days<=36500))
    && Array.isArray(p.extract) && p.extract.length <= 1 && p.extract.every(x=>x==='text')
    && typeof p.model_context==='boolean' && typeof p.external_egress==='boolean', 'invalid_policy')
  check(p.ai_search !== 'hybrid' || p.database === 'fulltext','hybrid_requires_fulltext')
  check(!p.model_context || p.ai_search !== 'off','context_requires_ai')
  check(!needsText(p) || p.extract.includes('text'),'text_consent_required')
  check(!p.external_egress && p.processing !== 'approved_provider','provider_disabled')
  return p
}
export const needsText = p => p.database === 'fulltext' || p.ai_search !== 'off'
export function displayName(name) {
  check(typeof name==='string' && name.trim().length && Buffer.byteLength(name)<=255 &&
    !/[\x00-\x1f\x7f/\\]/.test(name) && !['.','..'].includes(name),'invalid_name')
  return name
}
export function byteRange(header,size) {
  if (header === undefined) return undefined
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(header)
  check(match && (match[1] || match[2]) && size>0,'invalid_range',416)
  const [,left,right] = match
  check([+left,+right].every(Number.isSafeInteger),'invalid_range',416)
  const start = left ? +left : Math.max(0,size-Number(right))
  const end = left && right ? Math.min(+right,size-1) : size-1
  check(start<=end,'invalid_range',416)
  return {start,end}
}
