/**
 * Pure TypeScript, zero-dependency binary decompressors for PNG and TIFF heightmaps:
 * - RFC 1950 / 1951 zlib & raw DEFLATE (`inflateZlib`, `inflateRaw`)
 * - TIFF 6.0 MSB-first LZW (`decodeTiffLzw`)
 * - TIFF PackBits RLE (`decodePackBits`)
 *
 * Runs cleanly in Node.js (Vitest) and browser Web Workers with zero DOM imports.
 */

const MAX_BITS = 15;

/**
 * Default hard ceiling (in bytes) on decompressed output produced by `inflateRaw`,
 * `inflateZlib`, `decodePackBits`, and `decodeTiffLzw` (`128 MiB`). Prevents crafted
 * zip-bomb PNG/TIFF streams from exhausting Web Worker memory.
 */
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024;

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
  131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
  2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12,
  13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  counts: Int32Array;
  symbols: Int32Array;
}

function buildHuffmanTable(lengths: Uint8Array, offset: number, count: number): HuffmanTable {
  const counts = new Int32Array(MAX_BITS + 1);
  for (let i = 0; i < count; i++) {
    const len = lengths[offset + i];
    if (len > MAX_BITS) {
      throw new Error(`Invalid Huffman code length: ${len}`);
    }
    counts[len]++;
  }

  const offsets = new Int32Array(MAX_BITS + 1);
  let total = 0;
  for (let bits = 1; bits <= MAX_BITS; bits++) {
    offsets[bits] = total;
    total += counts[bits];
  }

  const symbols = new Int32Array(total);
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[offset + sym];
    if (len !== 0) {
      symbols[offsets[len]++] = sym;
    }
  }

  return { counts, symbols };
}

class GrowableBuffer {
  buf: Uint8Array;
  len = 0;
  readonly maxBytes: number;

  constructor(initialCapacity = 65536, maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES) {
    this.maxBytes =
      Number.isFinite(maxBytes) && maxBytes >= 1
        ? Math.floor(maxBytes)
        : DEFAULT_MAX_DECOMPRESSED_BYTES;
    const cap = Math.min(this.maxBytes, Math.max(256, Math.floor(initialCapacity) || 256));
    this.buf = new Uint8Array(cap);
  }

