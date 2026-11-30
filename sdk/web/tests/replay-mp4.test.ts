// @vitest-environment node
import { describe, expect, it } from "vitest";
import { muxMP4, validateAVC, type ReplayMovie } from "../src/replay-mp4";

function configuration(): Uint8Array {
  const ue = (value: number): string => {
    const binary = (value + 1).toString(2);
    return "0".repeat(binary.length - 1) + binary;
  };
  // Progressive baseline SPS for a 32×32 frame, with no cropping or VUI.
  let bits = [66, 224, 31].map(n => n.toString(2).padStart(8, "0")).join("");
  bits += ue(0) + ue(0) + ue(0) + ue(0) + ue(1) + "0" + ue(1) + ue(1) + "11001";
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  const sps = Uint8Array.of(0x67, ...bits.match(/.{8}/g)!.map(s => parseInt(s, 2)));
  const pps = Uint8Array.of(0x68, 0xce, 0x3c, 0x80);
  return Uint8Array.of(1, 66, 224, 31, 255, 225, 0, sps.length, ...sps, 1, 0, pps.length, ...pps);
}

function movie(): ReplayMovie {
  return {
    width: 32, height: 32, description: configuration(), endTimestamp: 13_000_000,
    samples: [
      { timestamp: 10_000_000, key: true, data: Uint8Array.of(0, 0, 0, 2, 0x65, 0x88) },
      { timestamp: 10_500_000, key: false, data: Uint8Array.of(0, 0, 0, 2, 0x41, 0x88) },
      { timestamp: 12_000_000, key: true, data: Uint8Array.of(0, 0, 0, 2, 0x65, 0x88) },
    ],
  };
}

type Box = { type: string; offset: number; end: number };
function boxes(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), result: Box[] = [];
  for (let offset = start; offset < end;) {
    const size = view.getUint32(offset);
    expect(size).toBeGreaterThanOrEqual(8);
    expect(offset + size).toBeLessThanOrEqual(end);
    result.push({ type: String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), offset, end: offset + size });
    offset += size;
  }
  return result;
}

function child(bytes: Uint8Array, parent: Box, type: string): Box {
  const value = boxes(bytes, parent.offset + 8, parent.end).find(b => b.type === type);
  expect(value).toBeDefined(); return value!;
}

describe("restricted AVC MP4 writer", () => {
  it("writes correctly bounded boxes, chunk offsets, variable timing and sync indexes", async () => {
    const value = movie(), blob = muxMP4(value);
    expect(blob.type).toBe("video/mp4");
    const bytes = new Uint8Array(await blob.arrayBuffer()), roots = boxes(bytes);
    expect(roots.map(b => b.type)).toEqual(["ftyp", "mdat", "moov"]);
    const view = new DataView(bytes.buffer), moov = roots[2]!;
    const mvhd = child(bytes, moov, "mvhd");
    expect(view.getUint32(mvhd.offset + 20)).toBe(1_000_000);
    expect(view.getUint32(mvhd.offset + 24)).toBe(3_000_000);
    const trak = child(bytes, moov, "trak"), mdia = child(bytes, trak, "mdia"), minf = child(bytes, mdia, "minf"), stbl = child(bytes, minf, "stbl");
    const stco = child(bytes, stbl, "stco");
    expect(view.getUint32(stco.offset + 16)).toBe(roots[1]!.offset + 8);
    const stsz = child(bytes, stbl, "stsz");
    expect(view.getUint32(stsz.offset + 16)).toBe(3);
    expect([20, 24, 28].map(n => view.getUint32(stsz.offset + n))).toEqual([6, 6, 6]);
    const stss = child(bytes, stbl, "stss");
    expect(view.getUint32(stss.offset + 12)).toBe(2);
    expect([16, 20].map(n => view.getUint32(stss.offset + n))).toEqual([1, 3]);
    const stts = child(bytes, stbl, "stts");
    expect(view.getUint32(stts.offset + 12)).toBe(3);
    expect([20, 28, 36].map(n => view.getUint32(stts.offset + n))).toEqual([500_000, 1_500_000, 1_000_000]);
    expect(bytes.subarray(roots[1]!.offset + 8, roots[1]!.end)).toEqual(Uint8Array.from(value.samples.flatMap(s => [...s.data])));
  });

  it("does not mutate caller buffers or sample timestamps", async () => {
    const value = movie(), before = value.samples.map(s => ({ ...s, data: [...s.data] }));
    const a = new Uint8Array(await muxMP4(value).arrayBuffer());
    const b = new Uint8Array(await muxMP4(value).arrayBuffer());
    expect(a).toEqual(b);
    expect(value.samples.map(s => ({ ...s, data: [...s.data] }))).toEqual(before);
  });

  it("accepts a single keyframe and a clip of exactly ten seconds", () => {
    const value = movie();
    value.samples = value.samples.slice(0, 1); value.endTimestamp = value.samples[0]!.timestamp + 10_000_000;
    expect(muxMP4(value).size).toBeGreaterThan(0);
  });

  it.each([0, 3, 722, NaN])("rejects invalid dimensions %s", width => {
    expect(() => muxMP4({ ...movie(), width })).toThrow();
  });

  it("rejects missing keyframes, unordered timestamps and out-of-window durations", () => {
    const value = movie();
    expect(() => muxMP4({ ...value, samples: [] })).toThrow();
    expect(() => muxMP4({ ...value, samples: value.samples.map(s => ({ ...s, key: false })) })).toThrow();
    expect(() => muxMP4({ ...value, samples: [...value.samples].reverse() })).toThrow();
    expect(() => muxMP4({ ...value, endTimestamp: value.samples[0]!.timestamp + 10_000_001 })).toThrow();
    expect(() => muxMP4({ ...value, endTimestamp: value.samples[2]!.timestamp })).toThrow();
  });

  it("rejects invalid SPS/PPS metadata, dimension mismatch and Annex B", () => {
    const value = movie();
    for (let length = 0; length < value.description.length; length++) {
      expect(() => validateAVC(value.description.subarray(0, length), 32, 32)).toThrow();
    }
    expect(() => validateAVC(value.description, 64, 32)).toThrow();
    expect(() => muxMP4({ ...value, samples: [{ ...value.samples[0]!, data: Uint8Array.of(0, 0, 1, 0x65, 0x88) }] })).toThrow();
    expect(() => muxMP4({ ...value, samples: [{ ...value.samples[0]!, data: Uint8Array.of(0, 0, 0, 2, 0x41, 0x88) }] })).toThrow();
    expect(() => muxMP4({ ...value, samples: [{ ...value.samples[0]!, data: Uint8Array.of(0, 0, 0, 1, 0x65) }] })).toThrow();
    const truncatedPicture = Uint8Array.from([...value.description.subarray(0, value.description.length - 6), 0, 2, 0x68, 0xc0]);
    expect(() => validateAVC(truncatedPicture, 32, 32)).toThrow();
  });

  it("bounds sample count and encoded byte allocations", () => {
    const value = movie();
    expect(() => muxMP4({ ...value, samples: Array.from({ length: 151 }, (_, i) => ({ ...value.samples[0]!, timestamp: 10_000_000 + i })) })).toThrow();
    expect(() => muxMP4({ ...value, samples: [{ ...value.samples[0]!, data: new Uint8Array(2 * 1024 * 1024 + 1) }] })).toThrow();
  });
});
