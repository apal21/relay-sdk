/** A deliberately small, non-fragmented MP4 writer for one baseline AVC track. */
export interface ReplaySample {
  data: Uint8Array;
  /** Capture timestamp in microseconds; all samples use the same monotonic clock. */
  timestamp: number;
  key: boolean;
}

export interface ReplayMovie {
  width: number;
  height: number;
  /** AVCDecoderConfigurationRecord returned by the encoder, not Annex B data. */
  description: Uint8Array;
  samples: readonly ReplaySample[];
  endTimestamp: number;
}

const MAX_BYTES = 2 * 1024 * 1024;
const SCALE = 1_000_000;
const ascii = (s: string): Uint8Array => Uint8Array.from(s, c => c.charCodeAt(0));
const zeros = (n: number): Uint8Array => new Uint8Array(n);
const u16 = (n: number): Uint8Array => Uint8Array.of(n >>> 8, n & 255);
const u32 = (n: number): Uint8Array => Uint8Array.of(n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255);
const words = (...values: number[]): Uint8Array => join(values.map(u32));

function join(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.byteLength; }
  return result;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  return join([u32(8 + parts.reduce((sum, part) => sum + part.byteLength, 0)), ascii(type), ...parts]);
}

function full(type: string, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, u32(flags), ...parts);
}

// Only the small baseline SPS prefix needed to verify the encoded dimensions is read.
class Bits {
  private offset = 0;
  constructor(private readonly data: Uint8Array) {}
  read(count: number): number {
    if (count > 32 || this.offset + count > this.data.length * 8) throw new Error("Invalid AVC parameter set.");
    let value = 0;
    for (let i = 0; i < count; i++, this.offset++) value = value * 2 + (this.data[this.offset >>> 3]! >>> (7 - (this.offset & 7)) & 1);
    return value;
  }
  ue(): number {
    let count = 0;
    while (this.read(1) === 0) if (++count > 24) throw new Error("Invalid AVC parameter set.");
    return 2 ** count - 1 + this.read(count);
  }
  se(): number { const value = this.ue(); return value & 1 ? (value + 1) / 2 : -value / 2; }
  more(): boolean {
    const saved = this.offset, remaining = this.data.length * 8 - saved;
    if (remaining > 8) return true;
    try {
      if (!remaining || this.read(1) !== 1) return true;
      while (this.offset < this.data.length * 8) if (this.read(1)) return true;
      return false;
    } finally { this.offset = saved; }
  }
  finish(): void {
    if (this.read(1) !== 1 || this.data.length * 8 - this.offset > 7) throw new Error("Invalid AVC trailing bits.");
    while (this.offset < this.data.length * 8) if (this.read(1)) throw new Error("Invalid AVC trailing bits.");
  }
}

function rbsp(nal: Uint8Array, type: number): Uint8Array {
  if (nal.length < 2 || nal[0]! & 128 || (nal[0]! & 31) !== type) throw new Error("Invalid AVC parameter set.");
  const data: number[] = [];
  for (let i = 1; i < nal.length; i++) {
    if (i >= 3 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) {
      if (i + 1 >= nal.length || nal[i + 1]! > 3) throw new Error("Invalid AVC escape.");
      continue;
    }
    data.push(nal[i]!);
  }
  return Uint8Array.from(data);
}

