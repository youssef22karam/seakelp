// Reassembles the packaged whole files from their parts.
// The wholes are gitignored; the committed sources are the parts (each under 30 KB).
// Run automatically via the predev/prebuild/prepreview npm hooks, or manually: node tools/reassemble.mjs
//
// Every directory named <file>.parts is a target. A text target holds <file>.partNN.<ext> chunks
// that are joined byte for byte. A binary target holds a manifest.json plus <file>.partNN.b64
// chunks of base64 (21,000 raw bytes each) that are decoded and concatenated back into the whole.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
export const MAX_PART_BYTES = 30000;
export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', 'node_modules']);
// Every <name>.parts directory in the tree, with the whole it makes and its parts in order.
export function findTargets(dir = root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (!entry.name.endsWith('.parts')) {
      findTargets(path, out);
      continue;
    }
    const manifestPath = join(path, 'manifest.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      out.push({ whole: join(dir, manifest.file), parts: manifest.parts.map((name) => join(path, name)), binary: true, manifest });
      continue;
    }
    const parts = readdirSync(path)
      .filter((name) => /\.part\d+\./.test(name))
      .sort();
    if (!parts.length) continue;
    const base = entry.name.slice(0, -'.parts'.length);
    out.push({ whole: join(dir, base + extname(parts[0])), parts: parts.map((name) => join(path, name)), binary: false });
  }
  return out;
}
export function joinParts(target) {
  if (target.binary) {
    return Buffer.concat(target.parts.map((p) => Buffer.from(readFileSync(p, 'utf8').trim(), 'base64')));
  }
  return Buffer.concat(target.parts.map((p) => readFileSync(p)));
}
export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}
function reassemble() {
  let failed = false;
  for (const target of findTargets()) {
    let ok = true;
    for (const part of target.parts) {
      const size = statSync(part).size;
      if (size > MAX_PART_BYTES) {
        console.error(`reassemble: part exceeds ${MAX_PART_BYTES} bytes (${size}): ${relative(root, part)}`);
        ok = false;
        failed = true;
      }
    }
    if (!ok) continue;
    const whole = joinParts(target);
    if (target.binary && (whole.length !== target.manifest.size || sha256(whole) !== target.manifest.sha256)) {
      console.error(`reassemble: checksum mismatch rebuilding ${relative(root, target.whole)}`);
      failed = true;
      continue;
    }
    // Left alone when it already matches, so a watcher is not woken for nothing.
    if (existsSync(target.whole) && readFileSync(target.whole).equals(whole)) continue;
    writeFileSync(target.whole, whole);
    console.log(`reassemble: wrote ${relative(root, target.whole)} (${whole.length} bytes from ${target.parts.length} parts)`);
  }
  if (failed) {
    console.error('reassemble: failed — fix the problem(s) above.');
    process.exit(1);
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) reassemble();