  private ensure(extra: number): void {
    if (!Number.isFinite(extra) || extra < 0) {
      throw new Error('Invalid decompression buffer expansion size.');
    }
    const needed = this.len + extra;
    if (needed > this.maxBytes) {
      throw new Error(
        `Decompressed stream exceeds maximum allowed size (${this.maxBytes} bytes).`
      );
    }
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < needed && nextCap < this.maxBytes) nextCap *= 2;
    if (nextCap > this.maxBytes || nextCap < needed) nextCap = Math.min(this.maxBytes, needed);
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  pushByte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b;
  }

  pushBytes(src: Uint8Array, offset: number, count: number): void {
    this.ensure(count);
    this.buf.set(src.subarray(offset, offset + count), this.len);
    this.len += count;
  }

  copyBack(distance: number, length: number): void {
    if (distance <= 0 || distance > this.len) {
      throw new Error(`DEFLATE back-reference out of bounds (dist=${distance}, len=${this.len})`);
    }
    this.ensure(length);
    let srcPos = this.len - distance;
    let dstPos = this.len;
    for (let i = 0; i < length; i++) {
      this.buf[dstPos++] = this.buf[srcPos++];
    }
    this.len = dstPos;
  }

  toUint8Array(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

class LsbBitReader {
  bytePos = 0;
  private bitBuf = 0;
  private bitCount = 0;

  constructor(
    private readonly src: Uint8Array,
    startOffset = 0
  ) {
    this.bytePos = startOffset;
  }

  readBits(n: number): number {
    while (this.bitCount < n) {
      if (this.bytePos >= this.src.length) {
        throw new Error('Unexpected end of DEFLATE stream.');
      }
      this.bitBuf |= this.src[this.bytePos++] << this.bitCount;
      this.bitCount += 8;
    }
    const val = this.bitBuf & ((1 << n) - 1);
    this.bitBuf >>>= n;
    this.bitCount -= n;
    return val;
  }

  alignToByte(): void {
    this.bitBuf = 0;
    this.bitCount = 0;
  }

  readUint16LE(): number {
    if (this.bytePos + 2 > this.src.length) {
      throw new Error('Unexpected end of stored DEFLATE block.');
    }
    const lo = this.src[this.bytePos++];
    const hi = this.src[this.bytePos++];
    return lo | (hi << 8);
  }

  readBytes(n: number): Uint8Array {
    if (this.bytePos + n > this.src.length) {
      throw new Error('Unexpected end of stored DEFLATE data.');
    }
    const slice = this.src.subarray(this.bytePos, this.bytePos + n);
    this.bytePos += n;
    return slice;
  }

  decodeSymbol(table: HuffmanTable): number {
    let code = 0;
    let first = 0;
    let index = 0;

    for (let len = 1; len <= MAX_BITS; len++) {
      code |= this.readBits(1);
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }

    throw new Error('Invalid Huffman code in DEFLATE stream.');
  }
}

let cachedFixedLitTable: HuffmanTable | null = null;
let cachedFixedDistTable: HuffmanTable | null = null;

function getFixedTables(): { lit: HuffmanTable; dist: HuffmanTable } {
  if (!cachedFixedLitTable || !cachedFixedDistTable) {
    const litLens = new Uint8Array(288);
    for (let i = 0; i <= 143; i++) litLens[i] = 8;
    for (let i = 144; i <= 255; i++) litLens[i] = 9;
    for (let i = 256; i <= 279; i++) litLens[i] = 7;
    for (let i = 280; i <= 287; i++) litLens[i] = 8;

    const distLens = new Uint8Array(32);
    distLens.fill(5);

    cachedFixedLitTable = buildHuffmanTable(litLens, 0, 288);
    cachedFixedDistTable = buildHuffmanTable(distLens, 0, 32);
  }
  return { lit: cachedFixedLitTable, dist: cachedFixedDistTable };
}

/**
 * Inflates a raw RFC 1951 DEFLATE byte stream with an explicit upper output bound.
 * @param src Compressed source bytes.
 * @param startOffset Byte offset into `src` where raw DEFLATE begins (default `0`).
 * @param expectedSizeHint Hint for initial buffer allocation in bytes (default `65536`).
 * @param maxOutputBytes Maximum allowed inflated output size in bytes (default `128 MiB`).
 * @returns Decompressed `Uint8Array`.
 */
export function inflateRaw(
  src: Uint8Array,
  startOffset = 0,
  expectedSizeHint = 65536,
  maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES
): Uint8Array {
  const reader = new LsbBitReader(src, startOffset);
  const out = new GrowableBuffer(expectedSizeHint, maxOutputBytes);

  let isFinal = 0;
  while (!isFinal) {
    isFinal = reader.readBits(1);
    const btype = reader.readBits(2);

    if (btype === 0) {
      // Uncompressed stored block
      reader.alignToByte();
      const len = reader.readUint16LE();
      const nlen = reader.readUint16LE();
      if (((len ^ 0xffff) & 0xffff) !== nlen) {
        throw new Error('Corrupted stored DEFLATE block length check.');
      }
      const chunk = reader.readBytes(len);
      out.pushBytes(chunk, 0, len);
      continue;
    }

    let litTable: HuffmanTable;
    let distTable: HuffmanTable;

    if (btype === 1) {
      const fixed = getFixedTables();
      litTable = fixed.lit;
      distTable = fixed.dist;
    } else if (btype === 2) {
      // Dynamic Huffman block
      const hlit = reader.readBits(5) + 257;
      const hdist = reader.readBits(5) + 1;
      const hclen = reader.readBits(4) + 4;

      const clLens = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) {
        clLens[CL_ORDER[i]] = reader.readBits(3);
      }
      const clTable = buildHuffmanTable(clLens, 0, 19);

      const totalCodes = hlit + hdist;
      const codeLens = new Uint8Array(totalCodes);
      let idx = 0;

      while (idx < totalCodes) {
        const sym = reader.decodeSymbol(clTable);
        if (sym < 16) {
          codeLens[idx++] = sym;
        } else if (sym === 16) {
          if (idx === 0) throw new Error('Invalid DEFLATE repeat-previous code.');
          const prev = codeLens[idx - 1];
          const repeat = reader.readBits(2) + 3;
          for (let r = 0; r < repeat && idx < totalCodes; r++) {
            codeLens[idx++] = prev;
          }
        } else if (sym === 17) {
          const repeat = reader.readBits(3) + 3;
          for (let r = 0; r < repeat && idx < totalCodes; r++) {
            codeLens[idx++] = 0;
          }
        } else if (sym === 18) {
          const repeat = reader.readBits(7) + 11;
          for (let r = 0; r < repeat && idx < totalCodes; r++) {
            codeLens[idx++] = 0;
          }
        } else {
          throw new Error(`Invalid code-length symbol: ${sym}`);
        }
      }

      litTable = buildHuffmanTable(codeLens, 0, hlit);
      distTable = buildHuffmanTable(codeLens, hlit, hdist);
    } else {
      throw new Error(`Unsupported DEFLATE block type: ${btype}`);
    }

    // Decode compressed symbols
    for (;;) {
      const sym = reader.decodeSymbol(litTable);
      if (sym < 256) {
        out.pushByte(sym);
      } else if (sym === 256) {
        break;
      } else {
        const lenIdx = sym - 257;
        if (lenIdx < 0 || lenIdx >= LEN_BASE.length) {
          throw new Error(`Invalid DEFLATE length symbol: ${sym}`);
        }
        const length = LEN_BASE[lenIdx] + (LEN_EXTRA[lenIdx] ? reader.readBits(LEN_EXTRA[lenIdx]) : 0);
        const distSym = reader.decodeSymbol(distTable);
        if (distSym < 0 || distSym >= DIST_BASE.length) {
          throw new Error(`Invalid DEFLATE distance symbol: ${distSym}`);
        }
        const distance =
          DIST_BASE[distSym] + (DIST_EXTRA[distSym] ? reader.readBits(DIST_EXTRA[distSym]) : 0);
        out.copyBack(distance, length);
      }
    }
  }

  return out.toUint8Array();
}

