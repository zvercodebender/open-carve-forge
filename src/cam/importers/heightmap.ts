import { HeightmapGrid } from '../types';
import {
  decodePackBits,
  decodeTiffLzw,
  DEFAULT_MAX_DECOMPRESSED_BYTES,
  inflateZlib,
} from './inflate';

/** Maximum allowed source heightmap width or height in pixels (`8192 px`). */
export const MAX_HEIGHTMAP_DIMENSION = 8192;

/** Maximum allowed source heightmap total pixel count (`32,000,000` pixels = 128 MB Float32). */
export const MAX_HEIGHTMAP_PIXELS = 32_000_000;

/** Maximum allowed PNG chunks inspected before aborting malformed input. */
export const MAX_PNG_CHUNKS = 65_536;

/** Maximum allowed TIFF IFD entries inspected before aborting malformed input. */
export const MAX_TIFF_IFD_ENTRIES = 1024;

/** Maximum allowed numeric values read from a single TIFF tag entry. */
export const MAX_TIFF_TAG_VALUES = 65_536;

/** Maximum allowed TIFF strips or tiles processed per image. */
export const MAX_TIFF_CHUNKS = 65_536;

function validateHeightmapDimensions(width: number, height: number, formatLabel: string): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`${formatLabel} missing valid image dimensions.`);
  }
  if (width > MAX_HEIGHTMAP_DIMENSION || height > MAX_HEIGHTMAP_DIMENSION) {
    throw new Error(
      `${formatLabel} dimensions (${width}×${height}) exceed maximum allowed ${MAX_HEIGHTMAP_DIMENSION}px per axis.`
    );
  }
  if (width * height > MAX_HEIGHTMAP_PIXELS) {
    throw new Error(
      `${formatLabel} pixel count (${width * height}) exceeds maximum allowed ${MAX_HEIGHTMAP_PIXELS} pixels.`
    );
  }
}

function computePngMaxInflatedBytes(
  width: number,
  height: number,
  channels: number,
  bitDepth: number,
  interlaceMethod: number
): number {
  if (interlaceMethod === 0) {
    const rawStride = Math.ceil((width * channels * bitDepth) / 8);
    return (rawStride + 1) * height;
  }
  if (interlaceMethod === 1) {
    const passStartX = [0, 4, 0, 2, 0, 1, 0];
    const passStartY = [0, 0, 4, 0, 2, 0, 1];
    const passStepX = [8, 8, 4, 4, 2, 2, 1];
    const passStepY = [8, 8, 8, 4, 4, 2, 2];
    let total = 0;
    for (let p = 0; p < 7; p++) {
      const pw = Math.ceil((width - passStartX[p]) / passStepX[p]);
      const ph = Math.ceil((height - passStartY[p]) / passStepY[p]);
      if (pw <= 0 || ph <= 0) continue;
      const passStride = Math.ceil((pw * channels * bitDepth) / 8);
      total += (passStride + 1) * ph;
    }
    return total;
  }
  throw new Error(`Unsupported PNG interlace method: ${interlaceMethod}`);
}

export interface HeightmapLoadOptions {
  targetWidthMm: number;
  targetHeightMm: number;
  reliefDepthMm: number;
  /** Invert Z heights (false: white=high Z=0, black=deep Z=-reliefDepthMm; true: black=high) */
  invert?: boolean;
  /** Stretch observed [min, max] pixel intensities to full [0, 1] relief depth (default false) */
  normalizeRange?: boolean;
  /** Maximum grid resolution along longest axis (default 256) */
  maxResolution?: number;
  /** Target pixel spacing in mm (default 0.4) */
  pixelSizeMm?: number;
}

export interface DecodedHeightmapResult {
  grid: HeightmapGrid;
  format: 'png' | 'tiff';
  sourceWidth: number;
  sourceHeight: number;
  bitDepth: number;
  channels: number;
  /** Minimum normalized height in [0, 1] observed before optional range normalization */
  sourceMin: number;
  /** Maximum normalized height in [0, 1] observed before optional range normalization */
  sourceMax: number;
}

