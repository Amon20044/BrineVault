export type Codec = 'identity' | 'gzip' | 'auto'
export type Kind = 'lexical' | 'metadata' | 'semantic' | 'hybrid'
export interface Policy {
  destination: 'local'
  extract: 'text'[]
  retention_days: number | null
  database: 'off' | 'metadata' | 'fulltext'
  ai_search: 'off' | 'semantic' | 'hybrid'
  processing: 'local' | 'self_hosted'
  external_egress: false
  model_context: boolean
}
export interface Pin { version: number; revision: number; sha256: string }
export interface Asset extends Pin {
  id: string; name: string; workspace: string; size: number; stored: number
  reused: boolean; derivativeBytes: number; mediaType: string; state: string; policy: Policy
}
export interface SearchHit { id: string; name: string; snippet: string; citation: string; score: number }
export interface Call { signal?: AbortSignal }
export interface PinnedCall extends Call { expected?: Pin }
export interface NewAsset extends Call { name: string; policy?: Partial<Policy>; requestId?: string }
export interface ReadOptions extends Call {
  expected?: Pin
  onProgress?: (progress: { decoder: 'identity' | 'wasm' | 'native' | 'server'; bytes: number; total: number; nextPart: number; pin: Pin }) => void
}
export interface Verified { verified: true; sha256: string; size: number }
export type Upload = Blob | Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>
export class VaultError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status?: number)
}
export class BrineVault {
  /** Connect with one scoped bearer token. Use HTTPS outside loopback. */
  constructor(options: { baseUrl: string | URL; token: string })
  list(options?: Call & { after?: string; limit?: number }): Promise<{
    items: Asset[]; next: string | null; deployment: 'device' | 'server'; workspace: string; destination: string
  }>
  put(body: Upload, options: NewAsset & {codec?: Codec}): Promise<Asset>
  replace(id:string, body:Upload, options:NewAsset & {expected:Pin; codec?:Codec}):Promise<Asset>
  versions(id:string, options?:Call):Promise<{items:Array<{version:number;created:number;sha256:string;size:number}>}>
  reference(id: string, options: NewAsset & PinnedCall): Promise<Asset>
  search(query: string, options?: Call & {kind?: Kind}): Promise<{items: SearchHit[]}>
  status(id: string, options?: Call): Promise<Asset>
  updatePolicy(id: string, policy: Partial<Policy>, options?: PinnedCall): Promise<Asset>
  verify(id: string, options?: PinnedCall): Promise<Verified>
  delete(id: string, options?: PinnedCall): Promise<{deleted: true}>
  reindex(id: string, options?: PinnedCall): Promise<Asset>
  /** A nonzero startPart requires expected. Resumed streams prove only the suffix. */
  stream(id: string, options?: ReadOptions & {startPart?: number}): ReadableStream<Uint8Array>
  /** Inclusive byte interval. Only intersecting frames are requested. */
  range(id: string, start: number, endInclusive: number, options?: ReadOptions): ReadableStream<Uint8Array>
  /** Closes the destination on verified success and aborts it on failure. */
  restore(id: string, sink: WritableStream<Uint8Array>, options?: ReadOptions): Promise<void>
  /** Random reads for a Parquet or media reader. Each read is limited to 16 MiB. */
  openFile(id: string, options?: Call): Promise<{
    size: number; readAt(offset: number, length: number, options?: Call): Promise<Uint8Array>
  }>
  /** Permanently cancels this instance and forgets credentials. */
  logout(): void
}
export interface RandomAccessFile {
  size: number
  readAt(offset: number, length: number, options?: Call): Promise<Uint8Array>
}
export function parquetFooter(file: RandomAccessFile, options?: Call & {maxMetadataBytes?: number}): Promise<{
  offset: number; length: number; metadata: Uint8Array
}>
