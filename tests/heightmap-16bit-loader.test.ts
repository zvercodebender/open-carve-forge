import { describe, expect, it } from 'vitest';
import { computeJob } from '../src/cam/engine';
import {
  MAX_HEIGHTMAP_DIMENSION,
  MAX_TIFF_IFD_ENTRIES,
  MAX_TIFF_TAG_VALUES,
  parseHeightmapBuffer,
} from '../src/cam/importers/heightmap';
import {
  decodePackBits,
  decodeTiffLzw,
  inflateZlib,
} from '../src/cam/importers/inflate';
import { DEFAULT_TOOLS } from '../src/cam/presets';
import { JobConfig } from '../src/cam/types';

async function deflateZlib(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  void writer.write(copy).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = cs.readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  // CRC field (4 bytes at end; zeroed since decoder validates structural integrity via zlib)
  return out;
}

function concatBytes(parts: Uint8Array[]): ArrayBuffer {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out.buffer;
}

/**
 * Encodes a genuine 16-bit grayscale PNG (`bitDepth=16, colorType=0`) using Node zlib
 * and mixed PNG scanline filters (None, Sub, Up, Average, Paeth) to test full spec compliance.
 */
async function build16BitGrayPng(
  width: number,
  height: number,
  pixelsU16: Uint16Array,
  useMixedFilters = true
): Promise<ArrayBuffer> {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 16; // 16-bit depth
  ihdr[9] = 0; // Grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 2;
  const bpp = 2;
  const rawScanlines = new Uint8Array((stride + 1) * height);
  const rawRows: Uint8Array[] = [];

  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(stride);
    for (let x = 0; x < width; x++) {
      const v = pixelsU16[y * width + x];
      row[x * 2] = (v >> 8) & 0xff;
      row[x * 2 + 1] = v & 0xff;
    }
    rawRows.push(row);

    const filterType = useMixedFilters ? y % 5 : 0;
    const dstBase = y * (stride + 1);
    rawScanlines[dstBase] = filterType;
    const prev = y > 0 ? rawRows[y - 1] : null;

    for (let i = 0; i < stride; i++) {
      const cur = row[i];
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = prev ? prev[i] : 0;
      const upLeft = prev && i >= bpp ? prev[i - bpp] : 0;

      let encoded = cur;
      if (filterType === 1) encoded = (cur - left) & 0xff;
      else if (filterType === 2) encoded = (cur - up) & 0xff;
      else if (filterType === 3) encoded = (cur - ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        encoded = (cur - pred) & 0xff;
      }
      rawScanlines[dstBase + 1 + i] = encoded;
    }
  }

  const compressed = await deflateZlib(rawScanlines);
  return concatBytes([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', new Uint8Array(0)),
  ]);
}

interface TiffBuildOpts {
  width: number;
  height: number;
  bitDepth: 16 | 32;
  littleEndian: boolean;
  compression: 1 | 8 | 32773;
  predictor?: 1 | 2;
  sampleFormat?: 1 | 3;
  photometric?: 0 | 1;
  pixelBytes: Uint8Array;
}

function packBitsEncode(src: Uint8Array): Uint8Array {
  // Simple literal-chunk PackBits encoder
  const out: number[] = [];
  let i = 0;
  while (i < src.length) {
    const count = Math.min(128, src.length - i);
    out.push(count - 1);
    for (let k = 0; k < count; k++) out.push(src[i + k]);
    i += count;
  }
  return Uint8Array.from(out);
}

/**
 * Encodes a valid single-strip TIFF 6.0 file (LE or BE; 16-bit uint or 32-bit float;
 * Uncompressed, Deflate, or PackBits; optional Horizontal Differencing Predictor).
 */