interface RawDecodedImage {
  format: 'png' | 'tiff';
  width: number;
  height: number;
  bitDepth: number;
  channels: number;
  /** Row-major top-to-bottom height values (typically in [0, 1]; float TIFFs may span arbitrary range) */
  values: Float32Array;
  isUnboundedFloat?: boolean;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

function isTiffSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const isLE = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return isLE || isBE;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngScanline(
  filterType: number,
  raw: Uint8Array,
  rawOffset: number,
  prev: Uint8Array | null,
  out: Uint8Array,
  outOffset: number,
  stride: number,
  bpp: number
): void {
  switch (filterType) {
    case 0: // None
      out.set(raw.subarray(rawOffset, rawOffset + stride), outOffset);
      break;
    case 1: // Sub
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? out[outOffset + i - bpp] : 0;
        out[outOffset + i] = (raw[rawOffset + i] + left) & 0xff;
      }
      break;
    case 2: // Up
      for (let i = 0; i < stride; i++) {
        const up = prev ? prev[i] : 0;
        out[outOffset + i] = (raw[rawOffset + i] + up) & 0xff;
      }
      break;
    case 3: // Average
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? out[outOffset + i - bpp] : 0;
        const up = prev ? prev[i] : 0;
        out[outOffset + i] = (raw[rawOffset + i] + ((left + up) >> 1)) & 0xff;
      }
      break;
    case 4: // Paeth
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? out[outOffset + i - bpp] : 0;
        const up = prev ? prev[i] : 0;
        const upLeft = prev && i >= bpp ? prev[i - bpp] : 0;
        out[outOffset + i] = (raw[rawOffset + i] + paethPredictor(left, up, upLeft)) & 0xff;
      }
      break;
    default:
      throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
  }
}

