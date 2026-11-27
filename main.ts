// png-squeeze-01 — @aimcuk entry: the grey/RGB specialist.
//
// Mechanism: aggressive colour-type reduction first, then an Up/Sub-biased
// per-row filter heuristic (Paeth only as a fallback when it clearly wins),
// then a small fixed set of zlib strategies with the smallest IDAT kept.
// Everything is deterministic: no clock, no randomness, fixed work per image.
//
// Reads /input/<id>/image.png (1280x720 RGBA screenshots) and writes a
// lossless, smallest-bytes PNG to /output/<id>/image.png. Node built-ins only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants as zlibConstants, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

// ---- CRC-32 (PNG's ISO 3309) ------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

// ---- PNG decode to RGBA -----------------------------------------------------
// Accepts bit depth 8, non-interlaced, colour types 0/2/3/4/6, chunks
// IHDR/PLTE/tRNS/IDAT/IEND — the contest's accepted set. Fully transparent
// pixels keep their exact RGB: nothing is ever premultiplied or normalised.
function decodePng(buf) {
  for (let i = 0; i < 8; i++) if (buf[i] !== SIGNATURE[i]) throw new Error('bad PNG signature');
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = 6;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at + 12 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('ascii', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error('bit depth is not 8');
      colourType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG');
      if (!(colourType in CHANNELS)) throw new Error(`colour type ${colourType} not accepted`);
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + len;
  }
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== height * (stride + 1)) throw new Error('IDAT inflates to the wrong size');
  // Unfilter rows in place.
  const samples = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = samples.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const v = row[x];
      let recon;
      if (filter === 0) recon = v;
      else if (filter === 1) recon = v + a;
      else if (filter === 2) recon = v + b;
      else if (filter === 3) recon = v + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        recon = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`unknown filter ${filter}`);
      out[x] = recon & 0xff;
    }
    prev = out;
  }
  // Expand samples to RGBA.
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, s = 0; i < rgba.length; i += 4, s += bpp) {
    if (colourType === 6) {
      rgba[i] = samples[s];
      rgba[i + 1] = samples[s + 1];
      rgba[i + 2] = samples[s + 2];
      rgba[i + 3] = samples[s + 3];
    } else if (colourType === 2) {
      rgba[i] = samples[s];
      rgba[i + 1] = samples[s + 1];
      rgba[i + 2] = samples[s + 2];
      rgba[i + 3] = 255;
      if (trns && trns.length === 6 && samples[s] === trns[1] && samples[s + 1] === trns[3] && samples[s + 2] === trns[5]) rgba[i + 3] = 0;
    } else if (colourType === 0) {
      rgba[i] = samples[s];
      rgba[i + 1] = samples[s];
      rgba[i + 2] = samples[s];
      rgba[i + 3] = 255;
      if (trns && trns.length === 2 && samples[s] === trns[1]) rgba[i + 3] = 0;
    } else if (colourType === 4) {
      rgba[i] = samples[s];
      rgba[i + 1] = samples[s];
      rgba[i + 2] = samples[s];
      rgba[i + 3] = samples[s + 1];
    } else {
      // Palette: index -> PLTE rgb, tRNS alpha (opaque past its length).
      const idx = samples[s];
      rgba[i] = palette[idx * 3];
      rgba[i + 1] = palette[idx * 3 + 1];
      rgba[i + 2] = palette[idx * 3 + 2];
      rgba[i + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

// ---- Image analysis ---------------------------------------------------------
// One pass over RGBA: grey? (R=G=B everywhere), alpha uniformly 255?,
// distinct colours (capped at 257 — past that no palette is possible).
function analyse(rgba) {
  let grey = true;
  let alphaUniform = true;
  const seen = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) alphaUniform = false;
    if (seen.size <= 256) {
      const key = (r * 16777216 + g * 65536 + b * 256 + a) >>> 0;
      if (!seen.has(key)) seen.set(key, [r, g, b, a]);
    }
  }
  return { grey, alphaUniform, colours: [...seen.values()], paletteFits: seen.size <= 256 };
}

// Palette order: by luminance (integer Rec.601), then r, g, b, a. Neighbouring
// palette entries then hold similar colours, so Sub-filtered index deltas
// stay small and deflate sees long runs of small bytes.
function orderPalette(colours) {
  return colours
    .map((c) => ({ c, lum: (299 * c[0] + 587 * c[1] + 114 * c[2]) / 1000 }))
    .sort((x, y) => x.lum - y.lum || x.c[0] - y.c[0] || x.c[1] - y.c[1] || x.c[2] - y.c[2] || x.c[3] - y.c[3])
    .map((e) => e.c);
}

// ---- Representation choice --------------------------------------------------
// Smallest representation wins: grey (type 0, 1 byte/px) > grey+alpha (type 4)
// > palette (type 3, 1 byte/px + PLTE) > RGB (type 2) > RGBA (type 6).
// A palette beats RGB whenever it fits, whatever the alpha pattern is;
// tRNS carries the per-entry alpha. Grey images never take the palette path:
// type 0/4 is strictly smaller than a palette of greys.
function toSamples(rgba, width, height) {
  const { grey, alphaUniform, colours, paletteFits } = analyse(rgba);
  const n = width * height;
  if (grey && alphaUniform) {
    const s = Buffer.alloc(n);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) s[p] = rgba[i];
    return { colourType: 0, channels: 1, samples: s, palette: null, trns: null };
  }
  if (grey) {
    const s = Buffer.alloc(n * 2);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p += 2) {
      s[p] = rgba[i];
      s[p + 1] = rgba[i + 3];
    }
    return { colourType: 4, channels: 2, samples: s, palette: null, trns: null };
  }
  if (paletteFits) {
    const ordered = orderPalette(colours);
    const indexOf = new Map();
    ordered.forEach((c, idx) => indexOf.set((c[0] * 16777216 + c[1] * 65536 + c[2] * 256 + c[3]) >>> 0, idx));
    const s = Buffer.alloc(n);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      s[p] = indexOf.get((rgba[i] * 16777216 + rgba[i + 1] * 65536 + rgba[i + 2] * 256 + rgba[i + 3]) >>> 0);
    }
    const plte = Buffer.alloc(ordered.length * 3);
    const trns = Buffer.alloc(ordered.length);
    let lastOpaque = -1;
    ordered.forEach((c, idx) => {
      plte[idx * 3] = c[0];
      plte[idx * 3 + 1] = c[1];
      plte[idx * 3 + 2] = c[2];
      trns[idx] = c[3];
      if (c[3] !== 255) lastOpaque = idx;
    });
    // tRNS is only needed up to the last non-opaque entry; omit it entirely
    // when every palette colour is opaque.
    return {
      colourType: 3,
      channels: 1,
      samples: s,
      palette: plte,
      trns: lastOpaque < 0 ? null : trns.subarray(0, lastOpaque + 1),
    };
  }
  if (alphaUniform) {
    const s = Buffer.alloc(n * 3);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p += 3) {
      s[p] = rgba[i];
      s[p + 1] = rgba[i + 1];
      s[p + 2] = rgba[i + 2];
    }
    return { colourType: 2, channels: 3, samples: s, palette: null, trns: null };
  }
  return { colourType: 6, channels: 4, samples: Buffer.from(rgba), palette: null, trns: null };
}

