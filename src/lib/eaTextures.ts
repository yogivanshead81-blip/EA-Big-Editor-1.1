import {
  BigArchive,
  compressRefPack,
  decompressRefPack,
  detectArchiveAlignment,
  isRefPackCompressed,
  packBigArchive,
  parseBigArchive,
} from './bigArchive';

export type TextureContainerKind =
  | 'shpi'
  | 'gim'
  | 'dds'
  | 'tga'
  | 'png'
  | 'jpg'
  | 'bmp'
  | 'webp';

export interface DecodedGameImage {
  id: string;
  label: string;
  sourcePath: string;
  containerKind: TextureContainerKind;
  formatLabel: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  wasRefPack: boolean;
  wasNestedBig: boolean;
  locator: ImageLocator;
}

export type ShpPixelKind =
  | 'rgba8888'
  | 'bgra8888'
  | 'bgr888'
  | 'rgb565'
  | 'argb1555'
  | 'abgr1555'
  | 'argb4444'
  | 'abgr4444'
  | 'idx8'
  | 'idx4'
  | 'dxt1'
  | 'dxt3'
  | 'dxt5';

export type ShpPaletteOverride =
  | 'auto'
  | 'rgba32'
  | 'bgra32'
  | 'argb32'
  | 'rgb24'
  | 'bgr24'
  | 'vga6_24'
  | 'abgr1555'
  | 'argb1555'
  | 'rgb565'
  | 'abgr4444';

export interface ImageLocator {
  layer: 'direct' | 'embedded';
  offset: number;
  length: number;
  nestedEntryIndex?: number;
  nestedWasRefPack?: boolean;
  nestedArchive?: BigArchive;
  // EA Shape (SHPI / SHPM / SHPP / SHPG / SHPX)
  shpMagic?: string;
  shpEntryIndex?: number;
  shpRecordType?: number;
  shpPixelKind?: ShpPixelKind;
  shpPixelOffset?: number;
  shpPixelLength?: number;
  shpSwizzled?: boolean;
  shpEntryCompressed?: boolean;
  shpPaletteOffset?: number;
  shpPaletteByteLen?: number;
  shpPaletteType?: number;
  shpPaletteCount?: number;
  // PSP GIM
  gimChunkStart?: number;
  gimImageOffset?: number;
  gimOldPixelLength?: number;
  gimFormat?: number;
  gimOrder?: number;
  gimPitchAlign?: number;
  gimHeightAlign?: number;
  gimPaletteOffset?: number;
  gimPaletteFormat?: number;
  gimPaletteCount?: number;
  // DDS
  ddsFormat?: 'DXT1' | 'DXT3' | 'DXT5' | 'RGBA8888' | 'BGRA8888' | 'BGR888';
  ddsDataOffset?: number;
  // Web image
  mime?: string;
}

export interface UnwrapSummary {
  wasOuterRefPack: boolean;
  outerDecompressedSize: number | null;
  detectedContainer: string;
  nestedBigEntryCount: number | null;
  nestedEntryNames: string[];
  images: DecodedGameImage[];
  decompressedBytes: Uint8Array | null;
}

const SHP_MAGICS = new Set(['SHPI', 'SHPM', 'SHPP', 'SHPG', 'SHPX']);

function readAscii(bytes: Uint8Array, offset: number, len: number): string {
  if (offset + len > bytes.length) return '';
  let s = '';
  for (let i = 0; i < len; i++) {
    s += String.fromCharCode(bytes[offset + i]);
  }
  return s;
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

// ==========================================
// DXT1 / DXT3 / DXT5 Decoders & Encoders
// ==========================================

function unpackRgb565(c: number): [number, number, number] {
  const r = Math.round((((c >> 11) & 0x1f) * 255) / 31);
  const g = Math.round((((c >> 5) & 0x3f) * 255) / 63);
  const b = Math.round(((c & 0x1f) * 255) / 31);
  return [r, g, b];
}

function packRgb565(r: number, g: number, b: number): number {
  const r5 = (Math.max(0, Math.min(255, r)) >> 3) & 0x1f;
  const g6 = (Math.max(0, Math.min(255, g)) >> 2) & 0x3f;
  const b5 = (Math.max(0, Math.min(255, b)) >> 3) & 0x1f;
  return (r5 << 11) | (g6 << 5) | b5;
}

function decodeDXTBlockColor(
  src: Uint8Array,
  pos: number,
  allowOneBitAlpha: boolean
): [number, number, number, number][] {
  const c0 = src[pos] | (src[pos + 1] << 8);
  const c1 = src[pos + 2] | (src[pos + 3] << 8);
  const [r0, g0, b0] = unpackRgb565(c0);
  const [r1, g1, b1] = unpackRgb565(c1);

  const palette: [number, number, number, number][] = [
    [r0, g0, b0, 255],
    [r1, g1, b1, 255],
    [0, 0, 0, 255],
    [0, 0, 0, 255],
  ];

  if (c0 > c1 || !allowOneBitAlpha) {
    palette[2] = [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3), 255];
    palette[3] = [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3), 255];
  } else {
    palette[2] = [Math.round((r0 + r1) / 2), Math.round((g0 + g1) / 2), Math.round((b0 + b1) / 2), 255];
    palette[3] = [0, 0, 0, 0];
  }
  return palette;
}

export function decodeDXT1(src: Uint8Array, offset: number, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  let pos = offset;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (pos + 8 > src.length) return out;
      const palette = decodeDXTBlockColor(src, pos, true);
      const bits =
        src[pos + 4] | (src[pos + 5] << 8) | (src[pos + 6] << 16) | (src[pos + 7] << 24);
      pos += 8;

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= height) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= width) continue;
          const idx = (bits >>> ((py * 4 + px) * 2)) & 0x03;
          const [r, g, b, a] = palette[idx];
          const dst = (y * width + x) * 4;
          out[dst] = r;
          out[dst + 1] = g;
          out[dst + 2] = b;
          out[dst + 3] = a;
        }
      }
    }
  }
  return out;
}

export function decodeDXT3(src: Uint8Array, offset: number, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  let pos = offset;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (pos + 16 > src.length) return out;
      const alphaPos = pos;
      const palette = decodeDXTBlockColor(src, pos + 8, false);
      const bits =
        src[pos + 12] | (src[pos + 13] << 8) | (src[pos + 14] << 16) | (src[pos + 15] << 24);
      pos += 16;

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= height) continue;
        const rowAlpha = src[alphaPos + py * 2] | (src[alphaPos + py * 2 + 1] << 8);
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= width) continue;
          const idx = (bits >>> ((py * 4 + px) * 2)) & 0x03;
          const [r, g, b] = palette[idx];
          const a4 = (rowAlpha >> (px * 4)) & 0x0f;
          const dst = (y * width + x) * 4;
          out[dst] = r;
          out[dst + 1] = g;
          out[dst + 2] = b;
          out[dst + 3] = (a4 << 4) | a4;
        }
      }
    }
  }
  return out;
}

export function decodeDXT5(src: Uint8Array, offset: number, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  let pos = offset;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (pos + 16 > src.length) return out;
      const a0 = src[pos];
      const a1 = src[pos + 1];
      const alphas = new Uint8Array(8);
      alphas[0] = a0;
      alphas[1] = a1;
      if (a0 > a1) {
        for (let i = 1; i <= 6; i++) {
          alphas[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
        }
      } else {
        for (let i = 1; i <= 4; i++) {
          alphas[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
        }
        alphas[6] = 0;
        alphas[7] = 255;
      }

      const alphaLo = src[pos + 2] | (src[pos + 3] << 8) | (src[pos + 4] << 16);
      const alphaHi = src[pos + 5] | (src[pos + 6] << 8) | (src[pos + 7] << 16);

      const palette = decodeDXTBlockColor(src, pos + 8, false);
      const bits =
        src[pos + 12] | (src[pos + 13] << 8) | (src[pos + 14] << 16) | (src[pos + 15] << 24);
      pos += 16;

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        for (let px = 0; px < 4; px++) {
          const pIdx = py * 4 + px;
          const aCode =
            pIdx < 8
              ? (alphaLo >>> (pIdx * 3)) & 0x07
              : (alphaHi >>> ((pIdx - 8) * 3)) & 0x07;
          const x = bx * 4 + px;
          if (x < width && y < height) {
            const idx = (bits >>> (pIdx * 2)) & 0x03;
            const [r, g, b] = palette[idx];
            const dst = (y * width + x) * 4;
            out[dst] = r;
            out[dst + 1] = g;
            out[dst + 2] = b;
            out[dst + 3] = alphas[aCode];
          }
        }
      }
    }
  }
  return out;
}

function encodeDXTColorBlock(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bx: number,
  by: number,
  dst: Uint8Array,
  dstOffset: number,
  dxt1Alpha: boolean
) {
  let minR = 255, minG = 255, minB = 255;
  let maxR = 0, maxG = 0, maxB = 0;
  let hasTransparent = false;

  const blockPixels: [number, number, number, number][] = [];
  for (let py = 0; py < 4; py++) {
    const y = Math.min(height - 1, by * 4 + py);
    for (let px = 0; px < 4; px++) {
      const x = Math.min(width - 1, bx * 4 + px);
      const i = (y * width + x) * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const a = rgba[i + 3];
      blockPixels.push([r, g, b, a]);
      if (dxt1Alpha && a < 128) {
        hasTransparent = true;
      } else {
        if (r < minR) minR = r;
        if (g < minG) minG = g;
        if (b < minB) minB = b;
        if (r > maxR) maxR = r;
        if (g > maxG) maxG = g;
        if (b > maxB) maxB = b;
      }
    }
  }

  if (minR > maxR) {
    minR = minG = minB = 0;
    maxR = maxG = maxB = 0;
  }

  let c0 = packRgb565(maxR, maxG, maxB);
  let c1 = packRgb565(minR, minG, minB);

  if (hasTransparent) {
    if (c0 > c1) {
      const tmp = c0;
      c0 = c1;
      c1 = tmp;
    }
  } else {
    if (c0 < c1) {
      const tmp = c0;
      c0 = c1;
      c1 = tmp;
    } else if (c0 === c1 && c0 > 0) {
      c1 = c0 - 1;
    }
  }

  dst[dstOffset] = c0 & 0xff;
  dst[dstOffset + 1] = (c0 >> 8) & 0xff;
  dst[dstOffset + 2] = c1 & 0xff;
  dst[dstOffset + 3] = (c1 >> 8) & 0xff;

  const [r0, g0, b0] = unpackRgb565(c0);
  const [r1, g1, b1] = unpackRgb565(c1);

  const pal: [number, number, number][] =
    c0 > c1
      ? [
          [r0, g0, b0],
          [r1, g1, b1],
          [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3)],
          [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3)],
        ]
      : [
          [r0, g0, b0],
          [r1, g1, b1],
          [Math.round((r0 + r1) / 2), Math.round((g0 + g1) / 2), Math.round((b0 + b1) / 2)],
        ];

  let indices = 0;
  for (let p = 0; p < 16; p++) {
    const [r, g, b, a] = blockPixels[p];
    let bestIdx = 0;
    if (hasTransparent && a < 128) {
      bestIdx = 3;
    } else {
      let bestDist = Infinity;
      for (let k = 0; k < pal.length; k++) {
        const dr = r - pal[k][0];
        const dg = g - pal[k][1];
        const db = b - pal[k][2];
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = k;
        }
      }
    }
    indices |= (bestIdx & 0x03) << (p * 2);
  }

  dst[dstOffset + 4] = indices & 0xff;
  dst[dstOffset + 5] = (indices >>> 8) & 0xff;
  dst[dstOffset + 6] = (indices >>> 16) & 0xff;
  dst[dstOffset + 7] = (indices >>> 24) & 0xff;
}

export function encodeDXT(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mode: 'DXT1' | 'DXT3' | 'DXT5'
): Uint8Array {
  const bw = Math.max(1, Math.ceil(width / 4));
  const bh = Math.max(1, Math.ceil(height / 4));
  const blockSize = mode === 'DXT1' ? 8 : 16;
  const out = new Uint8Array(bw * bh * blockSize);
  let pos = 0;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (mode === 'DXT1') {
        encodeDXTColorBlock(rgba, width, height, bx, by, out, pos, true);
        pos += 8;
      } else if (mode === 'DXT3') {
        for (let py = 0; py < 4; py++) {
          const y = Math.min(height - 1, by * 4 + py);
          let rowAlpha = 0;
          for (let px = 0; px < 4; px++) {
            const x = Math.min(width - 1, bx * 4 + px);
            const a = rgba[(y * width + x) * 4 + 3];
            const a4 = Math.round((a * 15) / 255) & 0x0f;
            rowAlpha |= a4 << (px * 4);
          }
          out[pos + py * 2] = rowAlpha & 0xff;
          out[pos + py * 2 + 1] = (rowAlpha >> 8) & 0xff;
        }
        encodeDXTColorBlock(rgba, width, height, bx, by, out, pos + 8, false);
        pos += 16;
      } else {
        let minA = 255;
        let maxA = 0;
        const alphas = new Uint8Array(16);
        for (let py = 0; py < 4; py++) {
          const y = Math.min(height - 1, by * 4 + py);
          for (let px = 0; px < 4; px++) {
            const x = Math.min(width - 1, bx * 4 + px);
            const a = rgba[(y * width + x) * 4 + 3];
            alphas[py * 4 + px] = a;
            if (a < minA) minA = a;
            if (a > maxA) maxA = a;
          }
        }
        if (maxA === minA && maxA > 0) minA = maxA - 1;
        out[pos] = maxA;
        out[pos + 1] = minA;

        const palA = new Uint8Array(8);
        palA[0] = maxA;
        palA[1] = minA;
        for (let i = 1; i <= 6; i++) {
          palA[i + 1] = Math.round(((7 - i) * maxA + i * minA) / 7);
        }

        let alphaLo = 0;
        let alphaHi = 0;
        for (let p = 0; p < 16; p++) {
          const a = alphas[p];
          let bestIdx = 0;
          let bestDiff = 999;
          for (let k = 0; k < 8; k++) {
            const d = Math.abs(a - palA[k]);
            if (d < bestDiff) {
              bestDiff = d;
              bestIdx = k;
            }
          }
          if (p < 8) alphaLo |= bestIdx << (p * 3);
          else alphaHi |= bestIdx << ((p - 8) * 3);
        }
        out[pos + 2] = alphaLo & 0xff;
        out[pos + 3] = (alphaLo >> 8) & 0xff;
        out[pos + 4] = (alphaLo >> 16) & 0xff;
        out[pos + 5] = alphaHi & 0xff;
        out[pos + 6] = (alphaHi >> 8) & 0xff;
        out[pos + 7] = (alphaHi >> 16) & 0xff;

        encodeDXTColorBlock(rgba, width, height, bx, by, out, pos + 8, false);
        pos += 16;
      }
    }
  }
  return out;
}