function channelsForPngColorType(colorType: number): number {
  switch (colorType) {
    case 0: // Grayscale
      return 1;
    case 2: // Truecolor RGB
      return 3;
    case 3: // Indexed palette
      return 1;
    case 4: // Grayscale + Alpha
      return 2;
    case 6: // RGBA
      return 4;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function decodePngScanlinePixels(
  rowBytes: Uint8Array,
  rowOffset: number,
  rowWidth: number,
  bitDepth: number,
  colorType: number,
  palette: Uint8Array | null,
  dest: Float32Array,
  destOffset: number,
  xStep = 1
): void {
  if (bitDepth === 16) {
    if (colorType === 0) {
      // Pure 16-bit grayscale (big-endian)
      for (let x = 0; x < rowWidth; x++) {
        const off = rowOffset + x * 2;
        const v16 = (rowBytes[off] << 8) | rowBytes[off + 1];
        dest[destOffset + x * xStep] = v16 / 65535;
      }
      return;
    }
    if (colorType === 4) {
      // 16-bit grayscale + 16-bit alpha
      for (let x = 0; x < rowWidth; x++) {
        const off = rowOffset + x * 4;
        const g16 = ((rowBytes[off] << 8) | rowBytes[off + 1]) / 65535;
        const a16 = ((rowBytes[off + 2] << 8) | rowBytes[off + 3]) / 65535;
        dest[destOffset + x * xStep] = g16 * a16;
      }
      return;
    }
    if (colorType === 2 || colorType === 6) {
      const ch = colorType === 2 ? 3 : 4;
      const stride = ch * 2;
      for (let x = 0; x < rowWidth; x++) {
        const off = rowOffset + x * stride;
        const r = ((rowBytes[off] << 8) | rowBytes[off + 1]) / 65535;
        const g = ((rowBytes[off + 2] << 8) | rowBytes[off + 3]) / 65535;
        const b = ((rowBytes[off + 4] << 8) | rowBytes[off + 5]) / 65535;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (ch === 4) {
          const a = ((rowBytes[off + 6] << 8) | rowBytes[off + 7]) / 65535;
          dest[destOffset + x * xStep] = lum * a;
        } else {
          dest[destOffset + x * xStep] = lum;
        }
      }
      return;
    }
  }

  if (bitDepth === 8) {
    if (colorType === 0) {
      for (let x = 0; x < rowWidth; x++) {
        dest[destOffset + x * xStep] = rowBytes[rowOffset + x] / 255;
      }
      return;
    }
    if (colorType === 3) {
      for (let x = 0; x < rowWidth; x++) {
        const idx = rowBytes[rowOffset + x];
        if (palette && idx * 3 + 2 < palette.length) {
          const r = palette[idx * 3] / 255;
          const g = palette[idx * 3 + 1] / 255;
          const b = palette[idx * 3 + 2] / 255;
          dest[destOffset + x * xStep] = 0.299 * r + 0.587 * g + 0.114 * b;
        } else {
          dest[destOffset + x * xStep] = idx / 255;
        }
      }
      return;
    }
    if (colorType === 4) {
      for (let x = 0; x < rowWidth; x++) {
        const off = rowOffset + x * 2;
        dest[destOffset + x * xStep] = (rowBytes[off] / 255) * (rowBytes[off + 1] / 255);
      }
      return;
    }
    if (colorType === 2 || colorType === 6) {
      const ch = colorType === 2 ? 3 : 4;
      for (let x = 0; x < rowWidth; x++) {
        const off = rowOffset + x * ch;
        const r = rowBytes[off] / 255;
        const g = rowBytes[off + 1] / 255;
        const b = rowBytes[off + 2] / 255;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        dest[destOffset + x * xStep] = ch === 4 ? lum * (rowBytes[off + 3] / 255) : lum;
      }
      return;
    }
  }

  // Sub-byte packed grayscale / indexed (1, 2, or 4 bits per pixel)
  if (bitDepth === 1 || bitDepth === 2 || bitDepth === 4) {
    const maxVal = (1 << bitDepth) - 1;
    const pixelsPerByte = 8 / bitDepth;
    for (let x = 0; x < rowWidth; x++) {
      const byteVal = rowBytes[rowOffset + Math.floor(x / pixelsPerByte)];
      const shift = 8 - bitDepth * ((x % pixelsPerByte) + 1);
      const sample = (byteVal >> shift) & maxVal;
      if (colorType === 3 && palette && sample * 3 + 2 < palette.length) {
        const r = palette[sample * 3] / 255;
        const g = palette[sample * 3 + 1] / 255;
        const b = palette[sample * 3 + 2] / 255;
        dest[destOffset + x * xStep] = 0.299 * r + 0.587 * g + 0.114 * b;
      } else {
        dest[destOffset + x * xStep] = sample / maxVal;
      }
    }
    return;
  }

  throw new Error(`Unsupported PNG bitDepth=${bitDepth} colorType=${colorType}`);
}

/**
 * Direct binary PNG decoder preserving full 16-bit grayscale/RGB precision (65,536 levels).
 */
export function decodePngHeightmapRaw(buffer: ArrayBuffer): RawDecodedImage {
  const bytes = new Uint8Array(buffer);
  if (!isPngSignature(bytes)) {
    throw new Error('Invalid PNG file signature.');
  }
  const view = new DataView(buffer);

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  let palette: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdatLen = 0;

  let pos = 8;
  let chunkCount = 0;
  while (pos + 12 <= bytes.length) {
    if (++chunkCount > MAX_PNG_CHUNKS) {
      throw new Error(`PNG exceeds maximum allowed chunk count (${MAX_PNG_CHUNKS}).`);
    }
    const length = view.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7]
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (length > bytes.length || dataEnd + 4 > bytes.length) break;

    if (type === 'IHDR') {
      if (length < 13) {
        throw new Error('Invalid PNG IHDR chunk length.');
      }
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filterMethod = bytes[dataStart + 11];
      interlaceMethod = bytes[dataStart + 12];
      if (compression !== 0 || filterMethod !== 0) {
        throw new Error('Unsupported PNG compression or filter method.');
      }
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
      totalIdatLen += length;
    } else if (type === 'IEND') {
      break;
    }

    pos = dataEnd + 4; // skip CRC32
  }

  validateHeightmapDimensions(width, height, 'PNG');
  if (totalIdatLen === 0) {
    throw new Error('PNG missing valid IHDR or IDAT data.');
  }

  const channels = channelsForPngColorType(colorType);
  const maxInflatedBytes = computePngMaxInflatedBytes(
    width,
    height,
    channels,
    bitDepth,
    interlaceMethod
  );
  if (maxInflatedBytes > DEFAULT_MAX_DECOMPRESSED_BYTES) {
    throw new Error(
      `PNG decompressed image (${maxInflatedBytes} bytes) exceeds maximum allowed size (${DEFAULT_MAX_DECOMPRESSED_BYTES} bytes).`
    );
  }

  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const packedIdat = new Uint8Array(totalIdatLen);
  let idatOff = 0;
  for (const chunk of idatChunks) {
    packedIdat.set(chunk, idatOff);
    idatOff += chunk.length;
  }

  const rawStride = Math.ceil((width * channels * bitDepth) / 8);
  const inflated = inflateZlib(packedIdat, maxInflatedBytes, maxInflatedBytes);
  const values = new Float32Array(width * height);

  if (interlaceMethod === 0) {
    const curRow = new Uint8Array(rawStride);
    let prevRow: Uint8Array | null = null;
    let inPos = 0;

    for (let y = 0; y < height; y++) {
      if (inPos + 1 + rawStride > inflated.length) break;
      const filterType = inflated[inPos++];
      const nextRow = new Uint8Array(rawStride);
      unfilterPngScanline(
        filterType,
        inflated,
        inPos,
        prevRow,
        nextRow,
        0,
        rawStride,
        bpp
      );
      inPos += rawStride;
      decodePngScanlinePixels(
        nextRow,
        0,
        width,
        bitDepth,
        colorType,
        palette,
        values,
        y * width,
        1
      );
      curRow.set(nextRow);
      prevRow = curRow;
    }
  } else if (interlaceMethod === 1) {
    // Adam7 interlacing
    const passStartX = [0, 4, 0, 2, 0, 1, 0];
    const passStartY = [0, 0, 4, 0, 2, 0, 1];
    const passStepX = [8, 8, 4, 4, 2, 2, 1];
    const passStepY = [8, 8, 8, 4, 4, 2, 2];
    let inPos = 0;

    for (let p = 0; p < 7; p++) {
      const pw = Math.ceil((width - passStartX[p]) / passStepX[p]);
      const ph = Math.ceil((height - passStartY[p]) / passStepY[p]);
      if (pw <= 0 || ph <= 0) continue;

      const passStride = Math.ceil((pw * channels * bitDepth) / 8);
      let prevRow: Uint8Array | null = null;

      for (let py = 0; py < ph; py++) {
        if (inPos + 1 + passStride > inflated.length) break;
        const filterType = inflated[inPos++];
        const row = new Uint8Array(passStride);
        unfilterPngScanline(
          filterType,
          inflated,
          inPos,
          prevRow,
          row,
          0,
          passStride,
          bpp
        );
        inPos += passStride;

        const targetY = passStartY[p] + py * passStepY[p];
        decodePngScanlinePixels(
          row,
          0,
          pw,
          bitDepth,
          colorType,
          palette,
          values,
          targetY * width + passStartX[p],
          passStepX[p]
        );
        prevRow = row;
      }
    }
  } else {
    throw new Error(`Unsupported PNG interlace method: ${interlaceMethod}`);
  }

  return {
    format: 'png',
    width,
    height,
    bitDepth,
    channels,
    values,
  };
}

const TIFF_TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8, // DOUBLE
};