/**
 * Inflates an RFC 1950 zlib-wrapped DEFLATE stream (used by PNG `IDAT` and TIFF Deflate)
 * with an explicit upper output bound to prevent zip-bomb OOM crashes.
 * @param src Compressed zlib stream bytes.
 * @param expectedSizeHint Hint for initial buffer allocation in bytes (default `65536`).
 * @param maxOutputBytes Maximum allowed inflated output size in bytes (default `128 MiB`).
 * @returns Decompressed `Uint8Array`.
 */
export function inflateZlib(
  src: Uint8Array,
  expectedSizeHint = 65536,
  maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES
): Uint8Array {
  if (src.length < 6) {
    throw new Error('Zlib stream too short.');
  }
  const cmf = src[0];
  const flg = src[1];
  if ((cmf & 0x0f) !== 8) {
    throw new Error(`Unsupported zlib compression method: ${cmf & 0x0f}`);
  }
  if (((cmf << 8) | flg) % 31 !== 0) {
    throw new Error('Invalid zlib header checksum.');
  }
  const hasDict = (flg & 0x20) !== 0;
  const startOffset = hasDict ? 6 : 2;
  return inflateRaw(src, startOffset, expectedSizeHint, maxOutputBytes);
}

/**
 * Decodes a TIFF 6.0 PackBits RLE compressed strip/tile with a strict upper output bound.
 * @param src PackBits-compressed strip/tile bytes.
 * @param expectedBytes Optional expected decompressed byte count for this strip/tile.
 * @param maxOutputBytes Maximum allowed decompressed size in bytes (default `128 MiB`).
 * @returns Decompressed `Uint8Array`.
 */
export function decodePackBits(
  src: Uint8Array,
  expectedBytes?: number,
  maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES
): Uint8Array {
  const safeMax =
    Number.isFinite(maxOutputBytes) && maxOutputBytes >= 1
      ? Math.floor(maxOutputBytes)
      : DEFAULT_MAX_DECOMPRESSED_BYTES;
  if (expectedBytes !== undefined && expectedBytes > safeMax) {
    throw new Error(
      `PackBits expected output (${expectedBytes} bytes) exceeds maximum allowed size (${safeMax} bytes).`
    );
  }
  const out = new GrowableBuffer(expectedBytes ?? src.length * 2, safeMax);
  let i = 0;
  while (i < src.length) {
    const header = src[i++];
    if (header <= 127) {
      const count = header + 1;
      const avail = Math.min(count, src.length - i);
      const take = expectedBytes ? Math.min(avail, Math.max(0, expectedBytes - out.len)) : avail;
      if (take > 0) out.pushBytes(src, i, take);
      i += avail;
    } else if (header >= 129) {
      // Signed int8 n in [-127, -1] => repeat next byte (257 - header) times
      if (i >= src.length) break;
      const count = 257 - header;
      const val = src[i++];
      const take = expectedBytes ? Math.min(count, Math.max(0, expectedBytes - out.len)) : count;
      for (let k = 0; k < take; k++) {
        out.pushByte(val);
      }
    }
    // header === 128 (-128) is a no-op
    if (expectedBytes && out.len >= expectedBytes) break;
  }
  return expectedBytes && out.len > expectedBytes
    ? out.toUint8Array().subarray(0, expectedBytes)
    : out.toUint8Array();
}