function spsSize(nal: Uint8Array): { width: number; height: number; id: number } {
  const bits = new Bits(rbsp(nal, 7));
  if (bits.read(8) !== 66) throw new Error("Replay requires baseline AVC.");
  if (bits.read(8) & 3) throw new Error("Invalid AVC constraints.");
  bits.read(8);
  const id = bits.ue();
  if (id > 31 || bits.ue() > 12) throw new Error("Invalid AVC sequence.");
  const order = bits.ue();
  if (order === 0) { if (bits.ue() > 12) throw new Error("Invalid AVC order."); }
  else if (order === 1) {
    bits.read(1); bits.se(); bits.se();
    const cycle = bits.ue();
    if (cycle > 255) throw new Error("Invalid AVC cycle.");
    for (let i = 0; i < cycle; i++) bits.se();
  } else if (order !== 2) throw new Error("Invalid AVC order.");
  bits.ue(); bits.read(1);
  const columns = bits.ue() + 1, rows = bits.ue() + 1;
  const progressive = bits.read(1);
  if (!progressive) throw new Error("Interlaced replay is unsupported.");
  bits.read(1);
  let left = 0, right = 0, top = 0, bottom = 0;
  if (bits.read(1)) { left = bits.ue(); right = bits.ue(); top = bits.ue(); bottom = bits.ue(); }
  return { id, width: columns * 16 - (left + right) * 2, height: rows * 16 - (top + bottom) * 2 };
}

/** Reject malformed encoder metadata rather than producing a misleading playable file. */
export function validateAVC(description: Uint8Array, width: number, height: number): number {
  if (description.length < 11 || description.length > 64 * 1024 || description[0] !== 1 || description[1] !== 66
    || (description[4]! & 252) !== 252 || (description[5]! & 224) !== 224) throw new Error("Invalid baseline AVC configuration.");
  const lengthBytes = (description[4]! & 3) + 1;
  if (lengthBytes === 3) throw new Error("Invalid AVC length size.");
  let offset = 6;
  const parameter = (): Uint8Array => {
    if (offset + 2 > description.length) throw new Error("Truncated AVC configuration.");
    const length = description[offset]! * 256 + description[offset + 1]!;
    offset += 2;
    if (!length || offset + length > description.length) throw new Error("Truncated AVC configuration.");
    const value = description.subarray(offset, offset + length); offset += length; return value;
  };
  const ids = new Set<number>();
  const sequences = description[5]! & 31;
  if (!sequences) throw new Error("Missing AVC sequence.");
  for (let i = 0; i < sequences; i++) {
    const nal = parameter(), size = spsSize(nal);
    if (size.width !== width || size.height !== height || nal[1] !== description[1]
      || nal[2] !== description[2] || nal[3] !== description[3]) throw new Error("AVC format mismatch.");
    ids.add(size.id);
  }
  const pictures = description[offset++];
  if (!pictures) throw new Error("Missing AVC picture.");
  for (let i = 0; i < pictures; i++) {
    const bits = new Bits(rbsp(parameter(), 8));
    if (bits.ue() > 255 || !ids.has(bits.ue())) throw new Error("Invalid AVC picture reference.");
    // Baseline, non-interlaced, single-slice-group recording needs no FMO or CABAC.
    if (bits.read(1) || bits.read(1) || bits.ue() !== 0 || bits.ue() > 31 || bits.ue() > 31) throw new Error("Unsupported AVC picture syntax.");
    bits.read(1);
    if (bits.read(2) > 2) throw new Error("Invalid AVC prediction mode.");
    const qp = bits.se(), qs = bits.se(), chroma = bits.se();
    if (qp < -26 || qp > 25 || qs < -26 || qs > 25 || chroma < -12 || chroma > 12) throw new Error("Invalid AVC quantization.");
    bits.read(1); bits.read(1); bits.read(1);
    if (bits.more()) {
      if (bits.read(1) || bits.read(1)) throw new Error("Unsupported AVC transform.");
      const offset = bits.se();
      if (offset < -12 || offset > 12) throw new Error("Invalid AVC chroma offset.");
    }
    bits.finish();
  }
  if (offset !== description.length) throw new Error("Unexpected AVC configuration data.");
  return lengthBytes;
}

function validateSample(sample: ReplaySample, lengthBytes: number): void {
  let offset = 0, picture = false, idr = false;
  while (offset < sample.data.length) {
    if (offset + lengthBytes >= sample.data.length) throw new Error("Truncated AVC sample.");
    let length = 0;
    for (let i = 0; i < lengthBytes; i++) length = length * 256 + sample.data[offset++]!;
    if (!length || offset + length > sample.data.length || sample.data[offset]! & 128) throw new Error("Invalid AVC sample.");
    const type = sample.data[offset]! & 31;
    if (type < 1 || type > 23) throw new Error("Invalid AVC NAL type.");
    if ((type === 1 || type === 5) && length < 2) throw new Error("Missing AVC slice payload.");
    picture ||= type === 1 || type === 5; idr ||= type === 5;
    offset += length;
  }
  if (!picture || sample.key && !idr) throw new Error("Invalid AVC picture sample.");
}