async function buildTiff(opts: TiffBuildOpts): Promise<ArrayBuffer> {
  const {
    width,
    height,
    bitDepth,
    littleEndian,
    compression,
    predictor = 1,
    sampleFormat = 1,
    photometric = 1,
  } = opts;

  const working = new Uint8Array(opts.pixelBytes);
  if (predictor === 2 && bitDepth === 16) {
    const view = new DataView(working.buffer, working.byteOffset, working.byteLength);
    for (let y = 0; y < height; y++) {
      const rowBase = y * width * 2;
      for (let x = width - 1; x >= 1; x--) {
        const cur = view.getUint16(rowBase + x * 2, littleEndian);
        const prev = view.getUint16(rowBase + (x - 1) * 2, littleEndian);
        view.setUint16(rowBase + x * 2, (cur - prev) & 0xffff, littleEndian);
      }
    }
  }

  let stripData: Uint8Array;
  if (compression === 8) {
    stripData = await deflateZlib(working);
  } else if (compression === 32773) {
    stripData = packBitsEncode(working);
  } else {
    stripData = working;
  }

  const tags: Array<{ id: number; type: number; value: number }> = [
    { id: 256, type: 4, value: width },
    { id: 257, type: 4, value: height },
    { id: 258, type: 3, value: bitDepth },
    { id: 259, type: 3, value: compression },
    { id: 262, type: 3, value: photometric },
    { id: 273, type: 4, value: 0 }, // StripOffset (patched below)
    { id: 277, type: 3, value: 1 }, // SamplesPerPixel
    { id: 278, type: 4, value: height }, // RowsPerStrip
    { id: 279, type: 4, value: stripData.length }, // StripByteCounts
    { id: 317, type: 3, value: predictor },
    { id: 339, type: 3, value: sampleFormat },
  ];

  const ifdOffset = 8;
  const ifdSize = 2 + tags.length * 12 + 4;
  const stripOffset = ifdOffset + ifdSize;
  tags.find((t) => t.id === 273)!.value = stripOffset;

  const totalLen = stripOffset + stripData.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  out[0] = littleEndian ? 0x49 : 0x4d;
  out[1] = littleEndian ? 0x49 : 0x4d;
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, ifdOffset, littleEndian);
  view.setUint16(ifdOffset, tags.length, littleEndian);

  tags.forEach((t, idx) => {
    const off = ifdOffset + 2 + idx * 12;
    view.setUint16(off, t.id, littleEndian);
    view.setUint16(off + 2, t.type, littleEndian);
    view.setUint32(off + 4, 1, littleEndian);
    if (t.type === 3) {
      view.setUint16(off + 8, t.value, littleEndian);
    } else {
      view.setUint32(off + 8, t.value, littleEndian);
    }
  });
  view.setUint32(ifdOffset + 2 + tags.length * 12, 0, littleEndian);
  out.set(stripData, stripOffset);
  return out.buffer;
}

/** Minimal MSB-first TIFF LZW encoder for verifying `decodeTiffLzw`. */
function encodeTiffLzw(input: Uint8Array): Uint8Array {
  const bits: number[] = [];
  const pushCode = (code: number, width: number) => {
    for (let b = width - 1; b >= 0; b--) bits.push((code >> b) & 1);
  };

  let dict = new Map<string, number>();
  let nextCode = 258;
  let codeWidth = 9;
  const reset = () => {
    dict = new Map<string, number>();
    nextCode = 258;
    codeWidth = 9;
  };

  pushCode(256, codeWidth); // ClearCode
  let w = '';
  for (let i = 0; i < input.length; i++) {
    const k = String.fromCharCode(input[i]);
    const wk = w + k;
    if (wk.length === 1 || dict.has(wk)) {
      w = wk;
    } else {
      const code = w.length === 1 ? w.charCodeAt(0) : dict.get(w)!;
      pushCode(code, codeWidth);
      if (nextCode < 4096) {
        dict.set(wk, nextCode++);
        if (nextCode === 512) codeWidth = 10;
        else if (nextCode === 1024) codeWidth = 11;
        else if (nextCode === 2048) codeWidth = 12;
      } else {
        pushCode(256, codeWidth);
        reset();
      }
      w = k;
    }
  }
  if (w.length > 0) {
    const code = w.length === 1 ? w.charCodeAt(0) : dict.get(w)!;
    pushCode(code, codeWidth);
  }
  pushCode(257, codeWidth); // EOI

  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[i >> 3] |= 1 << (7 - (i & 7));
  }
  return out;
}