function readTiffTagValues(
  view: DataView,
  entryOffset: number,
  littleEndian: boolean
): number[] {
  const type = view.getUint16(entryOffset + 2, littleEndian);
  const count = view.getUint32(entryOffset + 4, littleEndian);
  if (count > MAX_TIFF_TAG_VALUES) {
    throw new Error(
      `TIFF tag value count (${count}) exceeds maximum allowed limit (${MAX_TIFF_TAG_VALUES}).`
    );
  }
  const elemSize = TIFF_TYPE_SIZES[type] ?? 1;
  const totalBytes = count * elemSize;
  const dataOffset =
    totalBytes <= 4 ? entryOffset + 8 : view.getUint32(entryOffset + 8, littleEndian);
  if (totalBytes > 4 && dataOffset >= view.byteLength) {
    return [];
  }

  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const off = dataOffset + i * elemSize;
    if (off + elemSize > view.byteLength) break;
    switch (type) {
      case 1:
      case 7:
        values.push(view.getUint8(off));
        break;
      case 3:
        values.push(view.getUint16(off, littleEndian));
        break;
      case 4:
        values.push(view.getUint32(off, littleEndian));
        break;
      case 6:
        values.push(view.getInt8(off));
        break;
      case 8:
        values.push(view.getInt16(off, littleEndian));
        break;
      case 9:
        values.push(view.getInt32(off, littleEndian));
        break;
      case 11:
        values.push(view.getFloat32(off, littleEndian));
        break;
      case 12:
        values.push(view.getFloat64(off, littleEndian));
        break;
      default:
        values.push(view.getUint8(off));
        break;
    }
  }
  return values;
}

function undoTiffHorizontalPredictor(
  bytes: Uint8Array,
  rowWidth: number,
  rowCount: number,
  samplesPerPixel: number,
  bitsPerSample: number,
  littleEndian: boolean
): void {
  const bytesPerSample = bitsPerSample / 8;
  const rowBytes = rowWidth * samplesPerPixel * bytesPerSample;

  if (bitsPerSample === 8) {
    for (let r = 0; r < rowCount; r++) {
      const base = r * rowBytes;
      for (let i = samplesPerPixel; i < rowBytes && base + i < bytes.length; i++) {
        bytes[base + i] = (bytes[base + i] + bytes[base + i - samplesPerPixel]) & 0xff;
      }
    }
    return;
  }

  if (bitsPerSample === 16) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let r = 0; r < rowCount; r++) {
      const base = r * rowBytes;
      for (let x = 1; x < rowWidth; x++) {
        for (let s = 0; s < samplesPerPixel; s++) {
          const curOff = base + (x * samplesPerPixel + s) * 2;
          const prevOff = base + ((x - 1) * samplesPerPixel + s) * 2;
          if (curOff + 2 > bytes.length) break;
          const cur = view.getUint16(curOff, littleEndian);
          const prev = view.getUint16(prevOff, littleEndian);
          view.setUint16(curOff, (cur + prev) & 0xffff, littleEndian);
        }
      }
    }
    return;
  }

  if (bitsPerSample === 32) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let r = 0; r < rowCount; r++) {
      const base = r * rowBytes;
      for (let x = 1; x < rowWidth; x++) {
        for (let s = 0; s < samplesPerPixel; s++) {
          const curOff = base + (x * samplesPerPixel + s) * 4;
          const prevOff = base + ((x - 1) * samplesPerPixel + s) * 4;
          if (curOff + 4 > bytes.length) break;
          const cur = view.getUint32(curOff, littleEndian);
          const prev = view.getUint32(prevOff, littleEndian);
          view.setUint32(curOff, (cur + prev) >>> 0, littleEndian);
        }
      }
    }
  }
}

