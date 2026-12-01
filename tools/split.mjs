// The other half of reassemble.mjs: writes every packaged source file back out as parts.
// Text files over 30 KB are cut at line ends into <file>.parts/<file>.partNN.<ext>; a single line
// longer than a part is cut at character boundaries so every part stays valid UTF-8. Binary files
// of any size become base64 parts (21,000 raw bytes each) plus a manifest.json in <file>.parts/.
// Whole files remain in the working tree for standard builds; they are gitignored, not committed.
// Run after editing a whole file: node tools/split.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { MAX_PART_BYTES, findTargets, joinParts, root, sha256 } from './reassemble.mjs';
// A little under the limit, so a part stays legal after a small hand edit.
const AIM = MAX_PART_BYTES - 1500;
const RAW_CHUNK = 21000; // base64 of 21,000 raw bytes is exactly 28,000 chars
const TEXT_EXTS = new Set(['.js', '.mjs', '.ts', '.tsx', '.css', '.html', '.htm', '.md', '.txt', '.json', '.yml', '.yaml', '.svg', '.xml']);
const BIN_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.glb', '.bin', '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.wav', '.ogg', '.mp4', '.ico', '.avif']);
const SKIP = new Set(['.git', 'node_modules']);
function sources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name) && !entry.name.endsWith('.parts')) sources(path, out);
    } else out.push(path);
  }
  return out;
}
function splitText(text) {
  const parts = [];
  let cur = '';
  let curBytes = 0;
  const flush = () => {
    if (cur) {
      parts.push(cur);
      cur = '';
      curBytes = 0;
    }
  };
  for (const line of text.split(/(?<=\n)/)) {
    const lineBytes = Buffer.byteLength(line);
    if (lineBytes > AIM) {
      // One line longer than a whole part: cut it at character boundaries.
      flush();
      let chunk = '';
      let chunkBytes = 0;
      for (const ch of line) {
        const b = Buffer.byteLength(ch);
        if (chunk && chunkBytes + b > AIM) {
          parts.push(chunk);
          chunk = '';
          chunkBytes = 0;
        }
        chunk += ch;
        chunkBytes += b;
      }
      if (chunk) parts.push(chunk);
      continue;
    }
    if (cur && curBytes + lineBytes > AIM) flush();
    cur += line;
    curBytes += lineBytes;
  }
  flush();
  return parts;
}
const wholes = [];
for (const file of sources(root)) {
  const ext = extname(file).toLowerCase();
  const isBin = BIN_EXTS.has(ext);
  if (!isBin && !TEXT_EXTS.has(ext)) continue; // unknown kinds ship whole
  const rel = relative(root, file).split('\\').join('/');
  const dir = join(dirname(file), basename(file, extname(file)) + '.parts');
  if (!isBin && statSync(file).size <= MAX_PART_BYTES) {
    // Small enough to be committed as it is: any parts left from when it was larger are out of date.
    if (existsSync(dir)) rmSync(dir, { recursive: true });
    continue;
  }
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  mkdirSync(dir, { recursive: true });
  if (isBin) {
    const buf = readFileSync(file);
    const names = [];
    for (let i = 0; i * RAW_CHUNK < buf.length; i++) {
      const name = `${basename(file, extname(file))}.part${String(i + 1).padStart(2, '0')}.b64`;
      writeFileSync(join(dir, name), buf.subarray(i * RAW_CHUNK, (i + 1) * RAW_CHUNK).toString('base64'));
      names.push(name);
    }
    const manifest = { file: basename(file), size: buf.length, sha256: sha256(buf), parts: names };
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`split: ${rel} -> ${names.length} base64 parts`);
  } else {
    const parts = splitText(readFileSync(file, 'utf8'));
    const tooLong = parts.find((p) => Buffer.byteLength(p) > MAX_PART_BYTES);
    if (tooLong) {
      console.error(`split: a part of ${rel} still exceeds ${MAX_PART_BYTES} bytes; break it up.`);
      process.exit(1);
    }
    parts.forEach((text, i) => {
      const name = `${basename(file, extname(file))}.part${String(i + 1).padStart(2, '0')}${extname(file)}`;
      writeFileSync(join(dir, name), text);
    });
    console.log(`split: ${rel} -> ${parts.length} parts`);
  }
  wholes.push(rel);
}
// Proof that joining the parts gives back each whole, byte for byte.
for (const target of findTargets()) {
  const joined = joinParts(target);
  if (!joined.equals(readFileSync(target.whole))) {
    console.error(`split: parts do not rebuild ${relative(root, target.whole)}`);
    process.exit(1);
  }
  if (target.binary && sha256(joined) !== target.manifest.sha256) {
    console.error(`split: checksum mismatch for ${relative(root, target.whole)}`);
    process.exit(1);
  }
}
// The wholes are gitignored; the project's own entries are kept, the wholes appended.
const giPath = join(root, '.gitignore');
const lines = existsSync(giPath)
  ? readFileSync(giPath, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)
  : [];
for (const w of wholes) if (!lines.includes(w)) lines.push(w);
writeFileSync(giPath, lines.join('\n') + '\n');
console.log(`split: ${wholes.length} whole files synchronized with their parts`);