// ==========================================
// PSP 16-byte x 8-row Swizzle / Unswizzle
// ==========================================

function pspUnswizzle(src: Uint8Array, widthBytes: number, height: number): Uint8Array {
  if (widthBytes < 16 || height < 8) return src;
  const out = new Uint8Array(widthBytes * height);
  const rowBlocks = Math.floor(widthBytes / 16);
  let srcPos = 0;
  for (let y = 0; y < height; y += 8) {
    for (let bx = 0; bx < rowBlocks; bx++) {
      for (let py = 0; py < 8; py++) {
        const dstRow = y + py;
        if (dstRow < height && srcPos + 16 <= src.length) {
          out.set(src.subarray(srcPos, srcPos + 16), dstRow * widthBytes + bx * 16);
        }
        srcPos += 16;
      }
    }
  }
  return out;
}

function pspSwizzle(src: Uint8Array, widthBytes: number, height: number): Uint8Array {
  if (widthBytes < 16 || height < 8) return src;
  const rowBlocks = Math.floor(widthBytes / 16);
  const alignedH = Math.ceil(height / 8) * 8;
  const out = new Uint8Array(rowBlocks * 16 * alignedH);
  let dstPos = 0;
  for (let y = 0; y < alignedH; y += 8) {
    for (let bx = 0; bx < rowBlocks; bx++) {
      for (let py = 0; py < 8; py++) {
        const srcRow = y + py;
        if (srcRow < height) {
          out.set(src.subarray(srcRow * widthBytes + bx * 16, srcRow * widthBytes + bx * 16 + 16), dstPos);
        }
        dstPos += 16;
      }
    }
  }
  return out;
}

// ==========================================
// EA Shape (SHPI / SHPM / SHPP / SHPG / SHPX)
// ==========================================

function isShpPaletteType(t: number): boolean {
  return [
    0x21, 0x22, 0x23, 0x24, 0x29, 0x2a, 0x2c, 0x2d,
    0x30, 0x31, 0x32, 0x33, 0x38, 0x3a, 0x3b, 0x3c, 0x3d,
  ].includes(t);
}

function isShpMetaType(t: number): boolean {
  // Comment / Name / Metal / Hotspot / Alignment chunks attached to shapes
  return [0x6f, 0x70, 0x6a, 0x6c, 0x6e, 0x7c].includes(t);
}

function normalizeShpPaletteAlpha(colors: Uint8ClampedArray, count: number, isFourByteFormat: boolean): void {
  if (count <= 0) return;
  let maxAlpha = 0;
  for (let i = 0; i < count; i++) {
    const a = colors[i * 4 + 3];
    if (a > maxAlpha) maxAlpha = a;
  }
  if (maxAlpha === 0) {
    // Alpha channel unused (XRGB/RGBX or 1555 with alpha bit unset) -> make opaque
    for (let i = 0; i < count; i++) {
      colors[i * 4 + 3] = 255;
    }
  } else if (isFourByteFormat && maxAlpha <= 0x80) {
    // EA PS2/PSP 0..128 (0x80 = full opacity) alpha scale
    for (let i = 0; i < count; i++) {
      colors[i * 4 + 3] = Math.min(255, colors[i * 4 + 3] * 2);
    }
  }
}

function resolveShpPaletteMode(
  type: number,
  magic: string,
  palBytes: Uint8Array,
  count: number,
  overrideMode: ShpPaletteOverride = 'auto'
): Exclude<ShpPaletteOverride, 'auto'> {
  const isPspOrPs2 = magic === 'SHPM' || magic === 'SHPP';

  if (overrideMode !== 'auto') {
    return overrideMode;
  }
  if (type === 0x2a || type === 0x2c || type === 0x21 || type === 0x3d) {
    return isPspOrPs2 ? 'rgba32' : 'bgra32';
  }
  if (type === 0x24) {
    return 'rgb24';
  }
  if (type === 0x22) {
    const checkLen = Math.min(palBytes.length, count * 3);
    let maxChan = 0;
    for (let k = 0; k < checkLen; k++) {
      if (palBytes[k] > maxChan) maxChan = palBytes[k];
    }
    return maxChan <= 63 ? 'vga6_24' : 'rgb24';
  }
  if (type === 0x23) {
    return 'rgb565';
  }
  if (type === 0x3b) {
    return isPspOrPs2 || palBytes.length >= count * 4 ? 'rgba32' : 'rgb565';
  }
  if (type === 0x3c || type === 0x2d) {
    return 'abgr4444';
  }
  if (type === 0x3a) {
    return palBytes.length >= count * 4 ? 'rgba32' : 'abgr1555';
  }
  if (type === 0x29) {
    return isPspOrPs2 ? 'abgr1555' : 'argb1555';
  }

  const bpc = count > 0 ? Math.floor(palBytes.length / count) : 4;
  if (bpc >= 4) {
    return isPspOrPs2 ? 'rgba32' : 'bgra32';
  }
  if (bpc === 3) {
    let maxChan = 0;
    for (let k = 0; k < Math.min(palBytes.length, count * 3); k++) {
      if (palBytes[k] > maxChan) maxChan = palBytes[k];
    }
    return maxChan <= 63 ? 'vga6_24' : 'rgb24';
  }
  return isPspOrPs2 ? 'abgr1555' : 'argb1555';
}

interface ColorBucket {
  r: number;
  g: number;
  b: number;
  a: number;
  weight: number;
}

function perceptualDistSq(
  r1: number,
  g1: number,
  b1: number,
  a1: number,
  r2: number,
  g2: number,
  b2: number,
  a2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const da = a1 - a2;
  return 2 * dr * dr + 4 * dg * dg + 3 * db * db + 4 * da * da;
}

function quantizeRgbaToPalette(rgba: Uint8ClampedArray, maxColors: number): Uint8ClampedArray {
  const count = Math.max(1, Math.min(256, maxColors));
  const out = new Uint8ClampedArray(256 * 4);
  const totalPixels = Math.floor(rgba.length / 4);
  if (totalPixels === 0) return out;

  const bucketMap = new Map<
    number,
    { rSum: number; gSum: number; bSum: number; aSum: number; weight: number }
  >();
  let hasTransparent = false;

  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const a = rgba[off + 3];
    if (a < 128) {
      hasTransparent = true;
      continue;
    }
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    const existing = bucketMap.get(key);
    if (existing) {
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
      existing.aSum += a;
      existing.weight += 1;
    } else {
      bucketMap.set(key, { rSum: r, gSum: g, bSum: b, aSum: a, weight: 1 });
    }
  }

  const startIdx = hasTransparent && count > 1 ? 1 : 0;
  if (hasTransparent) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
  }

  const slots = count - startIdx;
  const buckets: ColorBucket[] = [];
  for (const b of bucketMap.values()) {
    buckets.push({
      r: Math.round(b.rSum / b.weight),
      g: Math.round(b.gSum / b.weight),
      b: Math.round(b.bSum / b.weight),
      a: Math.round(b.aSum / b.weight),
      weight: b.weight,
    });
  }

  if (buckets.length === 0) {
    return out;
  }

  if (buckets.length <= slots) {
    for (let i = 0; i < buckets.length; i++) {
      const idx = startIdx + i;
      out[idx * 4] = buckets[i].r;
      out[idx * 4 + 1] = buckets[i].g;
      out[idx * 4 + 2] = buckets[i].b;
      out[idx * 4 + 3] = buckets[i].a;
    }
    return out;
  }

  // Weighted Median-Cut prioritizing high color range & preserving distinct accent colors
  interface Box {
    items: ColorBucket[];
    rMin: number;
    rMax: number;
    gMin: number;
    gMax: number;
    bMin: number;
    bMax: number;
    weight: number;
  }

  const buildBox = (items: ColorBucket[]): Box => {
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, weight = 0;
    for (const it of items) {
      if (it.r < rMin) rMin = it.r;
      if (it.r > rMax) rMax = it.r;
      if (it.g < gMin) gMin = it.g;
      if (it.g > gMax) gMax = it.g;
      if (it.b < bMin) bMin = it.b;
      if (it.b > bMax) bMax = it.b;
      weight += it.weight;
    }
    return { items, rMin, rMax, gMin, gMax, bMin, bMax, weight };
  };

  const boxes: Box[] = [buildBox(buckets)];
  while (boxes.length < slots) {
    let bestBoxIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const bx = boxes[i];
      if (bx.items.length < 2) continue;
      const range = Math.max(bx.rMax - bx.rMin, bx.gMax - bx.gMin, bx.bMax - bx.bMin);
      if (range === 0) continue;
      const score = range * Math.pow(bx.weight, 0.35);
      if (score > bestScore) {
        bestScore = score;
        bestBoxIdx = i;
      }
    }
    if (bestBoxIdx < 0) break;

    const target = boxes[bestBoxIdx];
    const rRange = target.rMax - target.rMin;
    const gRange = target.gMax - target.gMin;
    const bRange = target.bMax - target.bMin;

    if (gRange >= rRange && gRange >= bRange) {
      target.items.sort((x, y) => x.g - y.g);
    } else if (rRange >= bRange) {
      target.items.sort((x, y) => x.r - y.r);
    } else {
      target.items.sort((x, y) => x.b - y.b);
    }

    const halfWeight = target.weight * 0.5;
    let acc = 0;
    let splitAt = 1;
    for (let i = 0; i < target.items.length - 1; i++) {
      acc += target.items[i].weight;
      if (acc >= halfWeight) {
        splitAt = i + 1;
        break;
      }
    }
    const left = target.items.slice(0, splitAt);
    const right = target.items.slice(splitAt);
    boxes.splice(bestBoxIdx, 1, buildBox(left), buildBox(right));
  }

  const centroids: { r: number; g: number; b: number; a: number }[] = boxes.map((bx) => {
    let rS = 0, gS = 0, bS = 0, aS = 0, wS = 0;
    for (const it of bx.items) {
      rS += it.r * it.weight;
      gS += it.g * it.weight;
      bS += it.b * it.weight;
      aS += it.a * it.weight;
      wS += it.weight;
    }
    const denom = Math.max(1, wS);
    return {
      r: Math.round(rS / denom),
      g: Math.round(gS / denom),
      b: Math.round(bS / denom),
      a: Math.round(aS / denom),
    };
  });

  // Ensure distinct minority accent colors (e.g., team crests/stripes) are never lost in 16-color palettes
  if (centroids.length >= 4 && slots <= 64) {
    for (let rescuePass = 0; rescuePass < 2; rescuePass++) {
      let worstBucket: ColorBucket | null = null;
      let worstDist = -1;
      for (const bk of buckets) {
        let minD = Infinity;
        for (const c of centroids) {
          const d = perceptualDistSq(bk.r, bk.g, bk.b, bk.a, c.r, c.g, c.b, c.a);
          if (d < minD) minD = d;
        }
        if (minD > worstDist) {
          worstDist = minD;
          worstBucket = bk;
        }
      }
      if (!worstBucket || worstDist < 3600) break;

      let pairA = -1;
      let pairB = -1;
      let minPairDist = Infinity;
      for (let i = 0; i < centroids.length; i++) {
        for (let j = i + 1; j < centroids.length; j++) {
          const d = perceptualDistSq(
            centroids[i].r,
            centroids[i].g,
            centroids[i].b,
            centroids[i].a,
            centroids[j].r,
            centroids[j].g,
            centroids[j].b,
            centroids[j].a
          );
          if (d < minPairDist) {
            minPairDist = d;
            pairA = i;
            pairB = j;
          }
        }
      }
      if (pairA >= 0 && pairB >= 0 && minPairDist < worstDist * 0.25) {
        centroids[pairA] = {
          r: Math.round((centroids[pairA].r + centroids[pairB].r) / 2),
          g: Math.round((centroids[pairA].g + centroids[pairB].g) / 2),
          b: Math.round((centroids[pairA].b + centroids[pairB].b) / 2),
          a: Math.round((centroids[pairA].a + centroids[pairB].a) / 2),
        };
        centroids[pairB] = {
          r: worstBucket.r,
          g: worstBucket.g,
          b: worstBucket.b,
          a: worstBucket.a,
        };
      } else {
        break;
      }
    }
  }

  // Fast weighted K-Means refinement (4 passes)
  const kCount = centroids.length;
  const rSums = new Float64Array(kCount);
  const gSums = new Float64Array(kCount);
  const bSums = new Float64Array(kCount);
  const aSums = new Float64Array(kCount);
  const wSums = new Float64Array(kCount);

  for (let iter = 0; iter < 4; iter++) {
    rSums.fill(0);
    gSums.fill(0);
    bSums.fill(0);
    aSums.fill(0);
    wSums.fill(0);

    for (const bk of buckets) {
      let bestK = 0;
      let bestD = Infinity;
      for (let k = 0; k < kCount; k++) {
        const c = centroids[k];
        const d = perceptualDistSq(bk.r, bk.g, bk.b, bk.a, c.r, c.g, c.b, c.a);
        if (d < bestD) {
          bestD = d;
          bestK = k;
        }
      }
      rSums[bestK] += bk.r * bk.weight;
      gSums[bestK] += bk.g * bk.weight;
      bSums[bestK] += bk.b * bk.weight;
      aSums[bestK] += bk.a * bk.weight;
      wSums[bestK] += bk.weight;
    }

    for (let k = 0; k < kCount; k++) {
      if (wSums[k] > 0) {
        centroids[k].r = Math.round(rSums[k] / wSums[k]);
        centroids[k].g = Math.round(gSums[k] / wSums[k]);
        centroids[k].b = Math.round(bSums[k] / wSums[k]);
        centroids[k].a = Math.round(aSums[k] / wSums[k]);
      }
    }
  }

  for (let k = 0; k < kCount; k++) {
    const idx = startIdx + k;
    out[idx * 4] = centroids[k].r;
    out[idx * 4 + 1] = centroids[k].g;
    out[idx * 4 + 2] = centroids[k].b;
    out[idx * 4 + 3] = centroids[k].a;
  }
  return out;
}