function decompressTiffChunk(
  raw: Uint8Array,
  compression: number,
  expectedBytes: number
): Uint8Array {
  if (!Number.isFinite(expectedBytes) || expectedBytes < 0 || expectedBytes > DEFAULT_MAX_DECOMPRESSED_BYTES) {
    throw new Error(
      `TIFF strip/tile expected size (${expectedBytes} bytes) exceeds maximum allowed limit (${DEFAULT_MAX_DECOMPRESSED_BYTES} bytes).`
    );
  }
  switch (compression) {
    case 1: // Uncompressed
      return raw.subarray(0, Math.min(raw.length, expectedBytes)).slice();
    case 5: // LZW
      return decodeTiffLzw(raw, expectedBytes, expectedBytes);
    case 8: // Adobe Deflate
    case 32946: // Legacy Deflate
      return inflateZlib(raw, expectedBytes, expectedBytes);
    case 32773: // PackBits
      return decodePackBits(raw, expectedBytes, expectedBytes);
    default:
      throw new Error(
        `Unsupported TIFF compression mode (${compression}). Supported: Uncompressed, LZW, Deflate, PackBits.`
      );
  }
}

function readTiffSample(
  view: DataView,
  byteOffset: number,
  bitsPerSample: number,
  sampleFormat: number,
  littleEndian: boolean
): number {
  if (bitsPerSample === 16) {
    if (byteOffset + 2 > view.byteLength) return 0;
    if (sampleFormat === 2) {
      // Signed 16-bit int -> map [-32768, 32767] to [0, 1]
      return (view.getInt16(byteOffset, littleEndian) + 32768) / 65535;
    }
    return view.getUint16(byteOffset, littleEndian) / 65535;
  }
  if (bitsPerSample === 8) {
    if (byteOffset + 1 > view.byteLength) return 0;
    if (sampleFormat === 2) {
      return (view.getInt8(byteOffset) + 128) / 255;
    }
    return view.getUint8(byteOffset) / 255;
  }
  if (bitsPerSample === 32) {
    if (byteOffset + 4 > view.byteLength) return 0;
    if (sampleFormat === 3) {
      const f = view.getFloat32(byteOffset, littleEndian);
      return Number.isFinite(f) ? f : 0;
    }
    if (sampleFormat === 2) {
      return (view.getInt32(byteOffset, littleEndian) + 2147483648) / 4294967295;
    }
    return view.getUint32(byteOffset, littleEndian) / 4294967295;
  }
  throw new Error(`Unsupported TIFF BitsPerSample: ${bitsPerSample}`);
}

/**
 * Direct binary TIFF 6.0 decoder supporting 8-bit, 16-bit, and 32-bit float grayscale/RGB
 * heightmaps (Uncompressed, LZW, Deflate, PackBits; strips & tiles; LE & BE; horizontal predictor).
 */