// ---- Up/Sub-biased row filter -----------------------------------------------
// Score a filtered row by the sum of |signed byte| — the cheap proxy for
// deflate cost. The heuristic is biased on purpose: Sub and Up are the two
// candidates, Paeth is only a fallback and must beat the better of the two
// by at least 10% to be picked. Flat rows collapse under Sub (runs of 0),
// vertical gradients collapse under Up; Paeth only earns its keep on
// diagonal structure. First row: Up == None (no row above), so None is
// covered without a separate candidate.
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function filterRows(samples, width, height, channels) {
  const stride = width * channels;
  const bpp = channels;
  const raw = Buffer.alloc(height * (stride + 1));
  const sub = Buffer.alloc(stride);
  const up = Buffer.alloc(stride);
  const pae = Buffer.alloc(stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = samples.subarray(y * stride, (y + 1) * stride);
    let costSub = 0;
    let costUp = 0;
    let costPae = 0;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const v = row[x];
      const fs = (v - a) & 0xff;
      const fu = (v - b) & 0xff;
      const fp = (v - paeth(a, b, c)) & 0xff;
      sub[x] = fs;
      up[x] = fu;
      pae[x] = fp;
      costSub += fs >= 128 ? 256 - fs : fs;
      costUp += fu >= 128 ? 256 - fu : fu;
      costPae += fp >= 128 ? 256 - fp : fp;
    }
    const out = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    if (costSub <= costUp && costSub <= costPae * 0.9) {
      raw[y * (stride + 1)] = 1;
      sub.copy(out);
    } else if (costUp <= costSub && costUp <= costPae * 0.9) {
      raw[y * (stride + 1)] = 2;
      up.copy(out);
    } else if (costPae < Math.min(costSub, costUp) * 0.9) {
      raw[y * (stride + 1)] = 4;
      pae.copy(out);
    } else if (costSub <= costUp) {
      raw[y * (stride + 1)] = 1;
      sub.copy(out);
    } else {
      raw[y * (stride + 1)] = 2;
      up.copy(out);
    }
    prev = row;
  }
  return raw;
}

// ---- PNG encode -------------------------------------------------------------
// zlib strategies are a fixed, deterministic set: try them all on small
// images, only default + filtered on large ones (level-9 time on multi-MB
// raw data is the wall-clock risk), keep the smallest IDAT.
function encodePng(rgba, width, height) {
  const rep = toSamples(rgba, width, height);
  const raw = filterRows(rep.samples, width, height, rep.channels);
  const { Z_DEFAULT_STRATEGY, Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE } = zlibConstants;
  const strategies =
    raw.length > 2000000
      ? [Z_DEFAULT_STRATEGY, Z_FILTERED]
      : [Z_DEFAULT_STRATEGY, Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE];
  let best = null;
  for (const strategy of strategies) {
    const idat = deflateSync(raw, { level: 9, strategy });
    if (best === null || idat.length < best.length) best = idat;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = rep.colourType;
  const chunks = [chunk('IHDR', ihdr)];
  if (rep.palette) chunks.push(chunk('PLTE', rep.palette));
  if (rep.trns) chunks.push(chunk('tRNS', rep.trns));
  chunks.push(chunk('IDAT', best));
  chunks.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat([Buffer.from(SIGNATURE), ...chunks]);
}

// ---- Main -------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const { width, height, rgba } = decodePng(readFileSync(join(I, id, 'image.png')));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encodePng(rgba, width, height));
}