function encodeShpPalette(
  targetBytes: Uint8Array,
  offset: number,
  magic: string,
  colors: Uint8ClampedArray,
  availableBytes?: number,
  overrideMode: ShpPaletteOverride = 'auto'
): boolean {
  if (offset + 16 > targetBytes.length) return false;
  const view = new DataView(targetBytes.buffer, targetBytes.byteOffset, targetBytes.byteLength);
  const rawTypeByte = targetBytes[offset];
  const type = rawTypeByte & 0x7f;
  const w = view.getUint16(offset + 4, true);
  const h = view.getUint16(offset + 6, true);
  const count = Math.min(256, w > 0 ? w * Math.max(1, h) : 256);
  if (count === 0) return false;

  const dataOff = offset + 16;
  const rawSliceEnd =
    availableBytes !== undefined
      ? Math.min(targetBytes.length, dataOff + Math.max(0, availableBytes))
      : targetBytes.length;
  const palBytes = targetBytes.subarray(dataOff, rawSliceEnd);
  if ((rawTypeByte & 0x80) !== 0 && isRefPackCompressed(palBytes)) {
    return false;
  }

  const isPspOrPs2 = magic === 'SHPM' || magic === 'SHPP';
  const mode = resolveShpPaletteMode(type, magic, palBytes, count, overrideMode);
  const palView = new DataView(palBytes.buffer, palBytes.byteOffset, palBytes.byteLength);

  // Detect original 32-bit alpha scale (EA PSP/PS2 uses 0x80 for opaque, whereas PC/tools use 0xFF or 0x00)
  let maxOrigAlpha = 255;
  if (mode === 'rgba32' || mode === 'bgra32' || mode === 'argb32') {
    maxOrigAlpha = 0;
    for (let i = 0; i < count; i++) {
      const p = i * 4;
      if (p + 3 >= palBytes.length) break;
      const origA = mode === 'argb32' ? palBytes[p] : palBytes[p + 3];
      if (origA > maxOrigAlpha) maxOrigAlpha = origA;
    }
  }

  let hasTransparentNew = false;
  for (let i = 0; i < count; i++) {
    if (colors[i * 4 + 3] < 128) {
      hasTransparentNew = true;
      break;
    }
  }

  for (let i = 0; i < count; i++) {
    let srcIdx = i;
    if (magic === 'SHPP' && count === 256) {
      const m = i & 0x18;
      if (m === 0x08 || m === 0x10) srcIdx = i ^ 0x18;
    }
    const r = colors[srcIdx * 4];
    const g = colors[srcIdx * 4 + 1];
    const b = colors[srcIdx * 4 + 2];
    const a = colors[srcIdx * 4 + 3];

    if (mode === 'rgba32' || mode === 'bgra32' || mode === 'argb32') {
      const p = i * 4;
      if (p + 3 >= palBytes.length) break;
      let aOut = a;
      if (maxOrigAlpha > 0 && maxOrigAlpha <= 0x80) {
        aOut = Math.round((a * 128) / 255);
      } else if (maxOrigAlpha === 0) {
        aOut = hasTransparentNew ? (isPspOrPs2 ? Math.round((a * 128) / 255) : a) : 0;
      }
      if (mode === 'rgba32') {
        palBytes[p] = r;
        palBytes[p + 1] = g;
        palBytes[p + 2] = b;
        palBytes[p + 3] = aOut;
      } else if (mode === 'bgra32') {
        palBytes[p] = b;
        palBytes[p + 1] = g;
        palBytes[p + 2] = r;
        palBytes[p + 3] = aOut;
      } else {
        palBytes[p] = aOut;
        palBytes[p + 1] = r;
        palBytes[p + 2] = g;
        palBytes[p + 3] = b;
      }
    } else if (mode === 'rgb24' || mode === 'bgr24' || mode === 'vga6_24') {
      const p = i * 3;
      if (p + 2 >= palBytes.length) break;
      if (mode === 'vga6_24') {
        palBytes[p] = (r >> 2) & 0x3f;
        palBytes[p + 1] = (g >> 2) & 0x3f;
        palBytes[p + 2] = (b >> 2) & 0x3f;
      } else if (mode === 'rgb24') {
        palBytes[p] = r;
        palBytes[p + 1] = g;
        palBytes[p + 2] = b;
      } else {
        palBytes[p] = b;
        palBytes[p + 1] = g;
        palBytes[p + 2] = r;
      }
    } else {
      const p = i * 2;
      if (p + 1 >= palBytes.length) break;
      let v = 0;
      if (mode === 'rgb565') {
        const swapChannel = overrideMode === 'auto' && isPspOrPs2 && type === 0x3b;
        v = packRgb565(swapChannel ? b : r, g, swapChannel ? r : b);
      } else if (mode === 'abgr4444') {
        v =
          ((r >> 4) & 0x0f) |
          (((g >> 4) & 0x0f) << 4) |
          (((b >> 4) & 0x0f) << 8) |
          (((a >> 4) & 0x0f) << 12);
      } else if (mode === 'abgr1555') {
        v =
          ((r >> 3) & 0x1f) |
          (((g >> 3) & 0x1f) << 5) |
          (((b >> 3) & 0x1f) << 10) |
          (a >= 128 ? 0x8000 : 0);
      } else {
        v =
          ((b >> 3) & 0x1f) |
          (((g >> 3) & 0x1f) << 5) |
          (((r >> 3) & 0x1f) << 10) |
          (a >= 128 ? 0x8000 : 0);
      }
      palView.setUint16(p, v, true);
    }
  }

  return true;
}

function decodeShpPalette(
  bytes: Uint8Array,
  offset: number,
  magic: string,
  availableBytes?: number,
  overrideMode: ShpPaletteOverride = 'auto'
): { colors: Uint8ClampedArray; count: number; type: number } | null {
  if (offset + 16 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawTypeByte = bytes[offset];
  const type = rawTypeByte & 0x7f;
  const w = view.getUint16(offset + 4, true);
  const h = view.getUint16(offset + 6, true);
  const count = Math.min(256, w > 0 ? w * Math.max(1, h) : 256);
  if (count === 0) return null;

  const dataOff = offset + 16;
  const rawSliceEnd =
    availableBytes !== undefined
      ? Math.min(bytes.length, dataOff + Math.max(0, availableBytes))
      : bytes.length;
  let palBytes = bytes.subarray(dataOff, rawSliceEnd);
  if ((rawTypeByte & 0x80) !== 0 && isRefPackCompressed(palBytes)) {
    const unpacked = decompressRefPack(palBytes);
    if (unpacked) palBytes = unpacked;
  }

  const palView = new DataView(palBytes.buffer, palBytes.byteOffset, palBytes.byteLength);
  const isPspOrPs2 = magic === 'SHPM' || magic === 'SHPP';
  const mode = resolveShpPaletteMode(type, magic, palBytes, count, overrideMode);

  const colors = new Uint8ClampedArray(256 * 4);
  const rawColors = new Uint8ClampedArray(256 * 4);

  for (let i = 0; i < count; i++) {
    let r = 0, g = 0, b = 0, a = 255;

    if (mode === 'rgba32' || mode === 'bgra32' || mode === 'argb32') {
      const p = i * 4;
      if (p + 3 >= palBytes.length) break;
      if (mode === 'rgba32') {
        r = palBytes[p];
        g = palBytes[p + 1];
        b = palBytes[p + 2];
        a = palBytes[p + 3];
      } else if (mode === 'bgra32') {
        b = palBytes[p];
        g = palBytes[p + 1];
        r = palBytes[p + 2];
        a = palBytes[p + 3];
      } else {
        a = palBytes[p];
        r = palBytes[p + 1];
        g = palBytes[p + 2];
        b = palBytes[p + 3];
      }
    } else if (mode === 'rgb24' || mode === 'bgr24' || mode === 'vga6_24') {
      const p = i * 3;
      if (p + 2 >= palBytes.length) break;
      if (mode === 'vga6_24') {
        const c0 = palBytes[p] & 0x3f;
        const c1 = palBytes[p + 1] & 0x3f;
        const c2 = palBytes[p + 2] & 0x3f;
        r = (c0 << 2) | (c0 >> 4);
        g = (c1 << 2) | (c1 >> 4);
        b = (c2 << 2) | (c2 >> 4);
      } else if (mode === 'rgb24') {
        r = palBytes[p];
        g = palBytes[p + 1];
        b = palBytes[p + 2];
      } else {
        b = palBytes[p];
        g = palBytes[p + 1];
        r = palBytes[p + 2];
      }
      a = 255;
    } else {
      const p = i * 2;
      if (p + 1 >= palBytes.length) break;
      const v = palView.getUint16(p, true);
      if (mode === 'rgb565') {
        [r, g, b] = unpackRgb565(v);
        if (overrideMode === 'auto' && isPspOrPs2 && type === 0x3b) {
          const tmp = r; r = b; b = tmp;
        }
        a = 255;
      } else if (mode === 'abgr4444') {
        r = (v & 0x0f) * 17;
        g = ((v >> 4) & 0x0f) * 17;
        b = ((v >> 8) & 0x0f) * 17;
        a = ((v >> 12) & 0x0f) * 17;
      } else if (mode === 'abgr1555') {
        r = Math.round(((v & 0x1f) * 255) / 31);
        g = Math.round((((v >> 5) & 0x1f) * 255) / 31);
        b = Math.round((((v >> 10) & 0x1f) * 255) / 31);
        a = (v & 0x8000) !== 0 ? 255 : 0;
      } else {
        // argb1555
        a = (v & 0x8000) !== 0 ? 255 : 0;
        r = Math.round((((v >> 10) & 0x1f) * 255) / 31);
        g = Math.round((((v >> 5) & 0x1f) * 255) / 31);
        b = Math.round(((v & 0x1f) * 255) / 31);
      }
    }

    rawColors[i * 4] = r;
    rawColors[i * 4 + 1] = g;
    rawColors[i * 4 + 2] = b;
    rawColors[i * 4 + 3] = a;
  }

  const isFourByte = mode === 'rgba32' || mode === 'bgra32' || mode === 'argb32';
  const hasVariableAlpha = isFourByte || mode === 'abgr1555' || mode === 'argb1555' || mode === 'abgr4444';
  if (hasVariableAlpha) {
    normalizeShpPaletteAlpha(rawColors, count, isFourByte);
  }

  for (let i = 0; i < count; i++) {
    // PS2 SHPP 256-color CSM1 unswizzle
    let dstIdx = i;
    if (magic === 'SHPP' && count === 256) {
      const m = i & 0x18;
      if (m === 0x08 || m === 0x10) dstIdx = i ^ 0x18;
    }
    colors[dstIdx * 4] = rawColors[i * 4];
    colors[dstIdx * 4 + 1] = rawColors[i * 4 + 1];
    colors[dstIdx * 4 + 2] = rawColors[i * 4 + 2];
    colors[dstIdx * 4 + 3] = rawColors[i * 4 + 3];
  }

  return { colors, count, type };
}

function resolveShpPixelKind(
  recordType: number,
  magic: string,
  hasPalette: boolean,
  pixelBytes: number,
  width: number,
  height: number,
  paletteCount = 0
): ShpPixelKind | null {
  const isPsp = magic === 'SHPM';

  // Exact known format codes
  switch (recordType) {
    case 0x60: return 'dxt1';
    case 0x61: return 'dxt3';
    case 0x62: return 'dxt5';
    case 0x7d: return isPsp ? 'rgba8888' : 'bgra8888';
    case 0x7f: return 'bgr888';
    case 0x78: return 'rgb565';
    case 0x7e: return isPsp ? 'abgr1555' : 'argb1555';
    case 0x6d: return isPsp ? 'abgr4444' : 'argb4444';
    case 0x7b: return 'idx8';
    case 0x79:
    case 0x7a: return 'idx4';
    // PSP SHPM / PS2 SHPP codes
    case 0x58: return 'rgb565';
    case 0x59: return 'idx4';
    case 0x5a: return hasPalette ? 'idx4' : 'abgr1555';
    case 0x5b: return 'idx8';
    case 0x5c: {
      const px = width * height;
      if (hasPalette || pixelBytes <= px) {
        if (paletteCount > 0 && paletteCount <= 16) return 'idx4';
        return pixelBytes <= Math.ceil(px / 2) + 32 ? 'idx4' : 'idx8';
      }
      return 'abgr4444';
    }
    case 0x5d: {
      const px = width * height;
      if (hasPalette || (pixelBytes > 0 && pixelBytes < px * 2)) {
        if (paletteCount > 0 && paletteCount <= 16 && pixelBytes <= Math.max(px, 128)) return 'idx4';
        return pixelBytes <= Math.ceil(px / 2) + 32 ? 'idx4' : 'idx8';
      }
      if (pixelBytes >= px * 2 && pixelBytes < px * 4) return 'abgr1555';
      return 'rgba8888';
    }
    case 0x5e: return 'abgr1555';
    case 0x5f: return 'bgr888';
    case 0x01: return 'idx4';
    case 0x02: return 'idx8';
    case 0x03: return 'abgr1555';
    case 0x04: return 'bgr888';
    case 0x05: return 'rgba8888';
    case 0x18: return 'rgb565';
    case 0x19:
    case 0x1a: return 'idx4';
    case 0x1b: return 'idx8';
    case 0x1c: return 'abgr4444';
    case 0x1d: return 'rgba8888';
    case 0x1e: return 'abgr1555';
    default: break;
  }

  // Fallback inference from payload byte count so unfamiliar SHPM/SHPP codes still decode!
  const px = width * height;
  if (px <= 0) return null;
  if (hasPalette) {
    return pixelBytes <= Math.ceil(px / 2) + 64 ? 'idx4' : 'idx8';
  }
  if (pixelBytes >= px * 4) return isPsp ? 'rgba8888' : 'bgra8888';
  if (pixelBytes >= px * 3 && pixelBytes < px * 4) return 'bgr888';
  if (pixelBytes >= px * 2) return isPsp ? 'abgr1555' : 'rgb565';
  if (pixelBytes >= px) return 'idx8';
  if (pixelBytes >= Math.floor(px / 2)) return 'idx4';
  return null;
}

function shpKindLabel(magic: string, recordType: number, kind: ShpPixelKind): string {
  const names: Record<ShpPixelKind, string> = {
    rgba8888: 'RGBA8888',
    bgra8888: 'BGRA8888',
    bgr888: 'BGR888',
    rgb565: 'RGB565',
    argb1555: 'ARGB1555',
    abgr1555: 'ABGR1555',
    argb4444: 'ARGB4444',
    abgr4444: 'ABGR4444',
    idx8: '8-bit Indexed',
    idx4: '4-bit Indexed',
    dxt1: 'DXT1',
    dxt3: 'DXT3',
    dxt5: 'DXT5',
  };
  return `${magic} ${names[kind]} (0x${recordType.toString(16).toUpperCase()})`;
}

function decodeShpPixelsToRgba(
  rawPixels: Uint8Array,
  width: number,
  height: number,
  kind: ShpPixelKind,
  swizzled: boolean,
  pal: { colors: Uint8ClampedArray; count: number; type: number } | null,
  swapNibbles = false
): Uint8ClampedArray {
  const bpp =
    kind === 'idx4' ? 4 :
    kind === 'idx8' ? 8 :
    kind === 'bgr888' ? 24 :
    kind === 'rgba8888' || kind === 'bgra8888' ? 32 : 16;

  const rowBytes = Math.ceil((width * bpp) / 8);
  const src =
    swizzled && kind !== 'dxt1' && kind !== 'dxt3' && kind !== 'dxt5'
      ? pspUnswizzle(rawPixels, Math.ceil(rowBytes / 16) * 16, height)
      : rawPixels;
  const effectiveRowBytes =
    swizzled && kind !== 'dxt1' && kind !== 'dxt3' && kind !== 'dxt5'
      ? Math.ceil(rowBytes / 16) * 16
      : rowBytes;

  if (kind === 'dxt1') return decodeDXT1(src, 0, width, height);
  if (kind === 'dxt3') return decodeDXT3(src, 0, width, height);
  if (kind === 'dxt5') return decodeDXT5(src, 0, width, height);

  const rgba = new Uint8ClampedArray(width * height * 4);
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (kind === 'rgba8888' || kind === 'bgra8888') {
        const s = y * effectiveRowBytes + x * 4;
        if (s + 3 >= src.length) continue;
        rgba[dst] = kind === 'rgba8888' ? src[s] : src[s + 2];
        rgba[dst + 1] = src[s + 1];
        rgba[dst + 2] = kind === 'rgba8888' ? src[s + 2] : src[s];
        rgba[dst + 3] = src[s + 3];
      } else if (kind === 'bgr888') {
        const s = y * effectiveRowBytes + x * 3;
        if (s + 2 >= src.length) continue;
        rgba[dst] = src[s + 2];
        rgba[dst + 1] = src[s + 1];
        rgba[dst + 2] = src[s];
        rgba[dst + 3] = 255;
      } else if (kind === 'rgb565') {
        const s = y * effectiveRowBytes + x * 2;
        if (s + 1 >= src.length) continue;
        const [r, g, b] = unpackRgb565(view.getUint16(s, true));
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = 255;
      } else if (kind === 'argb1555' || kind === 'abgr1555') {
        const s = y * effectiveRowBytes + x * 2;
        if (s + 1 >= src.length) continue;
        const v = view.getUint16(s, true);
        const c0 = Math.round(((v & 0x1f) * 255) / 31);
        const c1 = Math.round((((v >> 5) & 0x1f) * 255) / 31);
        const c2 = Math.round((((v >> 10) & 0x1f) * 255) / 31);
        rgba[dst] = kind === 'abgr1555' ? c0 : c2;
        rgba[dst + 1] = c1;
        rgba[dst + 2] = kind === 'abgr1555' ? c2 : c0;
        rgba[dst + 3] = (v & 0x8000) !== 0 ? 255 : 0;
      } else if (kind === 'argb4444' || kind === 'abgr4444') {
        const s = y * effectiveRowBytes + x * 2;
        if (s + 1 >= src.length) continue;
        const v = view.getUint16(s, true);
        const c0 = (v & 0x0f) * 17;
        const c1 = ((v >> 4) & 0x0f) * 17;
        const c2 = ((v >> 8) & 0x0f) * 17;
        const c3 = ((v >> 12) & 0x0f) * 17;
        rgba[dst] = kind === 'abgr4444' ? c0 : c2;
        rgba[dst + 1] = c1;
        rgba[dst + 2] = kind === 'abgr4444' ? c2 : c0;
        rgba[dst + 3] = c3;
      } else if (kind === 'idx8') {
        const s = y * effectiveRowBytes + x;
        if (s >= src.length) continue;
        const idx = src[s];
        if (pal) {
          rgba[dst] = pal.colors[idx * 4];
          rgba[dst + 1] = pal.colors[idx * 4 + 1];
          rgba[dst + 2] = pal.colors[idx * 4 + 2];
          rgba[dst + 3] = pal.colors[idx * 4 + 3];
        } else {
          rgba[dst] = idx;
          rgba[dst + 1] = idx;
          rgba[dst + 2] = idx;
          rgba[dst + 3] = 255;
        }
      } else if (kind === 'idx4') {
        const s = y * effectiveRowBytes + (x >> 1);
        if (s >= src.length) continue;
        const bv = src[s];
        const takeLow = (x & 1) === 0 ? !swapNibbles : swapNibbles;
        const idx = takeLow ? bv & 0x0f : (bv >> 4) & 0x0f;
        if (pal) {
          rgba[dst] = pal.colors[idx * 4];
          rgba[dst + 1] = pal.colors[idx * 4 + 1];
          rgba[dst + 2] = pal.colors[idx * 4 + 2];
          rgba[dst + 3] = pal.colors[idx * 4 + 3];
        } else {
          const g = idx * 17;
          rgba[dst] = g;
          rgba[dst + 1] = g;
          rgba[dst + 2] = g;
          rgba[dst + 3] = 255;
        }
      }
    }
  }
  return rgba;
}