export function decodeTiffHeightmapRaw(buffer: ArrayBuffer): RawDecodedImage {
  const bytes = new Uint8Array(buffer);
  if (!isTiffSignature(bytes)) {
    throw new Error('Invalid TIFF file header.');
  }

  const littleEndian = bytes[0] === 0x49;
  const view = new DataView(buffer);
  const ifdOffset = view.getUint32(4, littleEndian);
  if (ifdOffset < 8 || ifdOffset + 2 > bytes.length) {
    throw new Error('Invalid TIFF IFD offset.');
  }

  const entryCount = view.getUint16(ifdOffset, littleEndian);
  if (entryCount > MAX_TIFF_IFD_ENTRIES) {
    throw new Error(
      `TIFF IFD entry count (${entryCount}) exceeds maximum allowed limit (${MAX_TIFF_IFD_ENTRIES}).`
    );
  }
  const tags = new Map<number, number[]>();

  for (let i = 0; i < entryCount; i++) {
    const entryOff = ifdOffset + 2 + i * 12;
    if (entryOff + 12 > bytes.length) break;
    const tagId = view.getUint16(entryOff, littleEndian);
    tags.set(tagId, readTiffTagValues(view, entryOff, littleEndian));
  }

  const width = tags.get(256)?.[0] ?? 0;
  const height = tags.get(257)?.[0] ?? 0;
  const bpsArr = tags.get(258) ?? [8];
  const bitDepth = bpsArr[0] ?? 8;
  const compression = tags.get(259)?.[0] ?? 1;
  const photometric = tags.get(262)?.[0] ?? 1;
  const samplesPerPixel = tags.get(277)?.[0] ?? bpsArr.length ?? 1;
  const rowsPerStrip = tags.get(278)?.[0] ?? height;
  const planarConfig = tags.get(284)?.[0] ?? 1;
  const predictor = tags.get(317)?.[0] ?? 1;
  const sampleFormat = tags.get(339)?.[0] ?? 1;

  validateHeightmapDimensions(width, height, 'TIFF');
  if (bitDepth !== 8 && bitDepth !== 16 && bitDepth !== 32) {
    throw new Error(`Unsupported TIFF bit depth: ${bitDepth}-bit (expected 8, 16, or 32).`);
  }
  if (!Number.isInteger(samplesPerPixel) || samplesPerPixel < 1 || samplesPerPixel > 16) {
    throw new Error(`Unsupported TIFF SamplesPerPixel: ${samplesPerPixel}.`);
  }

  const bytesPerSample = bitDepth / 8;
  const values = new Float32Array(width * height);
  const isWhiteIsZero = photometric === 0;
  const isFloat32 = bitDepth === 32 && sampleFormat === 3;

  const extractPixelHeight = (
    chunkView: DataView,
    pixelByteOff: number,
    activeSamples: number
  ): number => {
    if (activeSamples >= 3) {
      const r = readTiffSample(chunkView, pixelByteOff, bitDepth, sampleFormat, littleEndian);
      const g = readTiffSample(
        chunkView,
        pixelByteOff + bytesPerSample,
        bitDepth,
        sampleFormat,
        littleEndian
      );
      const b = readTiffSample(
        chunkView,
        pixelByteOff + bytesPerSample * 2,
        bitDepth,
        sampleFormat,
        littleEndian
      );
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      return isWhiteIsZero && !isFloat32 ? 1 - lum : lum;
    }
    const v = readTiffSample(chunkView, pixelByteOff, bitDepth, sampleFormat, littleEndian);
    return isWhiteIsZero && !isFloat32 ? 1 - v : v;
  };

  const tileOffsets = tags.get(324);
  const tileByteCounts = tags.get(325);

  if (tileOffsets && tileByteCounts && tileOffsets.length > 0) {
    // Tiled TIFF layout
    const tileWidth = tags.get(322)?.[0] ?? width;
    const tileLength = tags.get(323)?.[0] ?? height;
    if (
      !Number.isInteger(tileWidth) ||
      !Number.isInteger(tileLength) ||
      tileWidth < 1 ||
      tileLength < 1 ||
      tileWidth > MAX_HEIGHTMAP_DIMENSION ||
      tileLength > MAX_HEIGHTMAP_DIMENSION
    ) {
      throw new Error(`Invalid TIFF tile dimensions: ${tileWidth}×${tileLength}.`);
    }
    const tilesAcross = Math.ceil(width / tileWidth);
    const tilesDown = Math.ceil(height / tileLength);
    if (tilesAcross * tilesDown > MAX_TIFF_CHUNKS) {
      throw new Error(
        `TIFF tile count (${tilesAcross * tilesDown}) exceeds maximum allowed limit (${MAX_TIFF_CHUNKS}).`
      );
    }
    const activeSamples = planarConfig === 2 ? 1 : samplesPerPixel;
    const tileExpected = tileWidth * tileLength * activeSamples * bytesPerSample;

    for (let ty = 0; ty < tilesDown; ty++) {
      for (let tx = 0; tx < tilesAcross; tx++) {
        const tileIdx = ty * tilesAcross + tx;
        if (tileIdx >= tileOffsets.length) break;
        const off = tileOffsets[tileIdx];
        const count = tileByteCounts[tileIdx] ?? tileExpected;
        if (off < 0 || off >= bytes.length || count < 0) continue;
        const rawSlice = bytes.subarray(off, Math.min(bytes.length, off + count));
        const decoded = decompressTiffChunk(rawSlice, compression, tileExpected);
        if (predictor === 2) {
          undoTiffHorizontalPredictor(
            decoded,
            tileWidth,
            tileLength,
            activeSamples,
            bitDepth,
            littleEndian
          );
        }
        const chunkView = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        const pixelStride = activeSamples * bytesPerSample;

        for (let ly = 0; ly < tileLength; ly++) {
          const gy = ty * tileLength + ly;
          if (gy >= height) break;
          for (let lx = 0; lx < tileWidth; lx++) {
            const gx = tx * tileWidth + lx;
            if (gx >= width) break;
            const pOff = (ly * tileWidth + lx) * pixelStride;
            values[gy * width + gx] = extractPixelHeight(chunkView, pOff, activeSamples);
          }
        }
      }
    }
  } else {
    // Standard strip-based TIFF layout
    const stripOffsets = tags.get(273) ?? [];
    const stripByteCounts = tags.get(279) ?? [];
    if (stripOffsets.length === 0) {
      throw new Error('TIFF missing StripOffsets / TileOffsets.');
    }

    if (!Number.isInteger(rowsPerStrip) || rowsPerStrip < 1) {
      throw new Error(`Invalid TIFF RowsPerStrip: ${rowsPerStrip}.`);
    }
    const stripsPerPlane = Math.ceil(height / rowsPerStrip);
    if (stripsPerPlane > MAX_TIFF_CHUNKS) {
      throw new Error(
        `TIFF strip count (${stripsPerPlane}) exceeds maximum allowed limit (${MAX_TIFF_CHUNKS}).`
      );
    }
    const activeSamples = planarConfig === 2 ? 1 : samplesPerPixel;

    for (let sIdx = 0; sIdx < stripsPerPlane && sIdx < stripOffsets.length; sIdx++) {
      const startRow = sIdx * rowsPerStrip;
      const stripRows = Math.min(rowsPerStrip, height - startRow);
      if (stripRows <= 0) break;

      const expectedBytes = width * stripRows * activeSamples * bytesPerSample;
      const off = stripOffsets[sIdx];
      const count = stripByteCounts[sIdx] ?? expectedBytes;
      if (off < 0 || off >= bytes.length || count < 0) continue;
      const rawSlice = bytes.subarray(off, Math.min(bytes.length, off + count));
      const decoded = decompressTiffChunk(rawSlice, compression, expectedBytes);

      if (predictor === 2) {
        undoTiffHorizontalPredictor(
          decoded,
          width,
          stripRows,
          activeSamples,
          bitDepth,
          littleEndian
        );
      }

      const chunkView = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
      const pixelStride = activeSamples * bytesPerSample;

      for (let r = 0; r < stripRows; r++) {
        const gy = startRow + r;
        const rowBase = r * width * pixelStride;
        for (let x = 0; x < width; x++) {
          values[gy * width + x] = extractPixelHeight(
            chunkView,
            rowBase + x * pixelStride,
            activeSamples
          );
        }
      }
    }
  }

  return {
    format: 'tiff',
    width,
    height,
    bitDepth,
    channels: samplesPerPixel,
    values,
    isUnboundedFloat: isFloat32,
  };
}

