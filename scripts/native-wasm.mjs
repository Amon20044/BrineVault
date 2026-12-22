// Run after cargo build --offline --locked --target wasm32-unknown-unknown --lib --release
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const bytes = await readFile(new URL('../target/wasm32-unknown-unknown/release/brinevault.wasm', import.meta.url))
const { instance } = await WebAssembly.instantiate(bytes, {})
const { bv_frame_end: end } = instance.exports
assert.equal(end(0n, 0n, 5, 25, 1), 5n)
assert.equal(end(5n, 5n, 5, 5, 0), 10n)
for (const args of [
  [0n, 1n, 1, 1, 0], [0n, 0n, 0, 1, 1], [0n, 0n, 1, 1, 99],
  [5n, 5n, 1, 10, 0], [0n, 0n, (1 << 20) + 1, 1, 1],
  [-1n, -1n, 1, 1, 0], [1n << 36n, 1n << 36n, 1, 1, 0],
]) assert.equal(end(...args), -1n)
console.log('WASM frame validation passed 9 cases in Node WebAssembly')