function assertGrblSafe(gcode: string, safeZMm: number, maxCutDepthMm: number): void {
  const lines = gcode.trim().split('\n');
  expect(gcode).toContain('G21');
  expect(gcode).toContain('G90');
  expect(gcode).toContain('G17');
  expect(gcode).toMatch(/M3 S\d+/);
  expect(gcode).toMatch(/^M5\b/m);
  expect(lines[lines.length - 1]).toMatch(/^M2\b/);
  expect(gcode).not.toContain('G64');

  let curZ = safeZMm;
  let curX = 0;
  let curY = 0;
  let minZ = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('(') || line.startsWith(';')) continue;
    const xM = line.match(/X(-?\d+(?:\.\d+)?)/);
    const yM = line.match(/Y(-?\d+(?:\.\d+)?)/);
    const zM = line.match(/Z(-?\d+(?:\.\d+)?)/);
    const nextX = xM ? Number(xM[1]) : curX;
    const nextY = yM ? Number(yM[1]) : curY;
    const nextZ = zM ? Number(zM[1]) : curZ;

    if (line.startsWith('G0 ')) {
      const lateral = Math.hypot(nextX - curX, nextY - curY) > 1e-4;
      if (lateral) {
        expect(curZ).toBeGreaterThanOrEqual(safeZMm - 1e-4);
        expect(nextZ).toBeGreaterThanOrEqual(safeZMm - 1e-4);
      }
    }
    if (nextZ < minZ) minZ = nextZ;
    curX = nextX;
    curY = nextY;
    curZ = nextZ;
  }

  expect(minZ).toBeGreaterThanOrEqual(-Math.abs(maxCutDepthMm) - 0.001);
}

describe('Pure TypeScript Binary Codecs (Zlib, LZW, PackBits)', () => {
  it('round-trips zlib/DEFLATE, TIFF MSB-first LZW, and PackBits losslessly', async () => {
    const payload = new Uint8Array(1500);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (i * 17 + (i >> 3) * 31) & 0xff;
    }

    const zComp = await deflateZlib(payload);
    expect(inflateZlib(zComp, payload.length)).toEqual(payload);

    const lzwComp = encodeTiffLzw(payload);
    expect(decodeTiffLzw(lzwComp, payload.length)).toEqual(payload);

    const pbComp = packBitsEncode(payload);
    expect(decodePackBits(pbComp, payload.length)).toEqual(payload);
  });
});