function parseShpImages(
  bytes: Uint8Array,
  baseOffset: number,
  sourcePath: string,
  wasRefPack: boolean,
  wasNestedBig: boolean,
  nestedMeta?: { index: number; wasRefPack: boolean; archive: BigArchive }
): DecodedGameImage[] {
  if (bytes.length < 16) return [];
  const magic = readAscii(bytes, 0, 4);
  if (!SHP_MAGICS.has(magic)) return [];

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numEntries = view.getUint32(8, true);
  if (numEntries === 0 || numEntries > 4096) return [];
  if (16 + numEntries * 8 > bytes.length) return [];

  const dirEntries: { tag: string; offset: number }[] = [];
  for (let i = 0; i < numEntries; i++) {
    const dirPos = 16 + i * 8;
    const tag = readAscii(bytes, dirPos, 4).replace(/[^\x20-\x7E]/g, '').trim() || `tex_${i}`;
    const offset = view.getUint32(dirPos + 4, true);
    if (offset >= 16 + numEntries * 8 && offset < bytes.length) {
      dirEntries.push({ tag, offset });
    }
  }
  if (dirEntries.length === 0) return [];

  // Sort offsets to compute accurate entry bounds
  const sortedOffsets = [...dirEntries.map((d) => d.offset)].sort((a, b) => a - b);

  // Locate fallback global palette in SHP directory
  let globalPaletteOffset = -1;
  for (const de of dirEntries) {
    if (de.offset + 16 <= bytes.length && isShpPaletteType(bytes[de.offset] & 0x7f)) {
      globalPaletteOffset = de.offset;
      break;
    }
  }

  const results: DecodedGameImage[] = [];

  for (let i = 0; i < dirEntries.length; i++) {
    const { tag, offset } = dirEntries[i];
    if (offset + 16 > bytes.length) continue;

    const rawTypeByte = bytes[offset];
    const recordType = rawTypeByte & 0x7f;
    if (isShpPaletteType(recordType) || isShpMetaType(recordType)) continue;

    const width = view.getUint16(offset + 4, true);
    const height = view.getUint16(offset + 6, true);
    if (width === 0 || height === 0 || width > 4096 || height > 4096) continue;

    const flags = view.getUint16(offset + 12, true);
    // SHPM (PSP) swizzle bit 0x2000 or PSP G359 swizzled dimensions
    const swizzled = (flags & 0x2000) !== 0 || (magic === 'SHPM' && (recordType >= 0x58 && recordType <= 0x5f) && width >= 16 && height >= 8);

    // Walk attachment linked list (bytes 1..3 = relative offset to next chunk) to find companion palette
    let paletteOffset = globalPaletteOffset;
    let firstAttachmentEnd = bytes.length;
    const nextDirIdx = sortedOffsets.findIndex((o) => o > offset);
    if (nextDirIdx >= 0) firstAttachmentEnd = sortedOffsets[nextDirIdx];

    let curChunk = offset;
    for (let hop = 0; hop < 8; hop++) {
      const link = readUint24LE(bytes, curChunk + 1);
      if (link < 16 || curChunk + link + 16 > bytes.length) break;
      const target = curChunk + link;
      if (hop === 0 && target < firstAttachmentEnd) {
        firstAttachmentEnd = target;
      }
      const targetType = bytes[target] & 0x7f;
      if (isShpPaletteType(targetType)) {
        paletteOffset = target;
        break;
      }
      curChunk = target;
    }

    const pixelOffset = offset + 16;
    const pixelLength = Math.max(0, firstAttachmentEnd - pixelOffset);
    let rawPixels = bytes.subarray(pixelOffset, firstAttachmentEnd);
    let entryCompressed = false;

    if ((rawTypeByte & 0x80) !== 0 && isRefPackCompressed(rawPixels)) {
      const unpacked = decompressRefPack(rawPixels);
      if (unpacked) {
        rawPixels = unpacked;
        entryCompressed = true;
      }
    }

    let palAvailableBytes: number | undefined;
    let pal: { colors: Uint8ClampedArray; count: number; type: number } | null = null;
    if (paletteOffset >= 0) {
      let palEnd = bytes.length;
      const nextDirAfterPal = sortedOffsets.find((o) => o > paletteOffset);
      if (nextDirAfterPal !== undefined) palEnd = Math.min(palEnd, nextDirAfterPal);
      const palLink = readUint24LE(bytes, paletteOffset + 1);
      if (palLink >= 16 && paletteOffset + palLink <= bytes.length) {
        palEnd = Math.min(palEnd, paletteOffset + palLink);
      }
      palAvailableBytes = Math.max(0, palEnd - (paletteOffset + 16));
      pal = decodeShpPalette(bytes, paletteOffset, magic, palAvailableBytes);
    }

    const pixelKind = resolveShpPixelKind(
      recordType,
      magic,
      !!pal,
      rawPixels.length,
      width,
      height,
      pal?.count ?? 0
    );
    if (!pixelKind) continue;

    const rgba = decodeShpPixelsToRgba(rawPixels, width, height, pixelKind, swizzled, pal);

    const scopeId = nestedMeta ? `n${nestedMeta.index}` : 'root';
    results.push({
      id: `shp-${scopeId}-${baseOffset}-${i}-${tag}`,
      label: tag,
      sourcePath,
      containerKind: 'shpi',
      formatLabel: shpKindLabel(magic, recordType, pixelKind),
      width,
      height,
      rgba,
      wasRefPack,
      wasNestedBig,
      locator: {
        layer: baseOffset === 0 ? 'direct' : 'embedded',
        offset: baseOffset,
        length: bytes.length,
        nestedEntryIndex: nestedMeta?.index,
        nestedWasRefPack: nestedMeta?.wasRefPack,
        nestedArchive: nestedMeta?.archive,
        shpMagic: magic,
        shpEntryIndex: i,
        shpRecordType: recordType,
        shpPixelKind: pixelKind,
        shpPixelOffset: pixelOffset,
        shpPixelLength: pixelLength,
        shpSwizzled: swizzled,
        shpEntryCompressed: entryCompressed,
        shpPaletteOffset: paletteOffset >= 0 ? paletteOffset : undefined,
        shpPaletteByteLen: palAvailableBytes,
        shpPaletteType: pal?.type,
        shpPaletteCount: pal?.count,
      },
    });
  }

  return results;
}

// ==========================================
// PSP GIM (MIG.00.1PSP) Decoder & Encoder
// ==========================================

function decodeGimColor(view: DataView, offset: number, format: number): [number, number, number, number] {
  if (format === 0) {
    const v = view.getUint16(offset, true);
    const r = Math.round(((v & 0x1f) * 255) / 31);
    const g = Math.round((((v >> 5) & 0x3f) * 255) / 63);
    const b = Math.round((((v >> 11) & 0x1f) * 255) / 31);
    return [r, g, b, 255];
  }
  if (format === 1) {
    const v = view.getUint16(offset, true);
    const r = Math.round(((v & 0x1f) * 255) / 31);
    const g = Math.round((((v >> 5) & 0x1f) * 255) / 31);
    const b = Math.round((((v >> 10) & 0x1f) * 255) / 31);
    const a = (v & 0x8000) !== 0 ? 255 : 0;
    return [r, g, b, a];
  }
  if (format === 2) {
    const v = view.getUint16(offset, true);
    return [(v & 0x0f) * 17, ((v >> 4) & 0x0f) * 17, ((v >> 8) & 0x0f) * 17, ((v >> 12) & 0x0f) * 17];
  }
  return [
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  ];
}

function encodeGimColor(r: number, g: number, b: number, a: number, format: number, view: DataView, offset: number) {
  if (format === 0) {
    const v = ((r >> 3) & 0x1f) | (((g >> 2) & 0x3f) << 5) | (((b >> 3) & 0x1f) << 11);
    view.setUint16(offset, v, true);
  } else if (format === 1) {
    const v = ((r >> 3) & 0x1f) | (((g >> 3) & 0x1f) << 5) | (((b >> 3) & 0x1f) << 10) | (a >= 128 ? 0x8000 : 0);
    view.setUint16(offset, v, true);
  } else if (format === 2) {
    const v = ((r >> 4) & 0x0f) | (((g >> 4) & 0x0f) << 4) | (((b >> 4) & 0x0f) << 8) | (((a >> 4) & 0x0f) << 12);
    view.setUint16(offset, v, true);
  } else {
    view.setUint8(offset, r);
    view.setUint8(offset + 1, g);
    view.setUint8(offset + 2, b);
    view.setUint8(offset + 3, a);
  }
}

