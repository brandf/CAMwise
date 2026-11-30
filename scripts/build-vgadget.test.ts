// scripts/build-vgadget.test.ts — the TS gadget build (V4.13).
//
// Verifies the .vgadget with a minimal ZIP reader written for the
// test (not the writer's own code path): parse the end-of-central
// record, walk the central directory, inflate each entry and compare
// bytes + CRC against the source .lua.

import { describe, expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVgadget, crc32, VGADGET_SRC } from "./build-vgadget.ts";

const REPO = join(import.meta.dir, "..");

type ZipEntry = { name: string; method: number; crc: number; data: Buffer };

function readZip(buf: Buffer): ZipEntry[] {
  // End-of-central-directory record: last 22 bytes (no comment).
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error("no EOCD record");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("bad central header");
    const method = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf-8");
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error("bad local header");
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(comp) : method === 0 ? comp : (() => {
      throw new Error(`unsupported method ${method}`);
    })();
    entries.push({ name, method, crc, data: Buffer.from(data) });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

describe("build-vgadget", () => {
  test("builds a valid .vgadget holding the .lua byte-for-byte", () => {
    const dir = mkdtempSync(join(tmpdir(), "camwise_vgadget_"));
    try {
      const out = join(dir, "multi_layer_dxf.vgadget");
      const { bytes } = buildVgadget(out);
      expect(existsSync(out)).toBe(true);
      expect(bytes).toBeGreaterThan(1000);
      const entries = readZip(readFileSync(out));
      expect(entries.length).toBe(1);
      const [entry] = entries;
      expect(entry!.name).toBe("multi_layer_dxf.lua");
      expect(entry!.method).toBe(8); // deflated
      expect(entry!.data).toEqual(readFileSync(VGADGET_SRC));
      expect(entry!.crc).toBe(crc32(readFileSync(VGADGET_SRC)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the default build writes vcarve/multi_layer_dxf.vgadget", () => {
    // Build to the real path, then remove it — the .vgadget is a
    // build artifact (never committed), so the test leaves no trace.
    const out = join(REPO, "vcarve", "multi_layer_dxf.vgadget");
    const had = existsSync(out);
    const before = had ? readFileSync(out) : null;
    try {
      const { bytes } = buildVgadget(out);
      expect(bytes).toBeGreaterThan(1000);
      expect(readZip(readFileSync(out)).length).toBe(1);
    } finally {
      if (before) writeFileSync(out, before);
      else rmSync(out, { force: true });
    }
  });
});