describe('Direct 16-Bit Grayscale PNG & TIFF Heightmap Loader', () => {
  it('decodes 16-bit PNG with mixed scanline filters preserving sub-8-bit precision and Y-flip', async () => {
    const w = 16;
    const h = 10;
    const pixels = new Uint16Array(w * h);

    // Top row (image y=0 -> CNC top row y=h-1): fine 1-step 16-bit gradient 1000..1015
    // (an 8-bit canvas would quantize all of these to identical 4/255!)
    for (let x = 0; x < w; x++) {
      pixels[0 * w + x] = 1000 + x;
    }
    // Bottom row (image y=h-1 -> CNC bottom row y=0): high plateau near 65000
    for (let x = 0; x < w; x++) {
      pixels[(h - 1) * w + x] = 65000 + x;
    }
    // Middle rows: smooth ramp
    for (let y = 1; y < h - 1; y++) {
      for (let x = 0; x < w; x++) {
        pixels[y * w + x] = Math.round(((y * w + x) / (w * h)) * 65535);
      }
    }

    const pngBuf = await build16BitGrayPng(w, h, pixels, true);
    const decoded = parseHeightmapBuffer(pngBuf, {
      targetWidthMm: 80,
      targetHeightMm: 80,
      reliefDepthMm: 6.0,
      maxResolution: 64,
    });

    expect(decoded.format).toBe('png');
    expect(decoded.bitDepth).toBe(16);
    expect(decoded.channels).toBe(1);
    expect(decoded.grid.width).toBe(w);
    expect(decoded.grid.height).toBe(h);
    expect(decoded.grid.minZMm).toBe(-6.0);
    expect(decoded.grid.maxZMm).toBe(0);

    // Verify exact 16-bit precision preserved without 8-bit quantization on top CNC row (gridRow = h - 1)
    const topRowOff = (h - 1) * w;
    expect(decoded.grid.data[topRowOff + 0]).toBeCloseTo(1000 / 65535, 6);
    expect(decoded.grid.data[topRowOff + 1]).toBeCloseTo(1001 / 65535, 6);
    expect(decoded.grid.data[topRowOff + 15]).toBeCloseTo(1015 / 65535, 6);
    expect(decoded.grid.data[topRowOff + 1] - decoded.grid.data[topRowOff + 0]).toBeCloseTo(
      1 / 65535,
      7
    );

    // Verify bottom CNC row (gridRow = 0) came from image bottom row (y = h - 1)
    expect(decoded.grid.data[0]).toBeCloseTo(65000 / 65535, 6);
    expect(decoded.grid.data[15]).toBeCloseTo(65015 / 65535, 6);
  });

  it('decodes 16-bit TIFFs (LE Deflate + Horizontal Predictor=2, and BE PackBits) accurately', async () => {
    const w = 12;
    const h = 8;
    const leBytes = new Uint8Array(w * h * 2);
    const leView = new DataView(leBytes.buffer);
    const beBytes = new Uint8Array(w * h * 2);
    const beView = new DataView(beBytes.buffer);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const val = (y * 5000 + x * 333) & 0xffff;
        const off = (y * w + x) * 2;
        leView.setUint16(off, val, true);
        beView.setUint16(off, val, false);
      }
    }

    // 1. Little-endian Deflate + Predictor=2
    const leTiff = await buildTiff({
      width: w,
      height: h,
      bitDepth: 16,
      littleEndian: true,
      compression: 8,
      predictor: 2,
      pixelBytes: leBytes,
    });
    const decodedLe = parseHeightmapBuffer(leTiff, {
      targetWidthMm: 60,
      targetHeightMm: 60,
      reliefDepthMm: 5.0,
    });
    expect(decodedLe.format).toBe('tiff');
    expect(decodedLe.bitDepth).toBe(16);
    // Image top row (y=0) maps to CNC row h-1
    expect(decodedLe.grid.data[(h - 1) * w + 3]).toBeCloseTo(999 / 65535, 6);
    expect(decodedLe.grid.data[0 * w + 1]).toBeCloseTo((7 * 5000 + 333) / 65535, 6);

    // 2. Big-endian PackBits + WhiteIsZero photometric (auto-inverts to BlackIsZero)
    const beTiff = await buildTiff({
      width: w,
      height: h,
      bitDepth: 16,
      littleEndian: false,
      compression: 32773,
      photometric: 0,
      pixelBytes: beBytes,
    });
    const decodedBe = parseHeightmapBuffer(beTiff, {
      targetWidthMm: 60,
      targetHeightMm: 60,
      reliefDepthMm: 5.0,
    });
    expect(decodedBe.grid.data[(h - 1) * w + 3]).toBeCloseTo(1 - 999 / 65535, 6);
  });

  it('decodes 32-bit float TIFFs with automatic range normalization and supports invert', async () => {
    const w = 8;
    const h = 8;
    const fBytes = new Uint8Array(w * h * 4);
    const fView = new DataView(fBytes.buffer);
    for (let i = 0; i < w * h; i++) {
      // Unbounded elevation range [-10, +30]
      const elev = -10 + (40 * i) / (w * h - 1);
      fView.setFloat32(i * 4, elev, true);
    }

    const floatTiff = await buildTiff({
      width: w,
      height: h,
      bitDepth: 32,
      littleEndian: true,
      compression: 1,
      sampleFormat: 3,
      pixelBytes: fBytes,
    });

    const normal = parseHeightmapBuffer(floatTiff, {
      targetWidthMm: 50,
      targetHeightMm: 50,
      reliefDepthMm: 8.0,
    });
    expect(normal.bitDepth).toBe(32);
    // Image pixel 0 (-10 -> 0.0) maps to CNC top-left (y=h-1, x=0)
    expect(normal.grid.data[(h - 1) * w + 0]).toBeCloseTo(0.0, 5);
    // Image last pixel (+30 -> 1.0) maps to CNC bottom-right (y=0, x=w-1)
    expect(normal.grid.data[0 * w + (w - 1)]).toBeCloseTo(1.0, 5);

    const inverted = parseHeightmapBuffer(floatTiff, {
      targetWidthMm: 50,
      targetHeightMm: 50,
      reliefDepthMm: 8.0,
      invert: true,
    });
    expect(inverted.grid.data[(h - 1) * w + 0]).toBeCloseTo(1.0, 5);
    expect(inverted.grid.data[0 * w + (w - 1)]).toBeCloseTo(0.0, 5);
  });

  it('feeds a decoded 16-bit PNG dome into solveRelief/computeJob producing GRBL-safe G-code', async () => {
    const w = 64;
    const h = 64;
    const dome = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (x - w / 2) / (w / 2);
        const dy = (y - h / 2) / (h / 2);
        const rSq = dx * dx + dy * dy;
        const zNorm = rSq < 1 ? Math.sqrt(1 - rSq) : 0;
        dome[y * w + x] = Math.round(zNorm * 65535);
      }
    }

    const pngBuf = await build16BitGrayPng(w, h, dome, true);
    const decoded = parseHeightmapBuffer(pngBuf, {
      targetWidthMm: 60,
      targetHeightMm: 60,
      reliefDepthMm: 6.0,
      maxResolution: 32,
    });

    expect(decoded.grid.width).toBe(32);
    expect(decoded.grid.height).toBe(32);
    // Center of dome should be near top (1.0), corners near bottom (0.0)
    expect(decoded.grid.data[16 * 32 + 16]).toBeGreaterThan(0.95);
    expect(decoded.grid.data[0]).toBeLessThan(0.05);

    const tbnTool = DEFAULT_TOOLS.find((t) => t.id === 'tbn-0.5') ?? DEFAULT_TOOLS[0];
    const roughTool = DEFAULT_TOOLS.find((t) => t.id === 'endmill-6.35') ?? DEFAULT_TOOLS[2];

    const job: JobConfig = {
      stockWidthMm: 80,
      stockHeightMm: 80,
      stockThicknessMm: 19,
      safeZMm: 5.0,
      maxCutDepthMm: 6.0,
      origin: 'center',
      tool: tbnTool,
      mode: 'relief',
      heightmap: decoded.grid,
      relief: {
        strategy: 'raster_x',
        includeRoughing: true,
        roughingAllowanceMm: 0.5,
        roughingTool: roughTool,
      },
      contours: [],
    };

    const result = computeJob(job);
    expect(result.segments.length).toBeGreaterThan(20);
    assertGrblSafe(result.gcode, job.safeZMm, job.maxCutDepthMm);
  });

  it('rejects zlib/PackBits/LZW decompression bombs and invalid LZW codes cleanly', async () => {
    // 200 KB of zeros compresses to ~250 bytes in zlib
    const bombPlain = new Uint8Array(200_000);
    const bombZlib = await deflateZlib(bombPlain);
    expect(bombZlib.length).toBeLessThan(2048);

    // Direct inflateZlib ceiling stops expansion immediately
    expect(() => inflateZlib(bombZlib, 1024, 4096)).toThrow(/maximum allowed size/i);

    // PackBits RLE bomb: 200 repeat runs of 128 bytes = 25,600 bytes from 400 compressed bytes
    const pbBomb = new Uint8Array(400);
    for (let i = 0; i < 200; i++) {
      pbBomb[i * 2] = 129; // repeat 128 times
      pbBomb[i * 2 + 1] = 0xaa;
    }
    expect(() => decodePackBits(pbBomb, undefined, 2048)).toThrow(/maximum allowed size/i);
    // Valid padded PackBits strip capped by expectedBytes still succeeds cleanly
    expect(decodePackBits(pbBomb.subarray(0, 2), 100, 100)).toHaveLength(100);

    // TIFF LZW bomb capped by maxOutputBytes
    const lzwBomb = encodeTiffLzw(new Uint8Array(50_000));
    expect(() => decodeTiffLzw(lzwBomb, undefined, 4096)).toThrow(/maximum allowed size/i);

    // PNG declaring 4x4 16-bit (36 raw bytes) but carrying a 200 KB zlib bomb in IDAT
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, 4, false);
    ihdrView.setUint32(4, 4, false);
    ihdr[8] = 16;
    ihdr[9] = 0;
    const pngBomb = concatBytes([
      sig,
      makePngChunk('IHDR', ihdr),
      makePngChunk('IDAT', bombZlib),
      makePngChunk('IEND', new Uint8Array(0)),
    ]);
    expect(() =>
      parseHeightmapBuffer(pngBomb, {
        targetWidthMm: 50,
        targetHeightMm: 50,
        reliefDepthMm: 5,
      })
    ).toThrow(/maximum allowed size/i);
  });

  it('rejects oversized PNG/TIFF dimensions and malformed TIFF IFD/tag/strip/tile counts', async () => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // 1. Oversized PNG axis (> MAX_HEIGHTMAP_DIMENSION)
    const bigAxisIhdr = new Uint8Array(13);
    const bigAxisView = new DataView(bigAxisIhdr.buffer);
    bigAxisView.setUint32(0, MAX_HEIGHTMAP_DIMENSION + 1, false);
    bigAxisView.setUint32(4, 16, false);
    bigAxisIhdr[8] = 16;
    bigAxisIhdr[9] = 0;
    const bigAxisPng = concatBytes([
      sig,
      makePngChunk('IHDR', bigAxisIhdr),
      makePngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])),
      makePngChunk('IEND', new Uint8Array(0)),
    ]);
    expect(() =>
      parseHeightmapBuffer(bigAxisPng, { targetWidthMm: 50, targetHeightMm: 50, reliefDepthMm: 5 })
    ).toThrow(/exceed maximum allowed/i);

    // 2. Oversized PNG pixel count (7000 x 7000 = 49M > 32M pixels)
    const bigPixelsIhdr = new Uint8Array(13);
    const bigPixelsView = new DataView(bigPixelsIhdr.buffer);
    bigPixelsView.setUint32(0, 7000, false);
    bigPixelsView.setUint32(4, 7000, false);
    bigPixelsIhdr[8] = 8;
    bigPixelsIhdr[9] = 0;
    const bigPixelsPng = concatBytes([
      sig,
      makePngChunk('IHDR', bigPixelsIhdr),
      makePngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])),
      makePngChunk('IEND', new Uint8Array(0)),
    ]);
    expect(() =>
      parseHeightmapBuffer(bigPixelsPng, { targetWidthMm: 50, targetHeightMm: 50, reliefDepthMm: 5 })
    ).toThrow(/pixel count/i);

    // 3. TIFF with excessive IFD entryCount (> MAX_TIFF_IFD_ENTRIES)
    const badIfdTiff = new Uint8Array(32);
    const badIfdView = new DataView(badIfdTiff.buffer);
    badIfdTiff[0] = 0x49;
    badIfdTiff[1] = 0x49;
    badIfdView.setUint16(2, 42, true);
    badIfdView.setUint32(4, 8, true);
    badIfdView.setUint16(8, MAX_TIFF_IFD_ENTRIES + 5, true);
    expect(() =>
      parseHeightmapBuffer(badIfdTiff.buffer, {
        targetWidthMm: 50,
        targetHeightMm: 50,
        reliefDepthMm: 5,
      })
    ).toThrow(/IFD entry count/i);

    // 4. TIFF with huge tag value count (> MAX_TIFF_TAG_VALUES)
    const badTagTiff = new Uint8Array(32);
    const badTagView = new DataView(badTagTiff.buffer);
    badTagTiff[0] = 0x49;
    badTagTiff[1] = 0x49;
    badTagView.setUint16(2, 42, true);
    badTagView.setUint32(4, 8, true);
    badTagView.setUint16(8, 1, true); // 1 entry
    badTagView.setUint16(10, 273, true); // StripOffsets
    badTagView.setUint16(12, 4, true); // LONG
    badTagView.setUint32(14, MAX_TIFF_TAG_VALUES + 1, true); // huge count
    badTagView.setUint32(18, 24, true);
    expect(() =>
      parseHeightmapBuffer(badTagTiff.buffer, {
        targetWidthMm: 50,
        targetHeightMm: 50,
        reliefDepthMm: 5,
      })
    ).toThrow(/tag value count/i);

    // 5. TIFF with RowsPerStrip = 0
    const zeroRowsTiff = await buildTiff({
      width: 4,
      height: 4,
      bitDepth: 16,
      littleEndian: true,
      compression: 1,
      pixelBytes: new Uint8Array(32),
    });
    // Patch tag 278 (RowsPerStrip) value to 0
    const zView = new DataView(zeroRowsTiff);
    const count = zView.getUint16(8, true);
    for (let i = 0; i < count; i++) {
      const off = 10 + i * 12;
      if (zView.getUint16(off, true) === 278) {
        zView.setUint32(off + 8, 0, true);
      }
    }
    expect(() =>
      parseHeightmapBuffer(zeroRowsTiff, {
        targetWidthMm: 50,
        targetHeightMm: 50,
        reliefDepthMm: 5,
      })
    ).toThrow(/RowsPerStrip/i);
  });
});
