/** Identity from CORAL's current session and membership database. */
export interface Scope { workspace: string; principal: string }
export interface Target {
  method: string
  path: string
  kind?: 'lexical' | 'metadata' | 'semantic' | 'hybrid'
  assetId?: string
  index?: number
  version?: number
  revision?: number
}
/** A single trusted v1 frame mapping, read from the current authorized catalog. */
export interface Frame extends Scope {
  assetId: string; version: number; revision: number; index: number
  scope: string; snapshot: string; key: string
  codec: 'identity' | 'gzip'; length: number; stored: number
  sha256: string; checksum: string
}
type MaybePromise<T> = T | Promise<T>
export interface WorkerConfig<Env> {
  origin: string
  upstream: string
  allowedHosts: readonly string[]
  authorize(request: Request, env: Env, target: Readonly<Target>): MaybePromise<Scope | null>
  credentialFor(scope: Readonly<Scope>, env: Env): MaybePromise<(Scope & {token:string}) | null>
  resolveFrame?(scope: Readonly<Scope>, target: Readonly<Target>, env: Env): MaybePromise<Frame | null>
  fetchUpstream?(request: Request): Promise<Response>
}
/** Returns a Workers-compatible module handler. No Node imports or default credentials. */
export function createBrineVaultWorker<Env>(config: WorkerConfig<Env>): {
  fetch(request: Request, env: Env): Promise<Response>
}
