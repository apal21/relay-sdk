// Bounded container/AVC validation for synthetic local testing, not a video decoder.
export function validateMP4(bytes, descriptor) {
  const invalid = () => { throw new Error('MP4 structure, H.264 stream or dimensions do not match the descriptor.'); };
  let boxCount = 0;
  const uint64 = offset => {
    if (offset < 0 || offset + 8 > bytes.length) invalid();
    const value = bytes.readBigUInt64BE(offset);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
    return Number(value);
  };
  const boxes = (start, end) => {
    const result = [];
    for (let at = start; at < end;) {
      if (++boxCount > 10_000 || at + 8 > end) invalid();
      let length = bytes.readUInt32BE(at); let header = 8;
      if (length === 1) { if (at + 16 > end) invalid(); length = uint64(at + 8); header = 16; }
      else if (length === 0) length = end - at;
      if (length < header || length > end - at) invalid();
      result.push({ type: bytes.toString('ascii', at + 4, at + 8), start: at + header, end: at + length });
      at += length;
    }
    return result;
  };
  const children = box => boxes(box.start, box.end);
  const one = (list, type) => { const found = list.filter(box => box.type === type); if (found.length !== 1) invalid(); return found[0]; };
  const need = (box, length) => { if (box.end - box.start < length) invalid(); return box.start; };
  const top = boxes(0, bytes.length);
  const ftyp = one(top, 'ftyp'); const brandAt = need(ftyp, 8);
  if ((ftyp.end - brandAt) % 4 !== 0) invalid();
  const brands = [bytes.toString('ascii', brandAt, brandAt + 4)];
  for (let at = brandAt + 8; at < ftyp.end; at += 4) brands.push(bytes.toString('ascii', at, at + 4));
  if (!brands.some(brand => ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'iso6'].includes(brand))) invalid();
  const moov = children(one(top, 'moov'));
  const tracks = moov.filter(box => box.type === 'trak');
  // Replay is silent and carries one video stream.
  if (tracks.length !== 1) invalid();
  const track = children(tracks[0]); const tkhd = one(track, 'tkhd'); const tk = need(tkhd, 84);
  const trackVersion = bytes[tk];
  if (![0, 1].includes(trackVersion) || tkhd.end - tk < (trackVersion ? 96 : 84)) invalid();
  const trackId = bytes.readUInt32BE(tk + (trackVersion ? 20 : 12));
  if (!trackId) invalid();
  if (bytes.readUInt32BE(tkhd.end - 8) !== descriptor.width * 65536 || bytes.readUInt32BE(tkhd.end - 4) !== descriptor.height * 65536) invalid();
  const media = children(one(track, 'mdia')); const hdlr = one(media, 'hdlr');
  if (bytes.toString('ascii', need(hdlr, 12) + 8, hdlr.start + 12) !== 'vide') invalid();
  const mdhd = one(media, 'mdhd'); const md = need(mdhd, 20); const version = bytes[md];
  if (![0, 1].includes(version) || mdhd.end - md < (version ? 32 : 20)) invalid();
  const timescale = bytes.readUInt32BE(md + (version ? 20 : 12));
  let duration = version ? uint64(md + 24) : bytes.readUInt32BE(md + 16);
  if (!timescale) invalid();
  const stbl = children(one(children(one(media, 'minf')), 'stbl'));
  const stsd = one(stbl, 'stsd'); const sd = need(stsd, 8);
  if (bytes.readUInt32BE(sd + 4) !== 1) invalid();
  const entries = boxes(sd + 8, stsd.end);
  if (entries.length !== 1 || !['avc1', 'avc3'].includes(entries[0].type)) invalid();
  const sample = entries[0]; const visual = need(sample, 78);
  if (bytes.readUInt16BE(visual + 24) !== descriptor.width || bytes.readUInt16BE(visual + 26) !== descriptor.height) invalid();
  const avc = one(boxes(visual + 78, sample.end), 'avcC'); let at = need(avc, 7);
  if (bytes[at] !== 1 || (bytes[at + 4] & 0xfc) !== 0xfc || (bytes[at + 5] & 0xe0) !== 0xe0) invalid();
  const nalLengthSize = (bytes[at + 4] & 3) + 1;
  if (nalLengthSize === 3) invalid();
  const spsCount = bytes[at + 5] & 31; at += 6;
  const parameterSets = (count, kind) => {
    if (!count) invalid();
    for (let index = 0; index < count; index++) {
      if (at + 2 > avc.end) invalid();
      const length = bytes.readUInt16BE(at); at += 2;
      if (!length || at + length > avc.end || (bytes[at] & 0x80) || (bytes[at] & 31) !== kind) invalid();
      at += length;
    }
  };
  parameterSets(spsCount, 7);
  if (at >= avc.end) invalid();
  parameterSets(bytes[at++], 8);
  let hasFrame = false; let nalCount = 0;
  const mediaData = top.filter(box => box.type === 'mdat');
  if (!mediaData.length) invalid();
  for (const mdat of mediaData) {
    for (let cursor = mdat.start; cursor < mdat.end;) {
      if (++nalCount > 100_000 || cursor + nalLengthSize > mdat.end) invalid();
      const length = bytes.readUIntBE(cursor, nalLengthSize); cursor += nalLengthSize;
      if (!length || cursor + length > mdat.end || (bytes[cursor] & 0x80)) invalid();
      const kind = bytes[cursor] & 31;
      if (kind < 1 || kind > 23) invalid();
      if (kind <= 5) hasFrame = true;
      cursor += length;
    }
  }
  if (!hasFrame) invalid();
  if (!duration) {
    // Fragmented browser MP4s may keep mdhd duration zero. Read their sample timing.
    let defaultDuration = 0;
    const mvex = moov.find(box => box.type === 'mvex');
    for (const trex of mvex ? children(mvex).filter(box => box.type === 'trex') : []) {
      const tx = need(trex, 24);
      if (bytes.readUInt32BE(tx + 4) === trackId) defaultDuration = bytes.readUInt32BE(tx + 12);
    }
    let first = Infinity; let last = 0;
    for (const moof of top.filter(box => box.type === 'moof')) {
      for (const traf of children(moof).filter(box => box.type === 'traf')) {
        const fragment = children(traf); const tfhd = one(fragment, 'tfhd'); const th = need(tfhd, 8);
        if (bytes.readUInt32BE(th + 4) !== trackId) invalid();
        const flags = bytes.readUIntBE(th + 1, 3); let cursor = th + 8; let sampleDuration = defaultDuration;
        if (flags & 1) cursor += 8;
        if (flags & 2) cursor += 4;
        if (flags & 8) { if (cursor + 4 > tfhd.end) invalid(); sampleDuration = bytes.readUInt32BE(cursor); cursor += 4; }
        if (flags & 16) cursor += 4;
        if (flags & 32) cursor += 4;
        if (cursor > tfhd.end) invalid();
        const tfdt = fragment.find(box => box.type === 'tfdt'); let start = last;
        if (tfdt) {
          const dt = need(tfdt, 8);
          if (bytes[dt] === 1) { need(tfdt, 12); start = uint64(dt + 4); }
          else if (bytes[dt] === 0) start = bytes.readUInt32BE(dt + 4);
          else invalid();
        }
        let elapsed = 0;
        for (const trun of fragment.filter(box => box.type === 'trun')) {
          const tr = need(trun, 8); const runFlags = bytes.readUIntBE(tr + 1, 3); const count = bytes.readUInt32BE(tr + 4);
          if (!count || count > 10_000) invalid();
          let sampleAt = tr + 8 + ((runFlags & 1) ? 4 : 0) + ((runFlags & 4) ? 4 : 0);
          for (let index = 0; index < count; index++) {
            let length = sampleDuration;
            if (runFlags & 0x100) { if (sampleAt + 4 > trun.end) invalid(); length = bytes.readUInt32BE(sampleAt); sampleAt += 4; }
            if (!length) invalid();
            elapsed += length;
            if (runFlags & 0x200) sampleAt += 4;
            if (runFlags & 0x400) sampleAt += 4;
            if (runFlags & 0x800) sampleAt += 4;
            if (sampleAt > trun.end) invalid();
          }
        }
        if (!elapsed) invalid();
        first = Math.min(first, start); last = Math.max(last, start + elapsed);
      }
    }
    duration = last - first;
  }
  const durationMs = duration / timescale * 1000;
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 10_000 || Math.abs(durationMs - descriptor.durationMs) > 100) invalid();
}