function parseGimImages(
  bytes: Uint8Array,
  baseOffset: number,
  sourcePath: string,
  wasRefPack: boolean,
  wasNestedBig: boolean,
  nestedMeta?: { index: number; wasRefPack: boolean; archive: BigArchive }
): DecodedGameImage[] {
  if (bytes.length < 32 || readAscii(bytes, 0, 11) !== 'MIG.00.1PSP') return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  interface GimChunkInfo {
    chunkStart: number;
    format: number;
    order: number;
    width: number;
    height: number;
    bpp: number;
    pitchAlign: number;
    heightAlign: number;
    pixelOffset: number;
  }

  const imageChunks: GimChunkInfo[] = [];
  const paletteChunks: GimChunkInfo[] = [];

  const walkChunks = (start: number, end: number) => {
    let pos = start;
    while (pos + 16 <= end) {
      const type = view.getUint16(pos, true);
      const argsOff = view.getUint32(pos + 4, true);
      const nextOff = view.getUint32(pos + 8, true);
      const childOff = view.getUint32(pos + 12, true);
      if (nextOff === 0 || pos + nextOff > end) break;

      if (type === 0x02 || type === 0x03) {
        walkChunks(pos + childOff, pos + nextOff);
      } else if ((type === 0x04 || type === 0x05) && pos + 0x30 <= end) {
        const hdr = pos + 16;
        const dataOff = view.getUint16(hdr, true);
        const format = view.getUint16(hdr + 4, true);
        const order = view.getUint16(hdr + 6, true);
        const width = view.getUint16(hdr + 8, true);
        const height = view.getUint16(hdr + 10, true);
        const bpp = view.getUint16(hdr + 12, true);
        const pitchAlign = view.getUint16(hdr + 14, true) || 16;
        const heightAlign = view.getUint16(hdr + 16, true) || 8;
        const pixelOffset = hdr + dataOff;
        const info: GimChunkInfo = {
          chunkStart: pos,
          format,
          order,
          width,
          height,
          bpp,
          pitchAlign,
          heightAlign,
          pixelOffset,
        };
        if (type === 0x04) imageChunks.push(info);
        else paletteChunks.push(info);
      }
      if (argsOff > end) break;
      pos += nextOff;
    }
  };

  walkChunks(16, bytes.length);

  const results: DecodedGameImage[] = [];

  for (let i = 0; i < imageChunks.length; i++) {
    const img = imageChunks[i];
    if (img.width === 0 || img.height === 0 || img.width > 2048 || img.height > 2048) continue;

    const palChunk = paletteChunks[i] ?? paletteChunks[0];
    let palColors: Uint8ClampedArray | null = null;
    if (palChunk) {
      const count = palChunk.width;
      palColors = new Uint8ClampedArray(256 * 4);
      const bppBytes = palChunk.format === 3 ? 4 : 2;
      for (let c = 0; c < Math.min(256, count); c++) {
        const off = palChunk.pixelOffset + c * bppBytes;
        if (off + bppBytes <= bytes.length) {
          const [r, g, b, a] = decodeGimColor(view, off, palChunk.format);
          palColors[c * 4] = r;
          palColors[c * 4 + 1] = g;
          palColors[c * 4 + 2] = b;
          palColors[c * 4 + 3] = a;
        }
      }
    }

    const rowBytesRaw = Math.ceil((img.width * img.bpp) / 8);
    const pitchBytes = Math.ceil(rowBytesRaw / img.pitchAlign) * img.pitchAlign;
    const alignedH = Math.ceil(img.height / img.heightAlign) * img.heightAlign;
    const rawSlice = bytes.subarray(img.pixelOffset, Math.min(bytes.length, img.pixelOffset + pitchBytes * alignedH));
    const linear = img.order === 1 ? pspUnswizzle(rawSlice, pitchBytes, img.height) : rawSlice;

    const rgba = new Uint8ClampedArray(img.width * img.height * 4);
    const linearView = new DataView(linear.buffer, linear.byteOffset, linear.byteLength);

    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const dst = (y * img.width + x) * 4;
        if (img.format === 4 && palColors) {
          const off = y * pitchBytes + (x >> 1);
          if (off >= linear.length) continue;
          const bVal = linear[off];
          const idx = (x & 1) === 0 ? bVal & 0x0f : (bVal >> 4) & 0x0f;
          rgba[dst] = palColors[idx * 4];
          rgba[dst + 1] = palColors[idx * 4 + 1];
          rgba[dst + 2] = palColors[idx * 4 + 2];
          rgba[dst + 3] = palColors[idx * 4 + 3];
        } else if (img.format === 5 && palColors) {
          const off = y * pitchBytes + x;
          if (off >= linear.length) continue;
          const idx = linear[off];
          rgba[dst] = palColors[idx * 4];
          rgba[dst + 1] = palColors[idx * 4 + 1];
          rgba[dst + 2] = palColors[idx * 4 + 2];
          rgba[dst + 3] = palColors[idx * 4 + 3];
        } else {
          const bppBytes = img.format === 3 ? 4 : 2;
          const off = y * pitchBytes + x * bppBytes;
          if (off + bppBytes > linear.length) continue;
          const [r, g, b, a] = decodeGimColor(linearView, off, img.format);
          rgba[dst] = r;
          rgba[dst + 1] = g;
          rgba[dst + 2] = b;
          rgba[dst + 3] = a;
        }
      }
    }

    const fmtNames = ['RGB565', 'RGBA5551', 'RGBA4444', 'RGBA8888', 'INDEX4', 'INDEX8'];
    const scopeId = nestedMeta ? `n${nestedMeta.index}` : 'root';
    results.push({
      id: `gim-${scopeId}-${baseOffset}-${i}`,
      label: `GIM #${i + 1}`,
      sourcePath,
      containerKind: 'gim',
      formatLabel: `PSP GIM ${fmtNames[img.format] ?? img.format}`,
      width: img.width,
      height: img.height,
      rgba,
      wasRefPack,
      wasNestedBig,
      locator: {
        layer: baseOffset === 0 ? 'direct' : 'embedded',
        offset: baseOffset,
        length: bytes.length,
        nestedEntryIndex: nestedMeta?.index,
        nestedWasRefPack: nestedMeta?.wasRefPack,
        nestedArchive: nestedMeta?.archive,
        gimChunkStart: img.chunkStart,
        gimImageOffset: img.pixelOffset,
        gimOldPixelLength: pitchBytes * alignedH,
        gimFormat: img.format,
        gimOrder: img.order,
        gimPitchAlign: img.pitchAlign,
        gimHeightAlign: img.heightAlign,
        gimPaletteOffset: palChunk?.pixelOffset,
        gimPaletteFormat: palChunk?.format,
        gimPaletteCount: palChunk?.width,
      },
    });
  }

  return results;
}

// ==========================================
// DDS & TGA Decoders
// ==========================================

function parseDdsImage(
  bytes: Uint8Array,
  baseOffset: number,
  sourcePath: string,
  wasRefPack: boolean,
  wasNestedBig: boolean,
  nestedMeta?: { index: number; wasRefPack: boolean; archive: BigArchive }
): DecodedGameImage[] {
  if (bytes.length < 128 || readAscii(bytes, 0, 4) !== 'DDS ') return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const height = view.getUint32(12, true);
  const width = view.getUint32(16, true);
  if (width === 0 || height === 0 || width > 4096 || height > 4096) return [];

  const pfFlags = view.getUint32(80, true);
  const fourCC = readAscii(bytes, 84, 4);
  const rgbBits = view.getUint32(88, true);
  const rMask = view.getUint32(92, true);

  let ddsFormat: 'DXT1' | 'DXT3' | 'DXT5' | 'RGBA8888' | 'BGRA8888' | 'BGR888' | null = null;
  let rgba: Uint8ClampedArray | null = null;
  const dataOff = 128;

  if ((pfFlags & 0x04) !== 0) {
    if (fourCC === 'DXT1') {
      ddsFormat = 'DXT1';
      rgba = decodeDXT1(bytes, dataOff, width, height);
    } else if (fourCC === 'DXT3') {
      ddsFormat = 'DXT3';
      rgba = decodeDXT3(bytes, dataOff, width, height);
    } else if (fourCC === 'DXT5') {
      ddsFormat = 'DXT5';
      rgba = decodeDXT5(bytes, dataOff, width, height);
    }
  } else if (rgbBits === 32) {
    const isRgba = rMask === 0x000000ff;
    ddsFormat = isRgba ? 'RGBA8888' : 'BGRA8888';
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      const s = dataOff + p * 4;
      if (s + 3 >= bytes.length) break;
      rgba[p * 4] = isRgba ? bytes[s] : bytes[s + 2];
      rgba[p * 4 + 1] = bytes[s + 1];
      rgba[p * 4 + 2] = isRgba ? bytes[s + 2] : bytes[s];
      rgba[p * 4 + 3] = bytes[s + 3];
    }
  } else if (rgbBits === 24) {
    ddsFormat = 'BGR888';
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      const s = dataOff + p * 3;
      if (s + 2 >= bytes.length) break;
      rgba[p * 4] = bytes[s + 2];
      rgba[p * 4 + 1] = bytes[s + 1];
      rgba[p * 4 + 2] = bytes[s];
      rgba[p * 4 + 3] = 255;
    }
  }

  if (!rgba || !ddsFormat) return [];

  const scopeId = nestedMeta ? `n${nestedMeta.index}` : 'root';
  return [
    {
      id: `dds-${scopeId}-${baseOffset}`,
      label: sourcePath.split(/[\\/]/).pop() || 'Texture.dds',
      sourcePath,
      containerKind: 'dds',
      formatLabel: `DDS ${ddsFormat}`,
      width,
      height,
      rgba,
      wasRefPack,
      wasNestedBig,
      locator: {
        layer: baseOffset === 0 ? 'direct' : 'embedded',
        offset: baseOffset,
        length: bytes.length,
        nestedEntryIndex: nestedMeta?.index,
        nestedWasRefPack: nestedMeta?.wasRefPack,
        nestedArchive: nestedMeta?.archive,
        ddsFormat,
        ddsDataOffset: dataOff,
      },
    },
  ];
}

function parseTgaImage(
  bytes: Uint8Array,
  baseOffset: number,
  sourcePath: string,
  wasRefPack: boolean,
  wasNestedBig: boolean,
  nestedMeta?: { index: number; wasRefPack: boolean; archive: BigArchive }
): DecodedGameImage[] {
  if (bytes.length < 18) return [];
  const idLen = bytes[0];
  const colorMapType = bytes[1];
  const imageType = bytes[2];
  if (colorMapType !== 0 || (imageType !== 2 && imageType !== 10)) return [];

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(12, true);
  const height = view.getUint16(14, true);
  const bpp = bytes[16];
  const descriptor = bytes[17];
  if (width === 0 || height === 0 || width > 4096 || height > 4096) return [];
  if (bpp !== 24 && bpp !== 32) return [];

  const bytesPerPixel = bpp / 8;
  const topDown = (descriptor & 0x20) !== 0;
  const rgba = new Uint8ClampedArray(width * height * 4);

  let pos = 18 + idLen;
  let pixelIdx = 0;
  const totalPixels = width * height;

  if (imageType === 2) {
    for (let i = 0; i < totalPixels && pos + bytesPerPixel <= bytes.length; i++) {
      const x = i % width;
      const yRaw = Math.floor(i / width);
      const y = topDown ? yRaw : height - 1 - yRaw;
      const dst = (y * width + x) * 4;
      rgba[dst] = bytes[pos + 2];
      rgba[dst + 1] = bytes[pos + 1];
      rgba[dst + 2] = bytes[pos];
      rgba[dst + 3] = bytesPerPixel === 4 ? bytes[pos + 3] : 255;
      pos += bytesPerPixel;
    }
  } else {
    while (pixelIdx < totalPixels && pos < bytes.length) {
      const header = bytes[pos++];
      const count = (header & 0x7f) + 1;
      if ((header & 0x80) !== 0) {
        if (pos + bytesPerPixel > bytes.length) break;
        const b = bytes[pos], g = bytes[pos + 1], r = bytes[pos + 2];
        const a = bytesPerPixel === 4 ? bytes[pos + 3] : 255;
        pos += bytesPerPixel;
        for (let k = 0; k < count && pixelIdx < totalPixels; k++) {
          const x = pixelIdx % width;
          const yRaw = Math.floor(pixelIdx / width);
          const y = topDown ? yRaw : height - 1 - yRaw;
          const dst = (y * width + x) * 4;
          rgba[dst] = r;
          rgba[dst + 1] = g;
          rgba[dst + 2] = b;
          rgba[dst + 3] = a;
          pixelIdx++;
        }
      } else {
        for (let k = 0; k < count && pixelIdx < totalPixels && pos + bytesPerPixel <= bytes.length; k++) {
          const x = pixelIdx % width;
          const yRaw = Math.floor(pixelIdx / width);
          const y = topDown ? yRaw : height - 1 - yRaw;
          const dst = (y * width + x) * 4;
          rgba[dst] = bytes[pos + 2];
          rgba[dst + 1] = bytes[pos + 1];
          rgba[dst + 2] = bytes[pos];
          rgba[dst + 3] = bytesPerPixel === 4 ? bytes[pos + 3] : 255;
          pos += bytesPerPixel;
          pixelIdx++;
        }
      }
    }
  }

  const scopeId = nestedMeta ? `n${nestedMeta.index}` : 'root';
  return [
    {
      id: `tga-${scopeId}-${baseOffset}`,
      label: sourcePath.split(/[\\/]/).pop() || 'Texture.tga',
      sourcePath,
      containerKind: 'tga',
      formatLabel: `TGA ${bpp}-bit`,
      width,
      height,
      rgba,
      wasRefPack,
      wasNestedBig,
      locator: {
        layer: baseOffset === 0 ? 'direct' : 'embedded',
        offset: baseOffset,
        length: bytes.length,
        nestedEntryIndex: nestedMeta?.index,
        nestedWasRefPack: nestedMeta?.wasRefPack,
        nestedArchive: nestedMeta?.archive,
      },
    },
  ];
}

async function decodeStandardWebImage(
  bytes: Uint8Array,
  kind: 'png' | 'jpg' | 'bmp' | 'webp',
  mime: string,
  baseOffset: number,
  sourcePath: string,
  wasRefPack: boolean,
  wasNestedBig: boolean,
  nestedMeta?: { index: number; wasRefPack: boolean; archive: BigArchive }
): Promise<DecodedGameImage[]> {
  try {
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mime });
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return [];
    }
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const width = bitmap.width;
    const height = bitmap.height;
    bitmap.close();

    const scopeId = nestedMeta ? `n${nestedMeta.index}` : 'root';
    return [
      {
        id: `${kind}-${scopeId}-${baseOffset}`,
        label: sourcePath.split(/[\\/]/).pop() || `image.${kind}`,
        sourcePath,
        containerKind: kind,
        formatLabel: kind.toUpperCase(),
        width,
        height,
        rgba: imgData.data,
        wasRefPack,
        wasNestedBig,
        locator: {
          layer: baseOffset === 0 ? 'direct' : 'embedded',
          offset: baseOffset,
          length: bytes.length,
          nestedEntryIndex: nestedMeta?.index,
          nestedWasRefPack: nestedMeta?.wasRefPack,
          nestedArchive: nestedMeta?.archive,
          mime,
        },
      },
    ];
  } catch {
    return [];
  }
}

function findPngEnd(bytes: Uint8Array, start: number): number {
  let pos = start + 8;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (pos + 12 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const type = readAscii(bytes, pos + 4, 4);
    pos += 12 + len;
    if (type === 'IEND') return Math.min(bytes.length, pos);
  }
  return bytes.length;
}