/**
 * Resamples a top-to-bottom raw height field into a bottom-to-top CNC Cartesian `Float32Array`
 * (`iy = 0` at `Y = 0` bottom of stock, `iy = dstH - 1` at `Y = maxY` top of stock),
 * using float64 area-averaging when downsampling to preserve full 16-bit smoothness.
 */
function resampleAndFlipY(
  src: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  const dst = new Float32Array(dstW * dstH);

  if (srcW === dstW && srcH === dstH) {
    for (let y = 0; y < dstH; y++) {
      const srcRow = (srcH - 1 - y) * srcW;
      const dstRow = y * dstW;
      dst.set(src.subarray(srcRow, srcRow + srcW), dstRow);
    }
    return dst;
  }

  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const downsampling = scaleX > 1.05 || scaleY > 1.05;

  if (downsampling) {
    for (let dy = 0; dy < dstH; dy++) {
      // Flip Y: dy=0 samples bottom of source image
      const srcY0 = (dstH - 1 - dy) * scaleY;
      const srcY1 = (dstH - dy) * scaleY;
      const iy0 = Math.max(0, Math.floor(srcY0));
      const iy1 = Math.min(srcH - 1, Math.ceil(srcY1) - 1);

      for (let dx = 0; dx < dstW; dx++) {
        const srcX0 = dx * scaleX;
        const srcX1 = (dx + 1) * scaleX;
        const ix0 = Math.max(0, Math.floor(srcX0));
        const ix1 = Math.min(srcW - 1, Math.ceil(srcX1) - 1);

        let sum = 0;
        let weightSum = 0;
        for (let sy = iy0; sy <= iy1; sy++) {
          const wy = Math.min(sy + 1, srcY1) - Math.max(sy, srcY0);
          if (wy <= 0) continue;
          const rowOff = sy * srcW;
          for (let sx = ix0; sx <= ix1; sx++) {
            const wx = Math.min(sx + 1, srcX1) - Math.max(sx, srcX0);
            if (wx <= 0) continue;
            const w = wx * wy;
            sum += src[rowOff + sx] * w;
            weightSum += w;
          }
        }
        dst[dy * dstW + dx] = weightSum > 1e-12 ? sum / weightSum : src[iy0 * srcW + ix0];
      }
    }
    return dst;
  }

  // Bilinear interpolation for upsampling / close ratios
  for (let dy = 0; dy < dstH; dy++) {
    const sy = ((dstH - 1 - dy) / Math.max(1, dstH - 1)) * (srcH - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = (dx / Math.max(1, dstW - 1)) * (srcW - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;

      const v00 = src[y0 * srcW + x0];
      const v10 = src[y0 * srcW + x1];
      const v01 = src[y1 * srcW + x0];
      const v11 = src[y1 * srcW + x1];
      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      dst[dy * dstW + dx] = top + (bot - top) * fy;
    }
  }

  return dst;
}

/**
 * Decodes a binary 16-bit (or 8-bit / 32-bit float) grayscale/RGB PNG or TIFF buffer
 * directly into a `HeightmapGrid` (`Float32Array`, CNC Cartesian `+Y` up, mm) with zero
 * 8-bit canvas quantization.
 *
 * Pure TypeScript — zero DOM, React, or Three.js dependencies.
 */
export function parseHeightmapBuffer(
  buffer: ArrayBuffer,
  options: HeightmapLoadOptions
): DecodedHeightmapResult {
  const bytes = new Uint8Array(buffer);
  let raw: RawDecodedImage;

  if (isPngSignature(bytes)) {
    raw = decodePngHeightmapRaw(buffer);
  } else if (isTiffSignature(bytes)) {
    raw = decodeTiffHeightmapRaw(buffer);
  } else {
    throw new Error(
      'Unsupported heightmap format. Please upload a PNG (.png) or TIFF (.tif/.tiff) file.'
    );
  }

  let srcMin = Infinity;
  let srcMax = -Infinity;
  for (let i = 0; i < raw.values.length; i++) {
    const v = raw.values[i];
    if (v < srcMin) srcMin = v;
    if (v > srcMax) srcMax = v;
  }
  if (!Number.isFinite(srcMin) || !Number.isFinite(srcMax)) {
    srcMin = 0;
    srcMax = 1;
  }

  // Fit aspect ratio cleanly inside targetWidthMm x targetHeightMm
  const targetW = Math.max(5, options.targetWidthMm);
  const targetH = Math.max(5, options.targetHeightMm);
  const aspect = raw.width / raw.height;
  let physicalW = targetW;
  let physicalH = physicalW / aspect;
  if (physicalH > targetH) {
    physicalH = targetH;
    physicalW = physicalH * aspect;
  }

  const maxRes = Math.max(16, Math.min(1024, Math.round(options.maxResolution ?? 256)));
  // Preserve native resolution if source <= maxRes, otherwise downsample to maxRes
  let dstW = raw.width;
  let dstH = raw.height;
  if (dstW > maxRes || dstH > maxRes) {
    if (dstW >= dstH) {
      dstW = maxRes;
      dstH = Math.max(2, Math.round(maxRes / aspect));
    } else {
      dstH = maxRes;
      dstW = Math.max(2, Math.round(maxRes * aspect));
    }
  }

  // Also respect optional pixelSizeMm floor if requested coarser than native resolution
  if (options.pixelSizeMm && options.pixelSizeMm > 0) {
    const maxWByPix = Math.max(2, Math.round(physicalW / options.pixelSizeMm) + 1);
    const maxHByPix = Math.max(2, Math.round(physicalH / options.pixelSizeMm) + 1);
    if (dstW > maxWByPix || dstH > maxHByPix) {
      dstW = Math.min(dstW, maxWByPix);
      dstH = Math.min(dstH, maxHByPix);
    }
  }

  const pixelSizeMm = Math.max(
    1e-4,
    physicalW / Math.max(1, dstW - 1)
  );

  const data = resampleAndFlipY(raw.values, raw.width, raw.height, dstW, dstH);

  // Normalize unbounded 32-bit float heightmaps automatically, or integer heightmaps when requested
  const shouldNormalize =
    Boolean(options.normalizeRange) ||
    Boolean(raw.isUnboundedFloat && (srcMin < 0 || srcMax > 1));
  const span = srcMax - srcMin;
  const invert = Boolean(options.invert);

  for (let i = 0; i < data.length; i++) {
    let h = data[i];
    if (shouldNormalize && span > 1e-9) {
      h = (h - srcMin) / span;
    }
    h = Math.max(0, Math.min(1, h));
    data[i] = invert ? 1 - h : h;
  }

  const grid: HeightmapGrid = {
    width: dstW,
    height: dstH,
    pixelSizeMm,
    minZMm: -Math.abs(options.reliefDepthMm),
    maxZMm: 0,
    data,
  };

  return {
    grid,
    format: raw.format,
    sourceWidth: raw.width,
    sourceHeight: raw.height,
    bitDepth: raw.bitDepth,
    channels: raw.channels,
    sourceMin: srcMin,
    sourceMax: srcMax,
  };
}