/**
 * Decodes a TIFF 6.0 MSB-first LZW compressed strip/tile (ClearCode=256, EOI=257)
 * with a strict upper output bound.
 * @param src LZW-compressed strip/tile bytes.
 * @param expectedBytes Optional expected decompressed byte count for this strip/tile.
 * @param maxOutputBytes Maximum allowed decompressed size in bytes (default `128 MiB`).
 * @returns Decompressed `Uint8Array`.
 */
export function decodeTiffLzw(
  src: Uint8Array,
  expectedBytes?: number,
  maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES
): Uint8Array {
  const CLEAR_CODE = 256;
  const EOI_CODE = 257;
  const MAX_TABLE = 4096;

  const safeMax =
    Number.isFinite(maxOutputBytes) && maxOutputBytes >= 1
      ? Math.floor(maxOutputBytes)
      : DEFAULT_MAX_DECOMPRESSED_BYTES;
  if (expectedBytes !== undefined && expectedBytes > safeMax) {
    throw new Error(
      `TIFF LZW expected output (${expectedBytes} bytes) exceeds maximum allowed size (${safeMax} bytes).`
    );
  }
  const out = new GrowableBuffer(expectedBytes ?? src.length * 2, safeMax);

  // Prefix + suffix table for O(1) entry insertion without allocating thousands of arrays
  const prefix = new Int32Array(MAX_TABLE);
  const suffix = new Uint8Array(MAX_TABLE);
  const stack = new Uint8Array(MAX_TABLE);

  let bitPos = 0;
  const totalBits = src.length * 8;

  const readCode = (bits: number): number => {
    if (bitPos + bits > totalBits) return EOI_CODE;
    let val = 0;
    let remaining = bits;
    while (remaining > 0) {
      const byteIdx = bitPos >> 3;
      const bitOff = bitPos & 7;
      const take = Math.min(remaining, 8 - bitOff);
      const shift = 8 - bitOff - take;
      const mask = (1 << take) - 1;
      val = (val << take) | ((src[byteIdx] >> shift) & mask);
      bitPos += take;
      remaining -= take;
    }
    return val;
  };

  let codeBits = 9;
  let nextCode = 258;
  let oldCode = -1;
  let firstChar = 0;

  const resetTable = () => {
    codeBits = 9;
    nextCode = 258;
    oldCode = -1;
  };

  for (;;) {
    const code = readCode(codeBits);
    if (code === EOI_CODE) break;

    if (code === CLEAR_CODE) {
      resetTable();
      const first = readCode(codeBits);
      if (first === EOI_CODE) break;
      if (first >= 256) continue;
      out.pushByte(first);
      oldCode = first;
      firstChar = first;
      continue;
    }

    if (oldCode === -1) {
      if (code < 256) {
        out.pushByte(code);
        oldCode = code;
        firstChar = code;
      }
      continue;
    }

    let inCode = code;
    let stackLen = 0;

    if (code > nextCode) {
      throw new Error(`Invalid TIFF LZW code ${code} (table size ${nextCode}).`);
    }
    if (code === nextCode) {
      // Special KwKwK case
      stack[stackLen++] = firstChar;
      inCode = oldCode;
    }

    while (inCode >= 256) {
      if (inCode >= MAX_TABLE || stackLen >= MAX_TABLE - 1) {
        throw new Error('Corrupted TIFF LZW table reference.');
      }
      stack[stackLen++] = suffix[inCode];
      inCode = prefix[inCode];
    }

    firstChar = inCode & 0xff;
    stack[stackLen++] = firstChar;

    for (let i = stackLen - 1; i >= 0; i--) {
      if (expectedBytes && out.len >= expectedBytes) break;
      out.pushByte(stack[i]);
    }

    if (nextCode < MAX_TABLE) {
      prefix[nextCode] = oldCode;
      suffix[nextCode] = firstChar;
      nextCode++;
      // TIFF 6.0 early-change width step
      if (nextCode === 511) codeBits = 10;
      else if (nextCode === 1023) codeBits = 11;
      else if (nextCode === 2047) codeBits = 12;
    }

    oldCode = code;
    if (expectedBytes && out.len >= expectedBytes) break;
  }

  return expectedBytes && out.len > expectedBytes
    ? out.toUint8Array().subarray(0, expectedBytes)
    : out.toUint8Array();
}