const matrix = words(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

export function muxMP4(movie: ReplayMovie): Blob {
  const { width, height, description, samples, endTimestamp } = movie;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 720 && n % 2 === 0)
    || !samples.length || samples.length > 150 || !samples[0]!.key) throw new Error("Invalid replay geometry or sample count.");
  const lengthBytes = validateAVC(description, width, height);
  const start = samples[0]!.timestamp;
  const duration = endTimestamp - start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endTimestamp) || duration <= 0 || duration > 10 * SCALE) throw new Error("Invalid replay duration.");
  const timings: Array<{ count: number; delta: number }> = [];
  let totalBytes = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!, next = samples[i + 1]?.timestamp ?? endTimestamp;
    if (!Number.isSafeInteger(sample.timestamp) || sample.timestamp < start || !Number.isSafeInteger(next)
      || next <= sample.timestamp || next > endTimestamp) throw new Error("Invalid replay sample timing.");
    totalBytes += sample.data.byteLength;
    if (totalBytes > MAX_BYTES) throw new Error("Replay exceeds its byte budget.");
    validateSample(sample, lengthBytes);
    const delta = next - sample.timestamp, previous = timings[timings.length - 1];
    if (previous?.delta === delta) previous.count++;
    else timings.push({ count: 1, delta });
  }
  const ftyp = box("ftyp", ascii("isom"), u32(512), ascii("isomiso2avc1mp41"));
  const mvhd = full("mvhd", 0, words(0, 0, SCALE, duration, 0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(2));
  const tkhd = full("tkhd", 7, words(0, 0, 1, 0, duration), zeros(8), zeros(8), matrix, words(width * 65536, height * 65536));
  const mdhd = full("mdhd", 0, words(0, 0, SCALE, duration), u16(0x55c4), u16(0));
  const hdlr = full("hdlr", 0, u32(0), ascii("vide"), zeros(12), ascii("Video\0"));
  const avc1 = box("avc1", zeros(6), u16(1), zeros(16), u16(width), u16(height), words(0x480000, 0x480000, 0), u16(1), zeros(32), u16(24), u16(0xffff), box("avcC", description));
  const stsd = full("stsd", 0, u32(1), avc1);
  const stts = full("stts", 0, u32(timings.length), ...timings.map(t => words(t.count, t.delta)));
  const stsc = full("stsc", 0, words(1, 1, samples.length, 1));
  const stsz = full("stsz", 0, words(0, samples.length), ...samples.map(s => u32(s.data.length)));
  const stco = full("stco", 0, words(1, ftyp.length + 8));
  const sync = samples.flatMap((s, i) => s.key ? [i + 1] : []);
  const stss = full("stss", 0, u32(sync.length), ...sync.map(u32));
  const dinf = box("dinf", full("dref", 0, u32(1), full("url ", 1)));
  const minf = box("minf", full("vmhd", 1, zeros(8)), dinf, box("stbl", stsd, stts, stsc, stsz, stco, stss));
  const moov = box("moov", mvhd, box("trak", tkhd, box("mdia", mdhd, hdlr, minf)));
  const part = (data: Uint8Array): BlobPart => data.buffer instanceof ArrayBuffer ? data as Uint8Array<ArrayBuffer> : new Uint8Array(data);
  const result = new Blob([part(ftyp), part(u32(8 + totalBytes)), part(ascii("mdat")), ...samples.map(s => part(s.data)), part(moov)], { type: "video/mp4" });
  if (result.size > MAX_BYTES) throw new Error("Replay exceeds its byte budget.");
  return result;
}
