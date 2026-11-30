// scripts/build-vgadget.ts — build vcarve/multi_layer_dxf.vgadget.
//
// Replaces make_vgadget.py (the last Python in the gadget build): a
// .vgadget is just a ZIP with the extension changed — VCarve's
// Gadgets > Install New Gadget extracts it into Public
// Documents/Vectric/VCarve Pro/Gadgets/. The .lua goes in the zip at
// the root, on its own.
//
// The ZIP writer here is minimal and dependency-free: one deflated
// entry, CRC32 + raw deflate via node:zlib, DOS timestamps from the
// source file's mtime (as Python's zipfile does for z.write).
// Byte-identical output across runs is not a goal — the entry
// timestamp follows the .lua's mtime, so it moves when the .lua
// does — but the zip is a valid, installable gadget either way.
//
// Usage: bun scripts/build-vgadget.ts [--out PATH]
//   Default out: vcarve/multi_layer_dxf.vgadget (relative to repo root).

import { deflateRawSync } from "node:zlib";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const REPO = join(import.meta.dir, "..");
export const VGADGET_SRC = join(REPO, "vcarve", "multi_layer_dxf.lua");
export const VGADGET_OUT = join(REPO, "vcarve", "multi_layer_dxf.vgadget");

// Standard CRC-32 (ISO 3309), table-driven.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(mtime: Date): { date: number; time: number } {
  const y = Math.max(0, mtime.getFullYear() - 1980);
  const date = (y << 9) | ((mtime.getMonth() + 1) << 5) | mtime.getDate();
  const time = (mtime.getHours() << 11) | (mtime.getMinutes() << 5) | Math.floor(mtime.getSeconds() / 2);
  return { date, time };
}

function u16(v: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v & 0xffff, 0);
  return b;
}

function u32(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

/** Build a one-entry deflated ZIP containing `data` as `name`. */
export function buildZip(name: string, data: Buffer, mtime: Date, mode: number): Buffer {
  const crc = crc32(data);
  const deflated = deflateRawSync(data, { level: 6 });
  const { date, time } = dosDateTime(mtime);
  const nameBuf = Buffer.from(name, "utf-8");
  const versionNeeded = 20;
  // UTF-8 flag only for non-ASCII names (as Python's zipfile does);
  // multi_layer_dxf.lua is ASCII, so this is 0.
  const flags = /[^\x00-\x7f]/.test(name) ? 0x0800 : 0;
  const method = 8; // deflate

  const local = Buffer.concat([
    u32(0x04034b50),
    u16(versionNeeded),
    u16(flags),
    u16(method),
    u16(time),
    u16(date),
    u32(crc),
    u32(deflated.length),
    u32(data.length),
    u16(nameBuf.length),
    u16(0),
    nameBuf,
  ]);
  const centralOffset = local.length + deflated.length;
  const central = Buffer.concat([
    u32(0x02014b50),
    u16((3 << 8) | 20), // version made by: Unix, 2.0
    u16(versionNeeded),
    u16(flags),
    u16(method),
    u16(time),
    u16(date),
    u32(crc),
    u32(deflated.length),
    u32(data.length),
    u16(nameBuf.length),
    u16(0), // extra length
    u16(0), // comment length
    u16(0), // disk number
    u16(0), // internal attrs
    u32((mode & 0xffff) << 16), // external attrs (unix mode)
    u32(0), // local header offset
    nameBuf,
  ]);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(1),
    u16(1),
    u32(central.length),
    u32(centralOffset),
    u16(0),
  ]);
  return Buffer.concat([local, deflated, central, end]);
}

export function buildVgadget(outPath: string): { out: string; bytes: number } {
  const src = readFileSync(VGADGET_SRC);
  const st = statSync(VGADGET_SRC);
  const zip = buildZip(basename(VGADGET_SRC), src, st.mtime, st.mode);
  writeFileSync(outPath, zip);
  return { out: outPath, bytes: zip.length };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let out = VGADGET_OUT;
  const outIdx = args.indexOf("--out");
  if (outIdx >= 0 && args[outIdx + 1]) out = args[outIdx + 1]!;
  const { bytes } = buildVgadget(out);
  console.log(`wrote ${out} (${bytes} bytes)`);
}
