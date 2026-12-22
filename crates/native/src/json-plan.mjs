// Embedded in the Rust reader. No network, no filenames and no external modules.
// Convert a bounded, authenticated export to fixed-width, little-endian records.
import { readFileSync } from 'node:fs';

function check(valid) {
  if (!valid) throw new Error('invalid_manifest');
}
function independent(obj) {
  check(!("base" in obj || "dictionary" in obj || "encryption" in obj));
}
function number(n) {
  check(Number.isSafeInteger(n) && n >= 0);
  return n;
}
try {
  const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(0)));
  check(plan.format === 1 && Array.isArray(plan.parts) && plan.parts.length <= 65536);
  independent(plan);
  const out = Buffer.alloc(48 + 101 * plan.parts.length);
  let cursor = 0;
  function u32(n) { cursor = out.writeUInt32LE(number(n), cursor); }
  function u64(n) { cursor = out.writeBigUInt64LE(BigInt(number(n)), cursor); }
  function hex(value, bytes) {
    check(typeof value === 'string' && value.length === bytes * 2 && /^[a-f0-9]+$/.test(value));
    cursor += out.write(value, cursor, bytes, 'hex');
  }
  u32(plan.format);
  u64(plan.size);
  hex(plan.sha256, 32);
  u32(plan.parts.length);
  for (const part of plan.parts) {
    independent(part);
    u32(part.index);
    u64(part.offset);
    u32(part.length);
    u32(part.stored);
    check(part.codec === 'identity' || part.codec === 'gzip');
    cursor = out.writeUInt8(Number(part.codec === 'gzip'), cursor);
    hex(part.checksum, 32);
    hex(part.sha256, 32);
    hex(part.key, 16);
  }
  check(cursor === out.length);
  process.stdout.write(out);
} catch {
  process.exitCode = 2;
}