async function extractFromSinglePayload(
  bytes: Uint8Array,
  sourcePath: string,
  wasRefPack: boolean,
  wasNestedBig: boolean,
  nestedMeta?: { index: number; wasRefPack: boolean; archive: BigArchive }
): Promise<DecodedGameImage[]> {
  const magic4 = readAscii(bytes, 0, 4);

  // 1. Direct container checks
  if (bytes.length >= 16 && SHP_MAGICS.has(magic4)) {
    const imgs = parseShpImages(bytes, 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
    if (imgs.length > 0) return imgs;
  }
  if (bytes.length >= 32 && readAscii(bytes, 0, 11) === 'MIG.00.1PSP') {
    const imgs = parseGimImages(bytes, 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
    if (imgs.length > 0) return imgs;
  }
  if (bytes.length >= 128 && magic4 === 'DDS ') {
    const imgs = parseDdsImage(bytes, 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
    if (imgs.length > 0) return imgs;
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return decodeStandardWebImage(bytes, 'png', 'image/png', 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return decodeStandardWebImage(bytes, 'jpg', 'image/jpeg', 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
  }
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return decodeStandardWebImage(bytes, 'bmp', 'image/bmp', 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
  }
  if (bytes.length >= 12 && magic4 === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    return decodeStandardWebImage(bytes, 'webp', 'image/webp', 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
  }
  if (sourcePath.toLowerCase().endsWith('.tga') && bytes.length >= 18) {
    const imgs = parseTgaImage(bytes, 0, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
    if (imgs.length > 0) return imgs;
  }

  // 2. Embedded signature scanner (scans .msh / ERTS / RX3 / custom bundles for SHPM / SHPI / SHPP / SHPG / SHPX / GIM / DDS / PNG)
  const embedded: DecodedGameImage[] = [];
  const limit = Math.min(bytes.length, 8 * 1024 * 1024);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let pos = 1; pos < limit - 16; pos++) {
    const b = bytes[pos];
    // 'S' (0x53) -> SHPI / SHPM / SHPP / SHPG / SHPX
    if (b === 0x53 && bytes[pos + 1] === 0x48 && bytes[pos + 2] === 0x50) {
      const m = readAscii(bytes, pos, 4);
      if (SHP_MAGICS.has(m)) {
        const declaredLen = view.getUint32(pos + 4, true);
        const numEntries = view.getUint32(pos + 8, true);
        if (numEntries > 0 && numEntries <= 4096 && pos + 16 + numEntries * 8 <= bytes.length) {
          const sliceEnd =
            declaredLen >= 16 + numEntries * 8 && pos + declaredLen <= bytes.length
              ? pos + declaredLen
              : bytes.length;
          const imgs = parseShpImages(
            bytes.subarray(pos, sliceEnd),
            pos,
            sourcePath,
            wasRefPack,
            wasNestedBig,
            nestedMeta
          );
          if (imgs.length > 0) {
            embedded.push(...imgs);
            // Advance safely past this SHP container so multiple SHP blocks in one .msh are all captured
            pos = sliceEnd - 1;
            continue;
          }
        }
      }
    } else if (b === 0x4d && readAscii(bytes, pos, 11) === 'MIG.00.1PSP') {
      const imgs = parseGimImages(bytes.subarray(pos), pos, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
      if (imgs.length > 0) {
        embedded.push(...imgs);
        pos += 32;
      }
    } else if (b === 0x44 && bytes[pos + 1] === 0x44 && bytes[pos + 2] === 0x53 && bytes[pos + 3] === 0x20) {
      const imgs = parseDdsImage(bytes.subarray(pos), pos, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
      if (imgs.length > 0) {
        embedded.push(...imgs);
        pos += 128;
      }
    } else if (b === 0x89 && bytes[pos + 1] === 0x50 && bytes[pos + 2] === 0x4e && bytes[pos + 3] === 0x47) {
      const end = findPngEnd(bytes, pos);
      const imgs = await decodeStandardWebImage(bytes.subarray(pos, end), 'png', 'image/png', pos, sourcePath, wasRefPack, wasNestedBig, nestedMeta);
      if (imgs.length > 0) {
        embedded.push(...imgs);
        pos = end - 1;
      }
    }
  }

  return embedded;
}

export async function extractImagesFromEntry(data: Uint8Array, entryName: string): Promise<UnwrapSummary> {
  let working = data;
  let wasOuterRefPack = false;
  let decompressedBytes: Uint8Array | null = null;

  if (isRefPackCompressed(data)) {
    const unpacked = decompressRefPack(data);
    if (unpacked) {
      working = unpacked;
      wasOuterRefPack = true;
      decompressedBytes = unpacked;
    }
  }

  const magic4 = readAscii(working, 0, 4);
  if (magic4 === 'BIGF' || magic4 === 'BIG4' || magic4 === 'BIG2') {
    try {
      const nestedArchive = parseBigArchive(working, entryName);
      const allImages: DecodedGameImage[] = [];
      const nestedEntryNames: string[] = [];

      for (let i = 0; i < nestedArchive.entries.length; i++) {
        if (i > 0 && i % 3 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        const sub = nestedArchive.entries[i];
        nestedEntryNames.push(sub.name);
        let subBytes = sub.data ?? new Uint8Array(0);
        let subRefPack = false;
        if (isRefPackCompressed(subBytes)) {
          const unp = decompressRefPack(subBytes);
          if (unp) {
            subBytes = unp;
            subRefPack = true;
          }
        }
        const imgs = await extractFromSinglePayload(subBytes, sub.name, wasOuterRefPack || subRefPack, true, {
          index: i,
          wasRefPack: subRefPack,
          archive: nestedArchive,
        });
        allImages.push(...imgs);
      }

      return {
        wasOuterRefPack,
        outerDecompressedSize: decompressedBytes ? decompressedBytes.length : null,
        detectedContainer: `Arsip ${magic4} Bersarang (${nestedArchive.entries.length} entri)`,
        nestedBigEntryCount: nestedArchive.entries.length,
        nestedEntryNames,
        images: allImages,
        decompressedBytes,
      };
    } catch {
      // Fall through to single payload
    }
  }

  const images = await extractFromSinglePayload(working, entryName, wasOuterRefPack, false);
  let detectedContainer = 'Biner';
  if (SHP_MAGICS.has(magic4)) detectedContainer = `EA ${magic4} (.fsh)`;
  else if (readAscii(working, 0, 11) === 'MIG.00.1PSP') detectedContainer = 'PSP GIM (MIG.00.1PSP)';
  else if (magic4 === 'DDS ') detectedContainer = 'DirectDraw Surface (.dds)';
  else if (images.length > 0) detectedContainer = `Memuat ${images.length} gambar (${images[0].formatLabel})`;

  return {
    wasOuterRefPack,
    outerDecompressedSize: decompressedBytes ? decompressedBytes.length : null,
    detectedContainer,
    nestedBigEntryCount: null,
    nestedEntryNames: [],
    images,
    decompressedBytes,
  };
}

// Allow re-decoding an SHP image when user toggles PSP Swizzle, Swap R/B, palette format, or 4-bit nibble order
export function redecodeShpImageVariant(
  image: DecodedGameImage,
  originalEntryData: Uint8Array,
  swizzled: boolean,
  swapRB: boolean,
  paletteOverride: ShpPaletteOverride = 'auto',
  swapNibbles = false,
  preDecompressedOuter?: Uint8Array | null,
  cachedSubPayloads?: Map<number, Uint8Array>
): Uint8ClampedArray {
  const outerPayload =
    preDecompressedOuter ??
    (isRefPackCompressed(originalEntryData)
      ? decompressRefPack(originalEntryData) ?? originalEntryData
      : originalEntryData);

  const { locator } = image;
  let containerBytes = outerPayload;

  if (image.wasNestedBig && locator.nestedArchive && locator.nestedEntryIndex !== undefined) {
    const idx = locator.nestedEntryIndex;
    const cached = cachedSubPayloads?.get(idx);
    if (cached) {
      containerBytes = cached;
    } else {
      const sub = locator.nestedArchive.entries[idx];
      const subBytes = sub?.data ?? new Uint8Array(0);
      containerBytes = locator.nestedWasRefPack ? decompressRefPack(subBytes) ?? subBytes : subBytes;
      cachedSubPayloads?.set(idx, containerBytes);
    }
  }

  const shpSlice =
    locator.layer === 'embedded'
      ? containerBytes.subarray(locator.offset, locator.offset + locator.length)
      : containerBytes;

  const pxOff = locator.shpPixelOffset ?? 16;
  const pxLen = locator.shpPixelLength ?? shpSlice.length - pxOff;
  let rawPixels = shpSlice.subarray(pxOff, pxOff + pxLen);
  if (locator.shpEntryCompressed && isRefPackCompressed(rawPixels)) {
    rawPixels = decompressRefPack(rawPixels) ?? rawPixels;
  }

  const pal =
    locator.shpPaletteOffset !== undefined
      ? decodeShpPalette(
          shpSlice,
          locator.shpPaletteOffset,
          locator.shpMagic ?? 'SHPM',
          locator.shpPaletteByteLen,
          paletteOverride
        )
      : null;

  const rgba = decodeShpPixelsToRgba(
    rawPixels,
    image.width,
    image.height,
    locator.shpPixelKind ?? 'rgba8888',
    swizzled,
    pal,
    swapNibbles
  );

  if (swapRB) {
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i];
      rgba[i] = rgba[i + 2];
      rgba[i + 2] = r;
    }
  }
  return rgba;
}

// ==========================================
// Re-Encoding & Auto-Resize Replacement
// ==========================================

export async function resizeImageToGameRgba(
  file: File,
  targetWidth: number,
  targetHeight: number,
  fitMode: 'stretch' | 'contain'
): Promise<Uint8ClampedArray> {
  if (!file || file.size === 0) {
    throw new Error('Berkas gambar kosong atau gagal dibaca dari penyimpanan perangkat.');
  }

  const lower = file.name.toLowerCase();
  let fileBytes: Uint8Array<ArrayBuffer> | null = null;
  let headerSlice: Uint8Array = new Uint8Array(0);

  // Materialize image files <= 32 MB into memory once to avoid Android content:// FD timeouts/drops
  if (file.size <= 32 * 1024 * 1024) {
    try {
      const buf = await file.arrayBuffer();
      fileBytes = new Uint8Array(buf);
      headerSlice = fileBytes.subarray(0, Math.min(16, fileBytes.length));
    } catch {
      fileBytes = null;
    }
  }

  if (!fileBytes) {
    try {
      headerSlice = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    } catch {
      headerSlice = new Uint8Array(0);
    }
  }

  let srcCanvasOrBitmap: ImageBitmap | HTMLCanvasElement | HTMLImageElement;
  let srcWidth = 0;
  let srcHeight = 0;
  let closeBitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;
  let scratchCanvas: HTMLCanvasElement | null = null;

  const isDds = file.size >= 128 && readAscii(headerSlice, 0, 4) === 'DDS ';
  const isTga = lower.endsWith('.tga') && file.size >= 18;

  try {
    if (isDds || isTga) {
      const bytes = fileBytes ?? new Uint8Array(await file.arrayBuffer());
      const decoded = isDds
        ? parseDdsImage(bytes, 0, file.name, false, false)
        : parseTgaImage(bytes, 0, file.name, false, false);
      if (decoded.length === 0) {
        throw new Error('Berkas DDS/TGA tidak valid atau format pikselnya tidak didukung.');
      }
      const srcImg = decoded[0];
      const tmp = document.createElement('canvas');
      tmp.width = srcImg.width;
      tmp.height = srcImg.height;
      const tctx = tmp.getContext('2d');
      if (!tctx) throw new Error('Gagal menginisialisasi kanvas konversi gambar.');
      tctx.putImageData(new ImageData(new Uint8ClampedArray(srcImg.rgba), srcImg.width, srcImg.height), 0, 0);
      scratchCanvas = tmp;
      srcCanvasOrBitmap = tmp;
      srcWidth = srcImg.width;
      srcHeight = srcImg.height;
    } else {
      const safeBlob: Blob = fileBytes
        ? new Blob([fileBytes], { type: file.type || 'image/png' })
        : file;
      // Release raw fileBytes buffer once wrapped in Blob if possible
      fileBytes = null;

      let imgEl: HTMLImageElement | null = null;
      try {
        objectUrl = URL.createObjectURL(safeBlob);
        imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Gagal mendekode gambar.'));
          el.src = objectUrl!;
        });
      } catch {
        imgEl = null;
      }

      if (imgEl && (imgEl.naturalWidth || imgEl.width) > 0 && (imgEl.naturalHeight || imgEl.height) > 0) {
        srcCanvasOrBitmap = imgEl;
        srcWidth = imgEl.naturalWidth || imgEl.width;
        srcHeight = imgEl.naturalHeight || imgEl.height;
      } else {
        let bitmap: ImageBitmap | null = null;
        if (typeof createImageBitmap === 'function') {
          try {
            if (fitMode === 'stretch' && targetWidth > 0 && targetHeight > 0 && targetWidth <= 2048 && targetHeight <= 2048) {
              bitmap = await createImageBitmap(safeBlob, {
                resizeWidth: targetWidth,
                resizeHeight: targetHeight,
                resizeQuality: 'medium',
              });
            } else {
              bitmap = await createImageBitmap(safeBlob);
            }
          } catch {
            try {
              bitmap = await createImageBitmap(safeBlob);
            } catch {
              bitmap = null;
            }
          }
        }
        if (!bitmap || bitmap.width === 0 || bitmap.height === 0) {
          bitmap?.close();
          throw new Error('Gagal mendekode gambar.');
        }
        closeBitmap = bitmap;
        srcCanvasOrBitmap = bitmap;
        srcWidth = bitmap.width;
        srcHeight = bitmap.height;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Gagal menginisialisasi kanvas konversi gambar.');
    }

    ctx.clearRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';

    if (fitMode === 'stretch') {
      ctx.drawImage(srcCanvasOrBitmap, 0, 0, targetWidth, targetHeight);
    } else {
      const scale = Math.min(targetWidth / Math.max(1, srcWidth), targetHeight / Math.max(1, srcHeight));
      const drawW = Math.max(1, Math.round(srcWidth * scale));
      const drawH = Math.max(1, Math.round(srcHeight * scale));
      const dx = Math.floor((targetWidth - drawW) / 2);
      const dy = Math.floor((targetHeight - drawH) / 2);
      ctx.drawImage(srcCanvasOrBitmap, dx, dy, drawW, drawH);
    }

    const outRgba = new Uint8ClampedArray(ctx.getImageData(0, 0, targetWidth, targetHeight).data);
    canvas.width = 0;
    canvas.height = 0;
    return outRgba;
  } catch (err) {
    if (err instanceof Error && err.message.includes('DDS/TGA')) {
      throw err;
    }
    throw new Error(
      'Berkas yang dipilih bukan gambar yang valid atau terlalu besar untuk memori perangkat (gunakan PNG, JPG, WEBP, BMP, TGA, atau DDS).'
    );
  } finally {
    if (scratchCanvas) {
      scratchCanvas.width = 0;
      scratchCanvas.height = 0;
    }
    closeBitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

export async function rgbaToPngBytes(rgba: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Kanvas tidak tersedia.');
  const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imgData, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('Gagal membuat file PNG.');
  return new Uint8Array(await blob.arrayBuffer());
}

function patchShpWithResizedPixels(
  targetBytes: Uint8Array,
  pixelOffset: number,
  oldPixelLength: number,
  encodedPayload: Uint8Array,
  targetWidth: number,
  targetHeight: number,
  isResized: boolean
): Uint8Array {
  // Fast in-place write when dimensions didn't change and payload fits existing slot
  if (!isResized && encodedPayload.length <= oldPixelLength) {
    const copy = new Uint8Array(targetBytes);
    copy.set(encodedPayload, pixelOffset);
    return copy;
  }

  const entryOffset = pixelOffset - 16;
  const firstAttachmentEnd = pixelOffset + oldPixelLength;
  const paddedLen = Math.ceil(encodedPayload.length / 16) * 16;
  const paddedPayload = new Uint8Array(paddedLen);
  paddedPayload.set(encodedPayload, 0);

  const delta = paddedLen - oldPixelLength;
  const oldView = new DataView(targetBytes.buffer, targetBytes.byteOffset, targetBytes.byteLength);
  const numEntries = targetBytes.length >= 12 ? oldView.getUint32(8, true) : 0;

  // Collect all attachment chain links crossing firstAttachmentEnd BEFORE shifting
  const linksToShift: { pos: number; newLink: number }[] = [];
  const visitedChunks = new Set<number>();
  for (let j = 0; j < numEntries; j++) {
    const dirPos = 16 + j * 8 + 4;
    if (dirPos + 4 > targetBytes.length) break;
    const dOff = oldView.getUint32(dirPos, true);
    let cur = dOff;
    for (let hop = 0; hop < 16; hop++) {
      if (cur < 16 || cur + 16 > targetBytes.length || visitedChunks.has(cur)) break;
      visitedChunks.add(cur);
      const lnk = readUint24LE(targetBytes, cur + 1);
      if (lnk < 16 || cur + lnk + 16 > targetBytes.length) break;
      const tgt = cur + lnk;
      if (cur < firstAttachmentEnd && tgt >= firstAttachmentEnd) {
        linksToShift.push({ pos: cur, newLink: lnk + delta });
      }
      cur = tgt;
    }
  }

  const out = new Uint8Array(targetBytes.length + delta);
  out.set(targetBytes.subarray(0, pixelOffset), 0);
  out.set(paddedPayload, pixelOffset);
  out.set(targetBytes.subarray(firstAttachmentEnd), pixelOffset + paddedLen);

  const outView = new DataView(out.buffer);
  // Update SHP container file size & entry width/height
  outView.setUint32(4, out.length, true);
  if (entryOffset >= 16 && entryOffset + 8 <= out.length) {
    outView.setUint16(entryOffset + 4, targetWidth, true);
    outView.setUint16(entryOffset + 6, targetHeight, true);
  }

  // Shift directory entry offsets located at or after firstAttachmentEnd
  for (let j = 0; j < numEntries; j++) {
    const dirPos = 16 + j * 8 + 4;
    if (dirPos + 4 > out.length) break;
    const oldDirOff = oldView.getUint32(dirPos, true);
    if (oldDirOff >= firstAttachmentEnd) {
      outView.setUint32(dirPos, oldDirOff + delta, true);
    }
  }

  // Update shifted attachment links
  for (const item of linksToShift) {
    if (item.pos + 4 <= out.length) {
      out[item.pos + 1] = item.newLink & 0xff;
      out[item.pos + 2] = (item.newLink >> 8) & 0xff;
      out[item.pos + 3] = (item.newLink >> 16) & 0xff;
    }
  }

  return out;
}

function encodePixelsForShp(
  targetBytes: Uint8Array,
  rgbaInput: Uint8ClampedArray,
  width: number,
  height: number,
  origWidth: number,
  origHeight: number,
  locator: ImageLocator,
  overrideSwizzle?: boolean,
  swapRB?: boolean,
  paletteOverride: ShpPaletteOverride = 'auto',
  swapNibbles = false,
  updatePalette = true
): Uint8Array {
  const kind = locator.shpPixelKind ?? 'rgba8888';
  const pixelOffset = locator.shpPixelOffset ?? 16;
  const oldPixelLength = locator.shpPixelLength ?? Math.max(0, targetBytes.length - pixelOffset);
  const swizzled = overrideSwizzle !== undefined ? overrideSwizzle : !!locator.shpSwizzled;
  const magic = locator.shpMagic ?? 'SHPI';
  const isResized = width !== origWidth || height !== origHeight;

  const rgba = new Uint8ClampedArray(rgbaInput);
  if (swapRB) {
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i];
      rgba[i] = rgba[i + 2];
      rgba[i + 2] = r;
    }
  }

  if (kind === 'dxt1' || kind === 'dxt3' || kind === 'dxt5') {
    const dxtMode = kind === 'dxt1' ? 'DXT1' : kind === 'dxt3' ? 'DXT3' : 'DXT5';
    const encoded = encodeDXT(rgba, width, height, dxtMode);
    const payload = locator.shpEntryCompressed ? compressRefPack(encoded) : encoded;
    return patchShpWithResizedPixels(targetBytes, pixelOffset, oldPixelLength, payload, width, height, isResized);
  }

  const bpp =
    kind === 'idx4' ? 4 :
    kind === 'idx8' ? 8 :
    kind === 'bgr888' ? 24 :
    kind === 'rgba8888' || kind === 'bgra8888' ? 32 : 16;

  const rowBytes = Math.ceil((width * bpp) / 8);
  const effectiveRowBytes = swizzled ? Math.ceil(rowBytes / 16) * 16 : rowBytes;
  const alignedHeight = swizzled ? Math.ceil(height / 8) * 8 : height;
  const linear = new Uint8Array(effectiveRowBytes * alignedHeight);
  const linearView = new DataView(linear.buffer);

  let workingTarget = targetBytes;
  let pal =
    (kind === 'idx4' || kind === 'idx8') && locator.shpPaletteOffset !== undefined
      ? decodeShpPalette(
          workingTarget,
          locator.shpPaletteOffset,
          magic,
          locator.shpPaletteByteLen,
          paletteOverride
        )
      : null;

  if (pal && updatePalette && locator.shpPaletteOffset !== undefined) {
    const palMaxColors = kind === 'idx4' ? Math.min(16, pal.count) : pal.count;
    const quantizedColors = quantizeRgbaToPalette(rgba, palMaxColors);
    const writableTarget = new Uint8Array(targetBytes);
    const wrote = encodeShpPalette(
      writableTarget,
      locator.shpPaletteOffset,
      magic,
      quantizedColors,
      locator.shpPaletteByteLen,
      paletteOverride
    );
    if (wrote) {
      workingTarget = writableTarget;
      pal =
        decodeShpPalette(
          workingTarget,
          locator.shpPaletteOffset,
          magic,
          locator.shpPaletteByteLen,
          paletteOverride
        ) ?? { colors: quantizedColors, count: palMaxColors, type: pal.type };
    }
  }

  const maxColors = pal ? (kind === 'idx4' ? Math.min(16, pal.count) : pal.count) : 0;
  const shpColorCache = pal ? new Map<number, number>() : null;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const r = rgba[p * 4], g = rgba[p * 4 + 1], b = rgba[p * 4 + 2], a = rgba[p * 4 + 3];

      if (kind === 'rgba8888' || kind === 'bgra8888') {
        const s = y * effectiveRowBytes + x * 4;
        linear[s] = kind === 'rgba8888' ? r : b;
        linear[s + 1] = g;
        linear[s + 2] = kind === 'rgba8888' ? b : r;
        linear[s + 3] = a;
      } else if (kind === 'bgr888') {
        const s = y * effectiveRowBytes + x * 3;
        linear[s] = b;
        linear[s + 1] = g;
        linear[s + 2] = r;
      } else if (kind === 'rgb565') {
        linearView.setUint16(y * effectiveRowBytes + x * 2, packRgb565(r, g, b), true);
      } else if (kind === 'argb1555' || kind === 'abgr1555') {
        const c0 = ((kind === 'abgr1555' ? r : b) >> 3) & 0x1f;
        const c1 = (g >> 3) & 0x1f;
        const c2 = ((kind === 'abgr1555' ? b : r) >> 3) & 0x1f;
        const a1 = a >= 128 ? 0x8000 : 0;
        linearView.setUint16(y * effectiveRowBytes + x * 2, a1 | (c2 << 10) | (c1 << 5) | c0, true);
      } else if (kind === 'argb4444' || kind === 'abgr4444') {
        const c0 = ((kind === 'abgr4444' ? r : b) >> 4) & 0x0f;
        const c1 = (g >> 4) & 0x0f;
        const c2 = ((kind === 'abgr4444' ? b : r) >> 4) & 0x0f;
        const a4 = (a >> 4) & 0x0f;
        linearView.setUint16(y * effectiveRowBytes + x * 2, (a4 << 12) | (c2 << 8) | (c1 << 4) | c0, true);
      } else if ((kind === 'idx8' || kind === 'idx4') && pal) {
        const cacheKey = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
        let bestIdx = shpColorCache?.get(cacheKey);
        if (bestIdx === undefined) {
          bestIdx = 0;
          let bestDist = Infinity;
          for (let k = 0; k < maxColors; k++) {
            const d = perceptualDistSq(
              r,
              g,
              b,
              a,
              pal.colors[k * 4],
              pal.colors[k * 4 + 1],
              pal.colors[k * 4 + 2],
              pal.colors[k * 4 + 3]
            );
            if (d < bestDist) {
              bestDist = d;
              bestIdx = k;
            }
          }
          shpColorCache?.set(cacheKey, bestIdx);
        }
        if (kind === 'idx8') {
          linear[y * effectiveRowBytes + x] = bestIdx;
        } else {
          const bp = y * effectiveRowBytes + (x >> 1);
          const putLow = (x & 1) === 0 ? !swapNibbles : swapNibbles;
          if (putLow) linear[bp] = (linear[bp] & 0xf0) | (bestIdx & 0x0f);
          else linear[bp] = (linear[bp] & 0x0f) | ((bestIdx & 0x0f) << 4);
        }
      }
    }
  }

  const finalPixels = swizzled ? pspSwizzle(linear, effectiveRowBytes, height) : linear;
  const payload = locator.shpEntryCompressed ? compressRefPack(finalPixels) : finalPixels;
  return patchShpWithResizedPixels(workingTarget, pixelOffset, oldPixelLength, payload, width, height, isResized);
}

function encodePixelsForGim(
  targetBytes: Uint8Array,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  origWidth: number,
  origHeight: number,
  locator: ImageLocator,
  updatePalette = true
): Uint8Array {
  let workingTarget = targetBytes;
  const format = locator.gimFormat ?? 3;
  const order = locator.gimOrder ?? 0;
  const pitchAlign = locator.gimPitchAlign ?? 16;
  const heightAlign = locator.gimHeightAlign ?? 8;
  const pixelOffset = locator.gimImageOffset ?? 0;

  const bpp = format === 4 ? 4 : format === 5 ? 8 : format === 3 ? 32 : 16;
  const rowBytesRaw = Math.ceil((width * bpp) / 8);
  const pitchBytes = Math.ceil(rowBytesRaw / pitchAlign) * pitchAlign;
  const alignedH = Math.ceil(height / heightAlign) * heightAlign;

  const linear = new Uint8Array(pitchBytes * alignedH);
  const linearView = new DataView(linear.buffer);

  let palColors: Uint8ClampedArray | null = null;
  let palCount = 0;
  if ((format === 4 || format === 5) && locator.gimPaletteOffset !== undefined) {
    palCount = Math.min(256, locator.gimPaletteCount ?? (format === 4 ? 16 : 256));
    const pFmt = locator.gimPaletteFormat ?? 3;
    const pBpp = pFmt === 3 ? 4 : 2;
    if (updatePalette) {
      const writable = new Uint8Array(targetBytes);
      const wView = new DataView(writable.buffer);
      const quantized = quantizeRgbaToPalette(rgba, palCount);
      for (let c = 0; c < palCount; c++) {
        const off = locator.gimPaletteOffset + c * pBpp;
        if (off + pBpp <= writable.length) {
          encodeGimColor(
            quantized[c * 4],
            quantized[c * 4 + 1],
            quantized[c * 4 + 2],
            quantized[c * 4 + 3],
            pFmt,
            wView,
            off
          );
        }
      }
      workingTarget = writable;
    }
    const readView = new DataView(workingTarget.buffer, workingTarget.byteOffset, workingTarget.byteLength);
    palColors = new Uint8ClampedArray(palCount * 4);
    for (let c = 0; c < palCount; c++) {
      const [r, g, b, a] = decodeGimColor(readView, locator.gimPaletteOffset + c * pBpp, pFmt);
      palColors[c * 4] = r;
      palColors[c * 4 + 1] = g;
      palColors[c * 4 + 2] = b;
      palColors[c * 4 + 3] = a;
    }
  }

  const view = new DataView(workingTarget.buffer, workingTarget.byteOffset, workingTarget.byteLength);
  const gimColorCache = palColors ? new Map<number, number>() : null;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const r = rgba[s], g = rgba[s + 1], b = rgba[s + 2], a = rgba[s + 3];
      if ((format === 4 || format === 5) && palColors) {
        const cacheKey = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
        let bestIdx = gimColorCache?.get(cacheKey);
        if (bestIdx === undefined) {
          bestIdx = 0;
          let bestDist = Infinity;
          for (let k = 0; k < palCount; k++) {
            const d = perceptualDistSq(
              r,
              g,
              b,
              a,
              palColors[k * 4],
              palColors[k * 4 + 1],
              palColors[k * 4 + 2],
              palColors[k * 4 + 3]
            );
            if (d < bestDist) {
              bestDist = d;
              bestIdx = k;
            }
          }
          gimColorCache?.set(cacheKey, bestIdx);
        }
        if (format === 5) {
          linear[y * pitchBytes + x] = bestIdx;
        } else {
          const bp = y * pitchBytes + (x >> 1);
          if ((x & 1) === 0) linear[bp] = (linear[bp] & 0xf0) | (bestIdx & 0x0f);
          else linear[bp] = (linear[bp] & 0x0f) | ((bestIdx & 0x0f) << 4);
        }
      } else {
        const bppBytes = format === 3 ? 4 : 2;
        encodeGimColor(r, g, b, a, format, linearView, y * pitchBytes + x * bppBytes);
      }
    }
  }

  const finalPixels = order === 1 ? pspSwizzle(linear, pitchBytes, height) : linear;
  const oldLen = locator.gimOldPixelLength ?? finalPixels.length;

  if (width === origWidth && height === origHeight && finalPixels.length <= oldLen) {
    const copy = new Uint8Array(workingTarget);
    copy.set(finalPixels.subarray(0, Math.min(finalPixels.length, copy.length - pixelOffset)), pixelOffset);
    return copy;
  }

  const delta = finalPixels.length - oldLen;
  const out = new Uint8Array(workingTarget.length + delta);
  out.set(workingTarget.subarray(0, pixelOffset), 0);
  out.set(finalPixels, pixelOffset);
  out.set(
    workingTarget.subarray(Math.min(workingTarget.length, pixelOffset + oldLen)),
    pixelOffset + finalPixels.length
  );

  const outView = new DataView(out.buffer);
  const chunkStart = locator.gimChunkStart;
  if (chunkStart !== undefined && chunkStart + 0x20 <= out.length) {
    const hdr = chunkStart + 16;
    outView.setUint16(hdr + 8, width, true);
    outView.setUint16(hdr + 10, height, true);

    // Adjust nextOff on ancestor container chunks and image chunk itself
    const oldEndOfChunk = chunkStart + view.getUint32(chunkStart + 8, true);
    const adjustAncestors = (pos: number, end: number) => {
      let p = pos;
      while (p + 16 <= end) {
        const t = view.getUint16(p, true);
        const oldNext = view.getUint32(p + 8, true);
        const childOff = view.getUint32(p + 12, true);
        if (oldNext === 0 || p + oldNext > end) break;
        if (p <= chunkStart && p + oldNext >= oldEndOfChunk) {
          outView.setUint32(p + 8, oldNext + delta, true);
          if (t === 0x02 || t === 0x03) {
            adjustAncestors(p + childOff, p + oldNext);
          }
        }
        p += oldNext;
      }
    };
    adjustAncestors(16, workingTarget.length);
  }

  return out;
}

async function encodePixelsForContainer(
  targetBytes: Uint8Array,
  image: DecodedGameImage,
  rgba: Uint8ClampedArray,
  targetWidth: number,
  targetHeight: number,
  overrideSwizzle?: boolean,
  swapRB?: boolean,
  paletteOverride?: ShpPaletteOverride,
  swapNibbles?: boolean,
  updatePalette = true
): Promise<Uint8Array> {
  const { width: origWidth, height: origHeight, containerKind, locator } = image;

  if (containerKind === 'shpi') {
    return encodePixelsForShp(
      targetBytes,
      rgba,
      targetWidth,
      targetHeight,
      origWidth,
      origHeight,
      locator,
      overrideSwizzle,
      swapRB,
      paletteOverride,
      swapNibbles,
      updatePalette
    );
  }
  if (containerKind === 'gim') {
    return encodePixelsForGim(
      targetBytes,
      rgba,
      targetWidth,
      targetHeight,
      origWidth,
      origHeight,
      locator,
      updatePalette
    );
  }
  if (containerKind === 'dds') {
    const dataOff = locator.ddsDataOffset ?? 128;
    const fmt = locator.ddsFormat ?? 'DXT5';
    let encoded: Uint8Array;
    if (fmt === 'DXT1' || fmt === 'DXT3' || fmt === 'DXT5') {
      encoded = encodeDXT(rgba, targetWidth, targetHeight, fmt);
    } else if (fmt === 'RGBA8888' || fmt === 'BGRA8888') {
      const isRgba = fmt === 'RGBA8888';
      encoded = new Uint8Array(targetWidth * targetHeight * 4);
      for (let p = 0; p < targetWidth * targetHeight; p++) {
        const d = p * 4;
        encoded[d] = isRgba ? rgba[p * 4] : rgba[p * 4 + 2];
        encoded[d + 1] = rgba[p * 4 + 1];
        encoded[d + 2] = isRgba ? rgba[p * 4 + 2] : rgba[p * 4];
        encoded[d + 3] = rgba[p * 4 + 3];
      }
    } else {
      encoded = new Uint8Array(targetWidth * targetHeight * 3);
      for (let p = 0; p < targetWidth * targetHeight; p++) {
        const d = p * 3;
        encoded[d] = rgba[p * 4 + 2];
        encoded[d + 1] = rgba[p * 4 + 1];
        encoded[d + 2] = rgba[p * 4];
      }
    }

    if (targetWidth === origWidth && targetHeight === origHeight && dataOff + encoded.length <= targetBytes.length) {
      const copy = new Uint8Array(targetBytes);
      copy.set(encoded, dataOff);
      return copy;
    }

    const out = new Uint8Array(dataOff + encoded.length);
    out.set(targetBytes.subarray(0, Math.min(dataOff, targetBytes.length)), 0);
    out.set(encoded, dataOff);
    const outView = new DataView(out.buffer);
    if (out.length >= 24) {
      outView.setUint32(12, targetHeight, true);
      outView.setUint32(16, targetWidth, true);
      outView.setUint32(20, encoded.length, true);
    }
    return out;
  }
  if (containerKind === 'tga') {
    const out = new Uint8Array(18 + targetWidth * targetHeight * 4);
    const view = new DataView(out.buffer);
    out[2] = 2;
    view.setUint16(12, targetWidth, true);
    view.setUint16(14, targetHeight, true);
    out[16] = 32;
    out[17] = 0x28;
    for (let p = 0; p < targetWidth * targetHeight; p++) {
      const d = 18 + p * 4;
      out[d] = rgba[p * 4 + 2];
      out[d + 1] = rgba[p * 4 + 1];
      out[d + 2] = rgba[p * 4];
      out[d + 3] = rgba[p * 4 + 3];
    }
    return out;
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Kanvas tidak tersedia.');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), targetWidth, targetHeight), 0, 0);
  const mime = locator.mime && locator.mime !== 'image/bmp' ? locator.mime : 'image/png';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.92));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('Gagal mengonversi gambar.');
  return new Uint8Array(await blob.arrayBuffer());
}

function patchEmbeddedContainerHeaders(
  updatedContainer: Uint8Array,
  oldContainerLen: number,
  embedOffset: number,
  oldSliceLen: number,
  newSliceLen: number
): void {
  if (newSliceLen === oldSliceLen) return;
  const view = new DataView(updatedContainer.buffer, updatedContainer.byteOffset, updatedContainer.byteLength);

  // Update EA ERTS / STRE total size header if present
  if (updatedContainer.length >= 12 && readAscii(updatedContainer, 0, 4) === 'ERTS') {
    const f4 = view.getUint32(4, true);
    if (f4 === oldContainerLen) view.setUint32(4, updatedContainer.length, true);
    else if (f4 === oldContainerLen - 8) view.setUint32(4, updatedContainer.length - 8, true);
    const f8 = view.getUint32(8, true);
    if (f8 === oldContainerLen) view.setUint32(8, updatedContainer.length, true);
  }

  // Update immediate 32-bit chunk-size prefix right before the embedded texture block if it matched oldSliceLen
  const scanStart = Math.max(0, embedOffset - 16);
  for (let p = scanStart; p + 4 <= embedOffset; p += 4) {
    if (view.getUint32(p, true) === oldSliceLen) {
      view.setUint32(p, newSliceLen, true);
    }
  }
}

export interface ReplaceImageResult {
  data: Uint8Array;
  wasRefPack: boolean;
  unpaddedCompressedSize: number;
  finalSize: number;
  originalSlotSize: number;
}

export async function replaceImageInEntryWithStats(
  originalEntryData: Uint8Array,
  image: DecodedGameImage,
  newImageFile: File,
  fitMode: 'stretch' | 'contain',
  recompressRefPack: boolean,
  overrideSwizzle?: boolean,
  swapRB?: boolean,
  paletteOverride?: ShpPaletteOverride,
  swapNibbles?: boolean,
  scaleMultiplier: 1 | 2 | 4 = 1,
  updatePalette = true,
  padToOriginalSlot = false,
  originalSlotSize?: number
): Promise<ReplaceImageResult> {
  const targetWidth = image.width * scaleMultiplier;
  const targetHeight = image.height * scaleMultiplier;
  const resizedRgba = await resizeImageToGameRgba(newImageFile, targetWidth, targetHeight, fitMode);

  const outerWasRefPack = isRefPackCompressed(originalEntryData);
  const outerPayload = outerWasRefPack
    ? decompressRefPack(originalEntryData) ?? originalEntryData
    : originalEntryData;
  const targetSlotSize =
    originalSlotSize && originalSlotSize > 0 ? originalSlotSize : originalEntryData.length;

  const { locator } = image;

  const finalizeOuter = (uncompressedPayload: Uint8Array): ReplaceImageResult => {
    if (outerWasRefPack && recompressRefPack) {
      const compressed = compressRefPack(uncompressedPayload);
      const unpaddedCompressedSize = compressed.length;
      let finalData = compressed;
      if (padToOriginalSlot && targetSlotSize > compressed.length) {
        const padded = new Uint8Array(targetSlotSize);
        padded.set(compressed, 0);
        finalData = padded;
      }
      return {
        data: finalData,
        wasRefPack: true,
        unpaddedCompressedSize,
        finalSize: finalData.length,
        originalSlotSize: targetSlotSize,
      };
    }
    return {
      data: uncompressedPayload,
      wasRefPack: outerWasRefPack,
      unpaddedCompressedSize: uncompressedPayload.length,
      finalSize: uncompressedPayload.length,
      originalSlotSize: targetSlotSize,
    };
  };

  if (image.wasNestedBig && locator.nestedArchive && locator.nestedEntryIndex !== undefined) {
    const nested = locator.nestedArchive;
    const subIdx = locator.nestedEntryIndex;
    const subEntry = nested.entries[subIdx];
    const subEntryBytes = subEntry.data ?? new Uint8Array(0);
    const subRaw = locator.nestedWasRefPack
      ? decompressRefPack(subEntryBytes) ?? subEntryBytes
      : subEntryBytes;

    let updatedSubRaw: Uint8Array;
    if (locator.layer === 'embedded') {
      const slice = subRaw.subarray(locator.offset, locator.offset + locator.length);
      const encodedSlice = await encodePixelsForContainer(
        slice,
        image,
        resizedRgba,
        targetWidth,
        targetHeight,
        overrideSwizzle,
        swapRB,
        paletteOverride,
        swapNibbles,
        updatePalette
      );
      updatedSubRaw = new Uint8Array(subRaw.length - slice.length + encodedSlice.length);
      updatedSubRaw.set(subRaw.subarray(0, locator.offset), 0);
      updatedSubRaw.set(encodedSlice, locator.offset);
      updatedSubRaw.set(subRaw.subarray(locator.offset + locator.length), locator.offset + encodedSlice.length);
      patchEmbeddedContainerHeaders(updatedSubRaw, subRaw.length, locator.offset, slice.length, encodedSlice.length);
    } else {
      updatedSubRaw = await encodePixelsForContainer(
        subRaw,
        image,
        resizedRgba,
        targetWidth,
        targetHeight,
        overrideSwizzle,
        swapRB,
        paletteOverride,
        swapNibbles,
        updatePalette
      );
    }

    const updatedSubFinal =
      locator.nestedWasRefPack && recompressRefPack ? compressRefPack(updatedSubRaw) : updatedSubRaw;

    const updatedNestedEntries = nested.entries.map((e, idx) =>
      idx === subIdx
        ? { ...e, data: updatedSubFinal, size: updatedSubFinal.length, status: 'modified' as const }
        : e
    );

    const nestedAlignment = detectArchiveAlignment(nested.entries, nested.headerEnd);
    const repackedNested = packBigArchive(updatedNestedEntries, {
      magic: nested.magic,
      alignment: nestedAlignment,
      sizeLittleEndian: nested.sizeLittleEndian,
      tocLittleEndian: nested.tocLittleEndian,
    });

    return finalizeOuter(repackedNested);
  }

  let updatedOuterPayload: Uint8Array;
  if (locator.layer === 'embedded') {
    const slice = outerPayload.subarray(locator.offset, locator.offset + locator.length);
    const encodedSlice = await encodePixelsForContainer(
      slice,
      image,
      resizedRgba,
      targetWidth,
      targetHeight,
      overrideSwizzle,
      swapRB,
      paletteOverride,
      swapNibbles,
      updatePalette
    );
    updatedOuterPayload = new Uint8Array(outerPayload.length - slice.length + encodedSlice.length);
    updatedOuterPayload.set(outerPayload.subarray(0, locator.offset), 0);
    updatedOuterPayload.set(encodedSlice, locator.offset);
    updatedOuterPayload.set(
      outerPayload.subarray(locator.offset + locator.length),
      locator.offset + encodedSlice.length
    );
    patchEmbeddedContainerHeaders(
      updatedOuterPayload,
      outerPayload.length,
      locator.offset,
      slice.length,
      encodedSlice.length
    );
  } else {
    updatedOuterPayload = await encodePixelsForContainer(
      outerPayload,
      image,
      resizedRgba,
      targetWidth,
      targetHeight,
      overrideSwizzle,
      swapRB,
      paletteOverride,
      swapNibbles,
      updatePalette
    );
  }

  return finalizeOuter(updatedOuterPayload);
}

export async function replaceImageInEntry(
  originalEntryData: Uint8Array,
  image: DecodedGameImage,
  newImageFile: File,
  fitMode: 'stretch' | 'contain',
  recompressRefPack: boolean,
  overrideSwizzle?: boolean,
  swapRB?: boolean,
  paletteOverride?: ShpPaletteOverride,
  swapNibbles?: boolean,
  scaleMultiplier: 1 | 2 | 4 = 1,
  updatePalette = true
): Promise<Uint8Array> {
  const result = await replaceImageInEntryWithStats(
    originalEntryData,
    image,
    newImageFile,
    fitMode,
    recompressRefPack,
    overrideSwizzle,
    swapRB,
    paletteOverride,
    swapNibbles,
    scaleMultiplier,
    updatePalette,
    false
  );
  return result.data;
}
