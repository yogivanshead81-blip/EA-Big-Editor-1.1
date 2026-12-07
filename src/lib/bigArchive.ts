export type BigMagic = 'BIGF' | 'BIG4' | 'BIG2';

export type EntryStatus = 'unchanged' | 'modified' | 'added' | 'deleted';

export interface BigEntry {
  id: string;
  name: string;
  originalName: string;
  offset: number;
  originalOffset: number;
  size: number;
  originalSize: number;
  data: Uint8Array | null;
  originalData: Uint8Array | null;
  status: EntryStatus;
}

export type ArchiveAlignment = 1 | 4 | 16 | 32 | 64 | 128 | 256 | 512 | 2048;

export interface BigArchive {
  fileName: string;
  magic: BigMagic;
  declaredSize: number;
  actualFileSize: number;
  headerEnd: number;
  sizeLittleEndian: boolean;
  tocLittleEndian: boolean;
  warnings: string[];
  entries: BigEntry[];
  sourceFile?: File;
}

export interface RepackOptions {
  magic: BigMagic;
  alignment: ArchiveAlignment;
  sizeLittleEndian: boolean;
  tocLittleEndian: boolean;
  preserveOriginalLayout?: boolean;
  splitPartSizeBytes?: number;
}

const ALIGNMENT_CANDIDATES: ArchiveAlignment[] = [2048, 512, 256, 128, 64, 32, 16, 4, 1];

export function detectArchiveAlignment(entries: BigEntry[], headerEnd?: number): ArchiveAlignment {
  const validOffsets: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.status !== 'added' && e.originalOffset > 0) {
      validOffsets.push(e.originalOffset);
    }
  }
  if (validOffsets.length === 0) {
    if (headerEnd && headerEnd >= 16) {
      for (const stride of ALIGNMENT_CANDIDATES) {
        if (headerEnd % stride === 0) return stride;
      }
    }
    return 4;
  }
  for (const stride of ALIGNMENT_CANDIDATES) {
    let allMatch = true;
    for (let i = 0; i < validOffsets.length; i++) {
      if (validOffsets[i] % stride !== 0) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return stride;
  }
  return 1;
}

const VALID_MAGICS: BigMagic[] = ['BIGF', 'BIG4', 'BIG2'];
const textDecoderUtf8 = new TextDecoder('utf-8', { fatal: false });
const textDecoderLatin1 = new TextDecoder('windows-1252', { fatal: false });
const textEncoderUtf8 = new TextEncoder();

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatHexOffset(offset: number): string {
  return `0x${offset.toString(16).toUpperCase().padStart(8, '0')}`;
}

export function getExtension(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const file = normalized.split('/').pop() ?? '';
  const dot = file.lastIndexOf('.');
  if (dot <= 0) return '';
  return file.slice(dot + 1).toLowerCase();
}

export function getBaseName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.split('/').pop() ?? path;
}

export function isRefPackCompressed(data: Uint8Array): boolean {
  if (data.length < 5) return false;
  return (data[0] === 0x10 || data[0] === 0x90) && data[1] === 0xfb;
}

export function decompressRefPack(src: Uint8Array): Uint8Array | null {
  if (!isRefPackCompressed(src)) return null;
  try {
    let pos = 0;
    const header = (src[pos] << 8) | src[pos + 1];
    pos += 2;
    const fourByteSize = (header & 0x8000) !== 0;
    if ((header & 0x0100) !== 0) {
      // Compressed size field present
      pos += fourByteSize ? 4 : 3;
    }
    let outLen = 0;
    const sizeBytes = fourByteSize ? 4 : 3;
    if (pos + sizeBytes > src.length) return null;
    for (let i = 0; i < sizeBytes; i++) {
      outLen = (outLen << 8) | src[pos++];
    }
    if (outLen <= 0 || outLen > 64 * 1024 * 1024) return null;

    const dst = new Uint8Array(outLen);
    let outPos = 0;

    while (pos < src.length && outPos < outLen) {
      const b0 = src[pos++];
      if ((b0 & 0x80) === 0) {
        // 2-byte command: 0DDRRPPP
        if (pos >= src.length) break;
        const b1 = src[pos++];
        const proc = b0 & 0x03;
        const refLen = ((b0 >> 2) & 0x07) + 3;
        const refDist = (((b0 >> 5) & 0x03) << 8) + b1 + 1;
        for (let i = 0; i < proc && pos < src.length && outPos < outLen; i++) {
          dst[outPos++] = src[pos++];
        }
        for (let i = 0; i < refLen && outPos < outLen; i++) {
          dst[outPos] = outPos >= refDist ? dst[outPos - refDist] : 0;
          outPos++;
        }
      } else if ((b0 & 0x40) === 0) {
        // 3-byte command: 10RRRRRR
        if (pos + 1 >= src.length) break;
        const b1 = src[pos++];
        const b2 = src[pos++];
        const proc = (b1 >> 6) & 0x03;
        const refLen = (b0 & 0x3f) + 4;
        const refDist = ((b1 & 0x3f) << 8) + b2 + 1;
        for (let i = 0; i < proc && pos < src.length && outPos < outLen; i++) {
          dst[outPos++] = src[pos++];
        }
        for (let i = 0; i < refLen && outPos < outLen; i++) {
          dst[outPos] = outPos >= refDist ? dst[outPos - refDist] : 0;
          outPos++;
        }
      } else if ((b0 & 0x20) === 0) {
        // 4-byte command: 110DRRPP
        if (pos + 2 >= src.length) break;
        const b1 = src[pos++];
        const b2 = src[pos++];
        const b3 = src[pos++];
        const proc = b0 & 0x03;
        const refLen = (((b0 >> 2) & 0x03) << 8) + b3 + 5;
        const refDist = (((b0 >> 4) & 0x01) << 16) + (b1 << 8) + b2 + 1;
        for (let i = 0; i < proc && pos < src.length && outPos < outLen; i++) {
          dst[outPos++] = src[pos++];
        }
        for (let i = 0; i < refLen && outPos < outLen; i++) {
          dst[outPos] = outPos >= refDist ? dst[outPos - refDist] : 0;
          outPos++;
        }
      } else {
        // 1-byte literal or stop command: 111PPPPP
        if (b0 >= 0xfc) {
          const rem = b0 & 0x03;
          for (let i = 0; i < rem && pos < src.length && outPos < outLen; i++) {
            dst[outPos++] = src[pos++];
          }
          break;
        }
        const proc = ((b0 & 0x1f) + 1) * 4;
        for (let i = 0; i < proc && pos < src.length && outPos < outLen; i++) {
          dst[outPos++] = src[pos++];
        }
      }
    }
    return dst.subarray(0, outPos);
  } catch {
    return null;
  }
}

export function compressRefPack(src: Uint8Array): Uint8Array {
  const len = src.length;
  let out = new Uint8Array(Math.max(256, Math.min(len + 64, 65536)));
  let outPos = 0;

  const ensure = (extra: number) => {
    if (outPos + extra <= out.length) return;
    let nextLen = out.length * 2;
    while (nextLen < outPos + extra) nextLen *= 2;
    const grown = new Uint8Array(nextLen);
    grown.set(out.subarray(0, outPos));
    out = grown;
  };

  const push1 = (a: number) => {
    ensure(1);
    out[outPos++] = a;
  };
  const push2 = (a: number, b: number) => {
    ensure(2);
    out[outPos++] = a;
    out[outPos++] = b;
  };
  const push3 = (a: number, b: number, c: number) => {
    ensure(3);
    out[outPos++] = a;
    out[outPos++] = b;
    out[outPos++] = c;
  };
  const push4 = (a: number, b: number, c: number, d: number) => {
    ensure(4);
    out[outPos++] = a;
    out[outPos++] = b;
    out[outPos++] = c;
    out[outPos++] = d;
  };

  // Use 0x90FB for >= 16MB, otherwise standard 0x10FB
  const useFourByteSize = len >= 0x1000000;
  push2(useFourByteSize ? 0x90 : 0x10, 0xfb);
  if (useFourByteSize) {
    push2((len >>> 24) & 0xff, (len >>> 16) & 0xff);
    push2((len >>> 8) & 0xff, len & 0xff);
  } else {
    push3((len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff);
  }

  // Full 128 KB sliding window hash-indexed LZ77 (supports 2-byte, 3-byte, and 4-byte RefPack commands)
  const MAX_DIST = 131072;
  const MAX_LEN = 1028;
  const MAX_CHAIN = 128;
  const head = new Int32Array(65536).fill(-1);
  const prev = new Int32Array(len).fill(-1);

  const hash3 = (i: number) =>
    ((src[i] << 8) ^ (src[i + 1] << 4) ^ src[i + 2]) & 0xffff;

  const insertHash = (i: number) => {
    if (i + 3 <= len) {
      const h = hash3(i);
      prev[i] = head[h];
      head[h] = i;
    }
  };

  const findBestMatch = (pos: number): { len: number; dist: number; savings: number } => {
    if (pos + 3 > len) return { len: 0, dist: 0, savings: 0 };
    const h = hash3(pos);
    let matchPos = head[h];
    let steps = 0;
    const minPos = Math.max(0, pos - MAX_DIST);
    const maxPossible = Math.min(MAX_LEN, len - pos);
    const b0 = src[pos];
    const b1 = src[pos + 1];
    const b2 = src[pos + 2];

    let bestLen = 0;
    let bestDist = 0;
    let bestSavings = 0;

    while (matchPos >= minPos && steps < MAX_CHAIN) {
      const dist = pos - matchPos;
      if (src[matchPos] === b0 && src[matchPos + 1] === b1 && src[matchPos + 2] === b2) {
        let mLen = 3;
        while (mLen < maxPossible && src[matchPos + mLen] === src[pos + mLen]) {
          mLen++;
        }

        let cmdBytes = 0;
        let usedLen = mLen;
        if (dist <= 1024 && mLen >= 3) {
          if (mLen <= 10) {
            cmdBytes = 2;
          } else if (mLen <= 67) {
            cmdBytes = 3;
          } else {
            cmdBytes = 4;
          }
        } else if (dist <= 16384 && mLen >= 4) {
          if (mLen <= 67) {
            cmdBytes = 3;
          } else {
            cmdBytes = 4;
          }
        } else if (mLen >= 5) {
          cmdBytes = 4;
        }

        if (cmdBytes > 0) {
          const savings = usedLen - cmdBytes;
          if (savings > bestSavings || (savings === bestSavings && usedLen > bestLen)) {
            bestSavings = savings;
            bestLen = usedLen;
            bestDist = dist;
            if (bestLen === maxPossible && bestSavings >= 64) break;
          }
        }
      }
      matchPos = prev[matchPos];
      steps++;
    }

    return { len: bestLen, dist: bestDist, savings: bestSavings };
  };

  let pos = 0;
  let literalStart = 0;

  const flushLiterals = (endPos: number) => {
    let cur = literalStart;
    while (endPos - cur >= 4) {
      const blocks = Math.min(28, Math.floor((endPos - cur) / 4));
      const byteCount = blocks * 4;
      ensure(1 + byteCount);
      out[outPos++] = 0xe0 + (blocks - 1);
      out.set(src.subarray(cur, cur + byteCount), outPos);
      outPos += byteCount;
      cur += byteCount;
    }
    literalStart = cur;
  };

  while (pos < len) {
    let best = findBestMatch(pos);
    insertHash(pos);

    if (best.savings >= 1 && best.len >= 3) {
      // 1-byte lazy match lookahead when match isn't already huge
      if (best.savings < 24 && pos + 1 < len) {
        const nextMatch = findBestMatch(pos + 1);
        if (nextMatch.savings >= best.savings + 2) {
          if (pos - literalStart >= 112) {
            flushLiterals(pos);
          }
          pos++;
          continue;
        }
      }

      flushLiterals(pos);
      const remLit = pos - literalStart; // 0..3

      if (best.dist <= 1024 && best.len <= 10) {
        const d = best.dist - 1;
        const b0 = (((d >> 8) & 0x03) << 5) | (((best.len - 3) & 0x07) << 2) | (remLit & 0x03);
        const b1 = d & 0xff;
        push2(b0, b1);
      } else if (best.dist <= 16384 && best.len >= 4 && best.len <= 67) {
        const d = best.dist - 1;
        const b0 = 0x80 | ((best.len - 4) & 0x3f);
        const b1 = ((remLit & 0x03) << 6) | ((d >> 8) & 0x3f);
        const b2 = d & 0xff;
        push3(b0, b1, b2);
      } else if (best.dist <= MAX_DIST && best.len >= 5 && best.len <= MAX_LEN) {
        const d = best.dist - 1;
        const l = best.len - 5;
        const b0 = 0xc0 | (((d >> 16) & 0x01) << 4) | (((l >> 8) & 0x03) << 2) | (remLit & 0x03);
        const b1 = (d >> 8) & 0xff;
        const b2 = d & 0xff;
        const b3 = l & 0xff;
        push4(b0, b1, b2, b3);
      } else {
        pos++;
        continue;
      }

      if (remLit > 0) {
        ensure(remLit);
        out.set(src.subarray(literalStart, literalStart + remLit), outPos);
        outPos += remLit;
      }

      for (let k = 1; k < best.len; k++) {
        insertHash(pos + k);
      }
      pos += best.len;
      literalStart = pos;
    } else {
      if (pos - literalStart >= 112) {
        flushLiterals(pos);
      }
      pos++;
    }
  }

  flushLiterals(len);
  const rem = len - literalStart; // 0..3
  push1(0xfc + rem);
  if (rem > 0) {
    ensure(rem);
    out.set(src.subarray(literalStart, literalStart + rem), outPos);
    outPos += rem;
  }

  return out.slice(0, outPos);
}

export function isLikelyText(data: Uint8Array, path: string): boolean {
  const ext = getExtension(path);
  const textExts = new Set([
    'ini', 'txt', 'xml', 'json', 'lua', 'cfg', 'conf', 'csv', 'tsv',
    'inc', 'wnd', 'str', 'map', 'fx', 'hlsl', 'glsl', 'py', 'js', 'ts',
    'html', 'css', 'md', 'log', 'bat', 'sh', 'yaml', 'yml', 'def', 'lst',
  ]);
  if (textExts.has(ext) && !isRefPackCompressed(data)) {
    return true;
  }
  if (data.length === 0) return true;
  const sampleLen = Math.min(data.length, 4096);
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = data[i];
    if (b === 0) return false;
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) {
      controlCount++;
    }
  }
  return controlCount / sampleLen < 0.02;
}

export type EntryKind = 'text' | 'image' | 'audio' | 'refpack' | 'binary';

export function detectEntryKind(data: Uint8Array | null, path: string): EntryKind {
  if (data && isRefPackCompressed(data)) return 'refpack';
  const ext = getExtension(path);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) return 'image';
  if (['wav', 'mp3', 'ogg', 'flac', 'aac', 'm4a'].includes(ext)) return 'audio';
  if (!data) {
    if (['ini', 'txt', 'xml', 'json', 'cfg', 'csv', 'lua', 'str', 'dat', 'log', 'yaml', 'yml'].includes(ext)) {
      return 'text';
    }
    return 'binary';
  }
  // Check image magic bytes
  if (data.length >= 4) {
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image';
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image';
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return 'audio';
  }
  if (isLikelyText(data, path)) return 'text';
  return 'binary';
}

export function decodeText(data: Uint8Array): { text: string; encoding: 'utf-8' | 'windows-1252' } {
  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
    return { text: strictUtf8.decode(data), encoding: 'utf-8' };
  } catch {
    return { text: textDecoderLatin1.decode(data), encoding: 'windows-1252' };
  }
}

export function encodeText(text: string): Uint8Array {
  return textEncoderUtf8.encode(text);
}

function parseHeaderMetadata(bytes: Uint8Array, totalFileSize: number) {
  if (bytes.byteLength < 16) {
    throw new Error('File terlalu kecil (kurang dari 16 byte) untuk menjadi arsip EA .big yang valid.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magicStr = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);

  if (!VALID_MAGICS.includes(magicStr as BigMagic)) {
    throw new Error(
      `Signature header tidak dikenali ("${magicStr.replace(/[^\x20-\x7E]/g, '?')}"). File arsip EA .big harus diawali BIGF, BIG4, atau BIG2.`
    );
  }

  const magic = magicStr as BigMagic;
  const warnings: string[] = [];

  // EA BIGF/BIG4 standard stores archiveSize at 0x04 as Little-Endian,
  // while numFiles (0x08), headerEnd (0x0C), and entry offsets/sizes are Big-Endian.
  const sizeLE = view.getUint32(4, true);
  const sizeBE = view.getUint32(4, false);
  const diffLE = Math.abs(sizeLE - totalFileSize);
  const diffBE = Math.abs(sizeBE - totalFileSize);
  const sizeLittleEndian = diffLE <= diffBE;
  const declaredSize = sizeLittleEndian ? sizeLE : sizeBE;

  const numFilesBE = view.getUint32(8, false);
  const numFilesLE = view.getUint32(8, true);

  let tocLittleEndian = false;
  if (numFilesBE > 500000 && numFilesLE > 0 && numFilesLE <= 500000) {
    tocLittleEndian = true;
  }

  const numFiles = tocLittleEndian ? numFilesLE : numFilesBE;
  const headerEnd = view.getUint32(12, tocLittleEndian);

  if (numFiles > 500000) {
    throw new Error(`Jumlah entri pada header (${numFiles}) tidak valid atau file arsip rusak.`);
  }

  if (declaredSize !== totalFileSize) {
    warnings.push(
      `Ukuran file pada header (${formatBytes(declaredSize)}) berbeda dari ukuran file aktual (${formatBytes(totalFileSize)}).`
    );
  }

  return {
    magic,
    warnings,
    sizeLittleEndian,
    declaredSize,
    tocLittleEndian,
    numFiles,
    headerEnd,
  };
}

export function parseBigArchive(input: ArrayBuffer | Uint8Array, fileName: string): BigArchive {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const meta = parseHeaderMetadata(bytes, bytes.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const entries: BigEntry[] = [];
  let cursor = 16;

  for (let i = 0; i < meta.numFiles; i++) {
    if (cursor + 9 > bytes.byteLength) {
      meta.warnings.push(`Tabel direktori terpotong pada entri ke-${i + 1} dari ${meta.numFiles}.`);
      break;
    }

    const offset = view.getUint32(cursor, meta.tocLittleEndian);
    const size = view.getUint32(cursor + 4, meta.tocLittleEndian);
    cursor += 8;

    const nameStart = cursor;
    while (cursor < bytes.byteLength && bytes[cursor] !== 0) {
      cursor++;
    }
    if (cursor >= bytes.byteLength) {
      meta.warnings.push(`Nama berkas pada entri ke-${i + 1} tidak memiliki null-terminator.`);
      break;
    }

    const nameBytes = bytes.subarray(nameStart, cursor);
    const name = textDecoderUtf8.decode(nameBytes);
    cursor++; // skip null terminator

    let entryData: Uint8Array;
    if (offset + size <= bytes.byteLength) {
      entryData = bytes.subarray(offset, offset + size);
    } else if (offset < bytes.byteLength) {
      const available = bytes.byteLength - offset;
      entryData = bytes.subarray(offset, bytes.byteLength);
      meta.warnings.push(`Data berkas "${name}" terpotong (${available} dari ${size} byte tersedia).`);
    } else {
      entryData = new Uint8Array(0);
      meta.warnings.push(`Offset berkas "${name}" (${formatHexOffset(offset)}) melebihi ukuran arsip.`);
    }

    entries.push({
      id: `entry-${i}-${name}`,
      name,
      originalName: name,
      offset,
      originalOffset: offset,
      size: entryData.length,
      originalSize: entryData.length,
      data: entryData,
      originalData: entryData,
      status: 'unchanged',
    });
  }

  return {
    fileName,
    magic: meta.magic,
    declaredSize: meta.declaredSize,
    actualFileSize: bytes.byteLength,
    headerEnd: meta.headerEnd,
    sizeLittleEndian: meta.sizeLittleEndian,
    tocLittleEndian: meta.tocLittleEndian,
    warnings: meta.warnings,
    entries,
  };
}

export async function parseBigArchiveFromFile(file: File): Promise<BigArchive> {
  if (file.size < 16) {
    throw new Error('File terlalu kecil (kurang dari 16 byte) untuk menjadi arsip EA .big yang valid.');
  }

  let readLimit = Math.min(file.size, 128 * 1024);
  let tocBytes = new Uint8Array(await file.slice(0, readLimit).arrayBuffer());
  const meta = parseHeaderMetadata(tocBytes, file.size);

  if (
    meta.headerEnd > readLimit &&
    meta.headerEnd <= file.size &&
    meta.headerEnd <= 32 * 1024 * 1024
  ) {
    readLimit = Math.min(file.size, meta.headerEnd);
    tocBytes = new Uint8Array(await file.slice(0, readLimit).arrayBuffer());
  }

  let entries: BigEntry[] = [];
  let warnings = [...meta.warnings];

  while (true) {
    const view = new DataView(tocBytes.buffer, tocBytes.byteOffset, tocBytes.byteLength);
    entries = [];
    warnings = [...meta.warnings];
    let cursor = 16;
    let truncatedDueToWindow = false;

    for (let i = 0; i < meta.numFiles; i++) {
      if (cursor + 9 > tocBytes.byteLength) {
        if (readLimit < file.size && readLimit < 32 * 1024 * 1024) {
          truncatedDueToWindow = true;
          break;
        }
        warnings.push(`Tabel direktori terpotong pada entri ke-${i + 1} dari ${meta.numFiles}.`);
        break;
      }

      const offset = view.getUint32(cursor, meta.tocLittleEndian);
      const rawSize = view.getUint32(cursor + 4, meta.tocLittleEndian);
      cursor += 8;

      const nameStart = cursor;
      while (cursor < tocBytes.byteLength && tocBytes[cursor] !== 0) {
        cursor++;
      }
      if (cursor >= tocBytes.byteLength) {
        if (readLimit < file.size && readLimit < 32 * 1024 * 1024) {
          truncatedDueToWindow = true;
          break;
        }
        warnings.push(`Nama berkas pada entri ke-${i + 1} tidak memiliki null-terminator.`);
        break;
      }

      const name = textDecoderUtf8.decode(tocBytes.subarray(nameStart, cursor));
      cursor++;

      let actualLen = rawSize;
      if (offset >= file.size) {
        actualLen = 0;
        warnings.push(`Offset berkas "${name}" (${formatHexOffset(offset)}) melebihi ukuran arsip.`);
      } else if (offset + rawSize > file.size) {
        actualLen = file.size - offset;
        warnings.push(`Data berkas "${name}" terpotong (${actualLen} dari ${rawSize} byte tersedia).`);
      }

      entries.push({
        id: `entry-${i}-${name}`,
        name,
        originalName: name,
        offset,
        originalOffset: offset,
        size: actualLen,
        originalSize: actualLen,
        data: null,
        originalData: null,
        status: 'unchanged',
      });
    }

    if (!truncatedDueToWindow) break;
    readLimit = Math.min(file.size, Math.min(32 * 1024 * 1024, readLimit * 2));
    tocBytes = new Uint8Array(await file.slice(0, readLimit).arrayBuffer());
  }

  return {
    fileName: file.name,
    magic: meta.magic,
    declaredSize: meta.declaredSize,
    actualFileSize: file.size,
    headerEnd: meta.headerEnd,
    sizeLittleEndian: meta.sizeLittleEndian,
    tocLittleEndian: meta.tocLittleEndian,
    warnings,
    entries,
    sourceFile: file,
  };
}

export async function readBigEntryData(archive: BigArchive, entry: BigEntry): Promise<Uint8Array> {
  if (entry.data !== null) {
    return entry.data;
  }
  if (!archive.sourceFile || entry.originalSize <= 0 || entry.originalOffset >= archive.sourceFile.size) {
    return new Uint8Array(0);
  }
  const end = Math.min(archive.sourceFile.size, entry.originalOffset + entry.originalSize);
  const buffer = await archive.sourceFile.slice(entry.originalOffset, end).arrayBuffer();
  return new Uint8Array(buffer);
}

function alignUp(value: number, alignment: number): number {
  if (alignment <= 1) return value;
  const rem = value % alignment;
  return rem === 0 ? value : value + (alignment - rem);
}

function toBlobPart(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return bytes.slice();
}

export function packBigArchive(entries: BigEntry[], options: RepackOptions): Uint8Array {
  const activeEntries = entries.filter((e) => e.status !== 'deleted');
  const encodedNames = activeEntries.map((e) => textEncoderUtf8.encode(e.name));

  let tocBytes = 0;
  for (const nameBuf of encodedNames) {
    tocBytes += 8 + nameBuf.length + 1;
  }

  const rawHeaderEnd = 16 + tocBytes;
  const headerEnd = alignUp(rawHeaderEnd, options.alignment);

  let currentOffset = headerEnd;
  const plannedOffsets: number[] = [];

  for (let i = 0; i < activeEntries.length; i++) {
    currentOffset = alignUp(currentOffset, options.alignment);
    plannedOffsets.push(currentOffset);
    currentOffset += activeEntries[i].data ? activeEntries[i].data!.length : activeEntries[i].size;
  }

  const totalSize = options.alignment >= 16 ? alignUp(currentOffset, options.alignment) : currentOffset;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  for (let i = 0; i < 4; i++) {
    output[i] = options.magic.charCodeAt(i);
  }

  view.setUint32(4, totalSize, options.sizeLittleEndian);
  view.setUint32(8, activeEntries.length, options.tocLittleEndian);
  view.setUint32(12, headerEnd, options.tocLittleEndian);

  let cursor = 16;
  for (let i = 0; i < activeEntries.length; i++) {
    const entry = activeEntries[i];
    const nameBuf = encodedNames[i];
    const entryOffset = plannedOffsets[i];
    const payload = entry.data ?? new Uint8Array(0);

    view.setUint32(cursor, entryOffset, options.tocLittleEndian);
    view.setUint32(cursor + 4, payload.length, options.tocLittleEndian);
    cursor += 8;

    output.set(nameBuf, cursor);
    cursor += nameBuf.length;
    output[cursor++] = 0;

    output.set(payload, entryOffset);
  }

  return output;
}

const SHARED_ZERO_PAD_64K = new Uint8Array(65536);

function pushZeroGap(parts: BlobPart[], gapLength: number, padCache: Map<number, Uint8Array<ArrayBuffer>>) {
  if (gapLength <= 0) return;
  if (gapLength <= 4096) {
    let arr = padCache.get(gapLength);
    if (!arr) {
      arr = new Uint8Array(gapLength);
      padCache.set(gapLength, arr);
    }
    parts.push(arr);
    return;
  }
  let remaining = gapLength;
  while (remaining > 0) {
    const chunk = Math.min(remaining, SHARED_ZERO_PAD_64K.length);
    parts.push(
      chunk === SHARED_ZERO_PAD_64K.length
        ? SHARED_ZERO_PAD_64K
        : SHARED_ZERO_PAD_64K.subarray(0, chunk)
    );
    remaining -= chunk;
  }
}

export function canPreserveOriginalLayout(archive: BigArchive, rawHeaderEnd: number): boolean {
  const active = archive.entries.filter((e) => e.status !== 'deleted');
  if (active.length !== archive.entries.length) return false;
  if (rawHeaderEnd > archive.headerEnd) return false;
  let prevEnd = archive.headerEnd;
  for (let i = 0; i < active.length; i++) {
    const e = active[i];
    if (e.status === 'added') return false;
    const len = e.data ? e.data.length : e.size;
    if (e.originalOffset < prevEnd) return false;
    if (e.originalSize > 0 && len > e.originalSize) {
      // Check if extra bytes still fit before next entry's originalOffset
      const nextOffset = i + 1 < active.length ? active[i + 1].originalOffset : archive.actualFileSize;
      if (e.originalOffset + len > nextOffset) return false;
    }
    prevEnd = e.originalOffset + len;
  }
  return active.length > 0 && prevEnd <= archive.actualFileSize;
}

export interface RepackProgress {
  step: 'preparing' | 'layout' | 'building' | 'finalizing';
  label: string;
  percent: number;
  processedEntries?: number;
  totalEntries?: number;
  totalBytes?: number;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function packBigArchiveBlob(archive: BigArchive, options: RepackOptions): Blob {
  const activeEntries = archive.entries.filter((e) => e.status !== 'deleted');
  const encodedNames = activeEntries.map((e) => textEncoderUtf8.encode(e.name));

  let tocBytes = 0;
  for (const nameBuf of encodedNames) {
    tocBytes += 8 + nameBuf.length + 1;
  }

  const rawHeaderEnd = 16 + tocBytes;
  const useInPlaceLayout =
    !!options.preserveOriginalLayout && canPreserveOriginalLayout(archive, rawHeaderEnd);

  const alignedHeaderEnd = alignUp(rawHeaderEnd, options.alignment);
  const preserveSaneHeaderEnd =
    archive.headerEnd >= rawHeaderEnd &&
    archive.headerEnd <= archive.actualFileSize &&
    archive.headerEnd % options.alignment === 0 &&
    archive.headerEnd - rawHeaderEnd <= 65536;

  const headerEnd = useInPlaceLayout
    ? archive.headerEnd
    : preserveSaneHeaderEnd
    ? archive.headerEnd
    : alignedHeaderEnd;

  let currentOffset = headerEnd;
  const plannedOffsets: number[] = [];

  for (let i = 0; i < activeEntries.length; i++) {
    if (useInPlaceLayout) {
      const off = activeEntries[i].originalOffset;
      plannedOffsets.push(off);
      const entryLen = activeEntries[i].data ? activeEntries[i].data!.length : activeEntries[i].size;
      currentOffset = Math.max(currentOffset, off + entryLen);
    } else {
      currentOffset = alignUp(currentOffset, options.alignment);
      plannedOffsets.push(currentOffset);
      const entryLen = activeEntries[i].data ? activeEntries[i].data!.length : activeEntries[i].size;
      currentOffset += entryLen;
    }
  }

  const totalSize = useInPlaceLayout
    ? Math.max(archive.actualFileSize, currentOffset)
    : options.alignment >= 16 || archive.actualFileSize % options.alignment === 0
    ? alignUp(currentOffset, options.alignment)
    : currentOffset;

  const headerBuf = new Uint8Array(headerEnd);
  const view = new DataView(headerBuf.buffer);

  for (let i = 0; i < 4; i++) {
    headerBuf[i] = options.magic.charCodeAt(i);
  }

  view.setUint32(4, totalSize, options.sizeLittleEndian);
  view.setUint32(8, activeEntries.length, options.tocLittleEndian);
  view.setUint32(12, headerEnd, options.tocLittleEndian);

  const parts: BlobPart[] = [headerBuf];
  const padCache = new Map<number, Uint8Array<ArrayBuffer>>();
  let writePos = headerEnd;
  let cursor = 16;

  for (let i = 0; i < activeEntries.length; i++) {
    const entry = activeEntries[i];
    const nameBuf = encodedNames[i];
    const entryOffset = plannedOffsets[i];
    const entryLen = entry.data ? entry.data.length : entry.size;

    view.setUint32(cursor, entryOffset, options.tocLittleEndian);
    view.setUint32(cursor + 4, entryLen, options.tocLittleEndian);
    cursor += 8;

    headerBuf.set(nameBuf, cursor);
    cursor += nameBuf.length;
    headerBuf[cursor++] = 0;

    if (entryOffset > writePos) {
      pushZeroGap(parts, entryOffset - writePos, padCache);
      writePos = entryOffset;
    }

    if (entry.data !== null) {
      parts.push(toBlobPart(entry.data));
    } else if (archive.sourceFile && entry.originalSize > 0) {
      const end = Math.min(archive.sourceFile.size, entry.originalOffset + entry.originalSize);
      parts.push(archive.sourceFile.slice(entry.originalOffset, end));
    }
    writePos += entryLen;
  }

  if (totalSize > writePos) {
    pushZeroGap(parts, totalSize - writePos, padCache);
  }

  return new Blob(parts, { type: 'application/octet-stream' });
}

export async function packBigArchiveBlobAsync(
  archive: BigArchive,
  options: RepackOptions,
  onProgress?: (progress: RepackProgress) => void
): Promise<Blob> {
  const activeEntries = archive.entries.filter((e) => e.status !== 'deleted');
  const totalCount = activeEntries.length;

  onProgress?.({
    step: 'layout',
    label: `Menyusun direktori & alignment (${totalCount.toLocaleString('id-ID')} berkas)...`,
    percent: 10,
    processedEntries: 0,
    totalEntries: totalCount,
  });
  await yieldToUi();

  const encodedNames: Uint8Array[] = new Array(totalCount);
  let tocBytes = 0;
  for (let i = 0; i < totalCount; i++) {
    const buf = textEncoderUtf8.encode(activeEntries[i].name);
    encodedNames[i] = buf;
    tocBytes += 8 + buf.length + 1;
    if (i > 0 && i % 3000 === 0) {
      await yieldToUi();
    }
  }

  const rawHeaderEnd = 16 + tocBytes;
  const useInPlaceLayout =
    !!options.preserveOriginalLayout && canPreserveOriginalLayout(archive, rawHeaderEnd);

  const alignedHeaderEnd = alignUp(rawHeaderEnd, options.alignment);
  const preserveSaneHeaderEnd =
    archive.headerEnd >= rawHeaderEnd &&
    archive.headerEnd <= archive.actualFileSize &&
    archive.headerEnd % options.alignment === 0 &&
    archive.headerEnd - rawHeaderEnd <= 65536;

  const headerEnd = useInPlaceLayout
    ? archive.headerEnd
    : preserveSaneHeaderEnd
    ? archive.headerEnd
    : alignedHeaderEnd;

  let currentOffset = headerEnd;
  const plannedOffsets: number[] = new Array(totalCount);

  for (let i = 0; i < totalCount; i++) {
    if (useInPlaceLayout) {
      const off = activeEntries[i].originalOffset;
      plannedOffsets[i] = off;
      const entryLen = activeEntries[i].data ? activeEntries[i].data!.length : activeEntries[i].size;
      currentOffset = Math.max(currentOffset, off + entryLen);
    } else {
      currentOffset = alignUp(currentOffset, options.alignment);
      plannedOffsets[i] = currentOffset;
      const entryLen = activeEntries[i].data ? activeEntries[i].data!.length : activeEntries[i].size;
      currentOffset += entryLen;
    }
  }

  const totalSize = useInPlaceLayout
    ? Math.max(archive.actualFileSize, currentOffset)
    : options.alignment >= 16 || archive.actualFileSize % options.alignment === 0
    ? alignUp(currentOffset, options.alignment)
    : currentOffset;

  onProgress?.({
    step: 'layout',
    label: `Menyusun direktori & alignment (${formatBytes(totalSize)})`,
    percent: 25,
    processedEntries: 0,
    totalEntries: totalCount,
    totalBytes: totalSize,
  });
  await yieldToUi();

  const headerBuf = new Uint8Array(headerEnd);
  const view = new DataView(headerBuf.buffer);

  for (let i = 0; i < 4; i++) {
    headerBuf[i] = options.magic.charCodeAt(i);
  }

  view.setUint32(4, totalSize, options.sizeLittleEndian);
  view.setUint32(8, totalCount, options.tocLittleEndian);
  view.setUint32(12, headerEnd, options.tocLittleEndian);

  const parts: BlobPart[] = [headerBuf];
  const padCache = new Map<number, Uint8Array<ArrayBuffer>>();
  let writePos = headerEnd;
  let cursor = 16;

  const batchSize = totalCount > 2000 ? 600 : 250;

  for (let i = 0; i < totalCount; i++) {
    const entry = activeEntries[i];
    const nameBuf = encodedNames[i];
    const entryOffset = plannedOffsets[i];
    const entryLen = entry.data ? entry.data.length : entry.size;

    view.setUint32(cursor, entryOffset, options.tocLittleEndian);
    view.setUint32(cursor + 4, entryLen, options.tocLittleEndian);
    cursor += 8;

    headerBuf.set(nameBuf, cursor);
    cursor += nameBuf.length;
    headerBuf[cursor++] = 0;

    if (entryOffset > writePos) {
      pushZeroGap(parts, entryOffset - writePos, padCache);
      writePos = entryOffset;
    }

    if (entry.data !== null) {
      parts.push(toBlobPart(entry.data));
    } else if (archive.sourceFile && entry.originalSize > 0) {
      const end = Math.min(archive.sourceFile.size, entry.originalOffset + entry.originalSize);
      parts.push(archive.sourceFile.slice(entry.originalOffset, end));
    }
    writePos += entryLen;

    if ((i + 1) % batchSize === 0 || i === totalCount - 1) {
      const pct = 25 + Math.round(((i + 1) / Math.max(1, totalCount)) * 65);
      onProgress?.({
        step: 'building',
        label: `Menyiapkan file unduhan... ${pct}%`,
        percent: pct,
        processedEntries: i + 1,
        totalEntries: totalCount,
        totalBytes: totalSize,
      });
      await yieldToUi();
    }
  }

  if (totalSize > writePos) {
    pushZeroGap(parts, totalSize - writePos, padCache);
  }

  onProgress?.({
    step: 'finalizing',
    label: `Menyiapkan file unduhan (${formatBytes(totalSize)})... 95%`,
    percent: 95,
    processedEntries: totalCount,
    totalEntries: totalCount,
    totalBytes: totalSize,
  });
  await yieldToUi();

  const blob = new Blob(parts, { type: 'application/octet-stream' });

  onProgress?.({
    step: 'finalizing',
    label: `File unduhan siap (${formatBytes(blob.size)}) — 100%`,
    percent: 100,
    processedEntries: totalCount,
    totalEntries: totalCount,
    totalBytes: blob.size,
  });

  return blob;
}

// Pure JS CRC32 + Uncompressed ZIP archive builder for offline "Extract All"
const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = crc32Table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipFromEntries(entries: BigEntry[]): Uint8Array {
  const active = entries.filter((e) => e.status !== 'deleted');
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of active) {
    const cleanPath = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = textEncoderUtf8.encode(cleanPath);
    const data = entry.data ?? new Uint8Array(0);
    const crc = computeCrc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, active.length, true);
  ev.setUint16(10, active.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);

  const totalZipSize = centralOffset + centralSize + endRecord.length;
  const out = new Uint8Array(totalZipSize);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(endRecord, pos);
  return out;
}

export async function createZipFromArchiveBlob(archive: BigArchive): Promise<Blob> {
  const active = archive.entries.filter((e) => e.status !== 'deleted');
  const parts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < active.length; i++) {
    if (i > 0 && i % 10 === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
    const entry = active[i];
    const cleanPath = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = textEncoderUtf8.encode(cleanPath);
    const data = await readBigEntryData(archive, entry);
    const crc = computeCrc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    parts.push(localHeader);
    if (entry.data !== null) {
      parts.push(toBlobPart(entry.data));
    } else if (archive.sourceFile && entry.originalSize > 0) {
      const end = Math.min(archive.sourceFile.size, entry.originalOffset + entry.originalSize);
      parts.push(archive.sourceFile.slice(entry.originalOffset, end));
    }

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.length;
    parts.push(toBlobPart(part));
  }

  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, active.length, true);
  ev.setUint16(10, active.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);
  parts.push(endRecord);

  return new Blob(parts, { type: 'application/zip' });
}

export interface ZipExtractProgress {
  processedEntries: number;
  totalEntries: number;
  matchedEntries: number;
  scannedNestedArchives: number;
  percent: number;
  currentName: string;
}

export interface ZipExtractResult {
  blob: Blob;
  count: number;
  scannedNestedArchives: number;
  totalPayloadBytes: number;
}

export function isBigArchiveBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  return (
    bytes[0] === 0x42 && // 'B'
    bytes[1] === 0x49 && // 'I'
    bytes[2] === 0x47 && // 'G'
    (bytes[3] === 0x46 || bytes[3] === 0x34 || bytes[3] === 0x32) // 'F' | '4' | '2'
  );
}

const NON_ARCHIVE_ASSET_EXTS = new Set([
  'msh', 'ord', 'orp', 'shpi', 'shp', 'gim', 'fsh', 'dds', 'tga',
  'png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif', 'svg',
  'wav', 'mp3', 'ogg', 'flac', 'aac', 'm4a', 'asf', 'mus',
  'ini', 'txt', 'xml', 'json', 'cfg', 'conf', 'str', 'wnd', 'lua',
  'csv', 'tsv', 'map', 'fx', 'hlsl', 'glsl', 'loc', 'apt', 'const',
  'ebo', 'vp6', 'mad', 'log', 'md', 'lst', 'def',
]);

function makeUniqueZipPath(rawPath: string, usedPaths: Set<string>): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '') || 'file.bin';
  if (!usedPaths.has(normalized)) {
    usedPaths.add(normalized);
    return normalized;
  }
  const slashIdx = normalized.lastIndexOf('/');
  const dir = slashIdx >= 0 ? normalized.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  let counter = 2;
  while (true) {
    const candidate = `${dir}${stem}_${counter}${ext}`;
    if (!usedPaths.has(candidate)) {
      usedPaths.add(candidate);
      return candidate;
    }
    counter++;
  }
}

export async function createRecursiveExtensionZipFromArchiveBlob(
  archive: BigArchive,
  extensions: string[],
  onProgress?: (progress: ZipExtractProgress) => void
): Promise<ZipExtractResult> {
  const targetExts = new Set(extensions.map((ext) => ext.replace(/^\./, '').toLowerCase()));
  const topActive = archive.entries.filter((e) => e.status !== 'deleted');
  const totalEntries = topActive.length;

  const parts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  const usedZipPaths = new Set<string>();
  let offset = 0;
  let matchedCount = 0;
  let scannedNestedArchives = 0;
  let totalPayloadBytes = 0;
  let lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const appendZipEntry = (zipPath: string, data: Uint8Array, sourceFileSlice?: Blob) => {
    const uniquePath = makeUniqueZipPath(zipPath, usedZipPaths);
    const nameBytes = textEncoderUtf8.encode(uniquePath);
    const crc = computeCrc32(data);
    totalPayloadBytes += data.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    parts.push(localHeader);
    parts.push(sourceFileSlice ?? toBlobPart(data));

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
    matchedCount++;
  };

  const maybeYield = async (topIdx: number, currentName: string, force = false) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastYieldAt < 14) return;
    lastYieldAt = now;
    onProgress?.({
      processedEntries: Math.min(totalEntries, topIdx),
      totalEntries,
      matchedEntries: matchedCount,
      scannedNestedArchives,
      percent:
        totalEntries === 0
          ? 100
          : Math.min(96, Math.max(4, Math.round((topIdx / totalEntries) * 92))),
      currentName,
    });
    await yieldToUi();
  };

  const shouldProbeAsNestedArchive = async (
    currentArchive: BigArchive,
    entry: BigEntry,
    ext: string
  ): Promise<boolean> => {
    if (ext === 'big' || ext === 'viv') return true;
    const entrySize = entry.data !== null ? entry.data.length : entry.originalSize;
    if (entrySize < 16 || entrySize > 64 * 1024 * 1024) return false;
    if (entry.data !== null) {
      return isBigArchiveBytes(entry.data) || isRefPackCompressed(entry.data);
    }
    if (NON_ARCHIVE_ASSET_EXTS.has(ext)) return false;
    if (!currentArchive.sourceFile || entry.originalOffset >= currentArchive.sourceFile.size) {
      return false;
    }
    const probeEnd = Math.min(currentArchive.sourceFile.size, entry.originalOffset + 16);
    const probe = new Uint8Array(
      await currentArchive.sourceFile.slice(entry.originalOffset, probeEnd).arrayBuffer()
    );
    return isBigArchiveBytes(probe) || isRefPackCompressed(probe);
  };

  const scanArchiveEntries = async (
    currentArchive: BigArchive,
    prefixPath: string,
    depth: number,
    topProgressIndex: number
  ): Promise<void> => {
    const activeEntries = currentArchive.entries.filter((e) => e.status !== 'deleted');
    for (let i = 0; i < activeEntries.length; i++) {
      const entry = activeEntries[i];
      const cleanPath = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      const ext = getExtension(cleanPath);
      const effectiveTopIdx = depth === 0 ? i + 1 : topProgressIndex;

      if (targetExts.has(ext)) {
        const data = await readBigEntryData(currentArchive, entry);
        const zipPath = prefixPath ? `${prefixPath}/${cleanPath}` : cleanPath;
        const sourceFileSlice =
          depth === 0 && entry.data === null && currentArchive.sourceFile && entry.originalSize > 0
            ? currentArchive.sourceFile.slice(
                entry.originalOffset,
                Math.min(currentArchive.sourceFile.size, entry.originalOffset + entry.originalSize)
              )
            : undefined;
        appendZipEntry(zipPath, data, sourceFileSlice);
        await maybeYield(effectiveTopIdx, cleanPath);
        continue;
      }

      if (depth < 5 && (await shouldProbeAsNestedArchive(currentArchive, entry, ext))) {
        const entrySize = entry.data !== null ? entry.data.length : entry.originalSize;
        if (entrySize >= 5 && entrySize <= 64 * 1024 * 1024) {
          try {
            const rawBytes = await readBigEntryData(currentArchive, entry);
            let candidate = rawBytes;
            if (isRefPackCompressed(candidate)) {
              const decompressed = decompressRefPack(candidate);
              if (decompressed) {
                candidate = decompressed;
              }
            }
            if (isBigArchiveBytes(candidate)) {
              scannedNestedArchives++;
              const nestedArchive = parseBigArchive(candidate, cleanPath);
              const folderSegment = cleanPath.replace(/\.(big|viv)$/i, '');
              const nextPrefix = prefixPath
                ? folderSegment
                  ? `${prefixPath}/${folderSegment}`
                  : prefixPath
                : folderSegment;
              await maybeYield(effectiveTopIdx, cleanPath);
              await scanArchiveEntries(nestedArchive, nextPrefix, depth + 1, effectiveTopIdx);
              continue;
            }
          } catch {
            // Skip malformed/non-BIG candidate cleanly
          }
        }
      }

      if (depth === 0 && (i + 1) % 32 === 0) {
        await maybeYield(effectiveTopIdx, cleanPath);
      }
    }
  };

  await scanArchiveEntries(archive, '', 0, 0);

  if (matchedCount === 0) {
    onProgress?.({
      processedEntries: totalEntries,
      totalEntries,
      matchedEntries: 0,
      scannedNestedArchives,
      percent: 100,
      currentName: '',
    });
    return {
      blob: new Blob([], { type: 'application/zip' }),
      count: 0,
      scannedNestedArchives,
      totalPayloadBytes: 0,
    };
  }

  onProgress?.({
    processedEntries: totalEntries,
    totalEntries,
    matchedEntries: matchedCount,
    scannedNestedArchives,
    percent: 97,
    currentName: 'Menyusun direktori ZIP...',
  });
  await yieldToUi();

  const centralOffset = offset;
  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.length;
    parts.push(toBlobPart(part));
  }

  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, matchedCount, true);
  ev.setUint16(10, matchedCount, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);
  parts.push(endRecord);

  onProgress?.({
    processedEntries: totalEntries,
    totalEntries,
    matchedEntries: matchedCount,
    scannedNestedArchives,
    percent: 100,
    currentName: '',
  });

  return {
    blob: new Blob(parts, { type: 'application/zip' }),
    count: matchedCount,
    scannedNestedArchives,
    totalPayloadBytes,
  };
}

export async function createExtensionZipFromEntryBytes(
  entryName: string,
  entryBytes: Uint8Array,
  extensions: string[],
  onProgress?: (progress: ZipExtractProgress) => void
): Promise<ZipExtractResult> {
  let candidate = entryBytes;
  if (isRefPackCompressed(candidate)) {
    const decompressed = decompressRefPack(candidate);
    if (!decompressed) {
      throw new Error(`Gagal mendekode kompresi RefPack pada "${getBaseName(entryName)}".`);
    }
    candidate = decompressed;
  }

  if (!isBigArchiveBytes(candidate)) {
    throw new Error(`Berkas "${getBaseName(entryName)}" bukan sub-arsip EA .big yang valid.`);
  }

  const subArchive = parseBigArchive(candidate, entryName);
  const result = await createRecursiveExtensionZipFromArchiveBlob(
    subArchive,
    extensions,
    onProgress
  );

  return {
    ...result,
    scannedNestedArchives: result.scannedNestedArchives + 1,
  };
}

export async function createFilteredZipFromArchiveBlob(
  archive: BigArchive,
  predicate: (entry: BigEntry) => boolean,
  onProgress?: (progress: ZipExtractProgress) => void
): Promise<{ blob: Blob; count: number; totalPayloadBytes: number }> {
  const active = archive.entries.filter((e) => e.status !== 'deleted');
  const totalEntries = active.length;
  const matched = active.filter(predicate);

  if (matched.length === 0) {
    onProgress?.({
      processedEntries: totalEntries,
      totalEntries,
      matchedEntries: 0,
      scannedNestedArchives: 0,
      percent: 100,
      currentName: '',
    });
    return {
      blob: new Blob([], { type: 'application/zip' }),
      count: 0,
      totalPayloadBytes: 0,
    };
  }

  const parts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  let totalPayloadBytes = 0;

  for (let i = 0; i < matched.length; i++) {
    if (i > 0 && i % 10 === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
    const entry = matched[i];
    const cleanPath = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = textEncoderUtf8.encode(cleanPath);
    const data = await readBigEntryData(archive, entry);
    const crc = computeCrc32(data);
    totalPayloadBytes += data.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    parts.push(localHeader);
    if (entry.data !== null) {
      parts.push(toBlobPart(entry.data));
    } else if (archive.sourceFile && entry.originalSize > 0) {
      const end = Math.min(archive.sourceFile.size, entry.originalOffset + entry.originalSize);
      parts.push(archive.sourceFile.slice(entry.originalOffset, end));
    }

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;

    if (onProgress && (i === 0 || i + 1 === matched.length || (i + 1) % 8 === 0)) {
      onProgress({
        processedEntries: i + 1,
        totalEntries: matched.length,
        matchedEntries: matched.length,
        scannedNestedArchives: 0,
        percent: Math.min(96, Math.max(5, Math.round(((i + 1) / matched.length) * 92))),
        currentName: cleanPath,
      });
    }
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.length;
    parts.push(toBlobPart(part));
  }

  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, matched.length, true);
  ev.setUint16(10, matched.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);
  parts.push(endRecord);

  onProgress?.({
    processedEntries: matched.length,
    totalEntries: matched.length,
    matchedEntries: matched.length,
    scannedNestedArchives: 0,
    percent: 100,
    currentName: '',
  });

  return {
    blob: new Blob(parts, { type: 'application/zip' }),
    count: matched.length,
    totalPayloadBytes,
  };
}

export interface RepackPartData {
  partIndex: number;
  totalParts: number;
  fileName: string;
  blob: Blob;
  size: number;
  startOffset: number;
  endOffset: number;
}

export async function splitBlobIntoRepackPartsAsync(
  fullBlob: Blob,
  baseFileName: string,
  partSizeBytes: number,
  onProgress?: (progress: RepackProgress) => void
): Promise<RepackPartData[]> {
  const safeChunkBytes = Math.max(1024 * 1024, Math.floor(partSizeBytes));
  const totalSize = fullBlob.size;
  const totalParts = Math.max(1, Math.ceil(totalSize / safeChunkBytes));
  const partsOut: RepackPartData[] = [];

  for (let i = 0; i < totalParts; i++) {
    const startOffset = i * safeChunkBytes;
    const endOffset = Math.min(totalSize, startOffset + safeChunkBytes);
    const partBlob = fullBlob.slice(startOffset, endOffset, 'application/octet-stream');
    const fileName = `${baseFileName}.part${i + 1}.bin`;
    partsOut.push({
      partIndex: i + 1,
      totalParts,
      fileName,
      blob: partBlob,
      size: partBlob.size,
      startOffset,
      endOffset,
    });

    const pct = Math.min(99, Math.round(((i + 1) / totalParts) * 100));
    onProgress?.({
      step: 'finalizing',
      label: `Menyiapkan Part ${i + 1}/${totalParts} (${formatBytes(partBlob.size)})... ${pct}%`,
      percent: pct,
      processedEntries: i + 1,
      totalEntries: totalParts,
      totalBytes: totalSize,
    });

    // Brief pause between parts so mobile browser/WebView GC stays smooth
    await new Promise<void>((resolve) => setTimeout(resolve, 35));
  }

  onProgress?.({
    step: 'finalizing',
    label: `${totalParts} potongan part siap diunduh (${formatBytes(totalSize)}) — 100%`,
    percent: 100,
    processedEntries: totalParts,
    totalEntries: totalParts,
    totalBytes: totalSize,
  });

  return partsOut;
}

export interface ParsedPartFile {
  file: File;
  baseName: string;
  partNumber: number;
  rawStem: string;
}

export interface PartSequenceValidation {
  valid: boolean;
  baseOutputName: string;
  sortedParts: ParsedPartFile[];
  missingPartNumbers: number[];
  duplicatePartNumbers: number[];
  warnings: string[];
  error: string | null;
  totalBytes: number;
}

export function parsePartFileInfo(file: File): ParsedPartFile | null {
  const trimmedName = (file.name || '').trim();
  const normalizedName = trimmedName.replace(/\s*\(\d+\)(?=\.[^.]+$)/, '');
  const match = normalizedName.match(/^(.*?)(?:[._-])?part(\d+)(?:\.(bin|big))?$/i);
  if (!match) return null;
  const rawStem = (match[1] || 'arsip_repack').replace(/[._-]+$/, '') || 'arsip_repack';
  const partNumber = Number.parseInt(match[2], 10);
  if (!Number.isFinite(partNumber) || partNumber < 1) return null;
  const baseName = rawStem.toLowerCase().endsWith('.big') ? rawStem : `${rawStem}.big`;
  return {
    file,
    baseName,
    partNumber,
    rawStem,
  };
}

export function validateArchivePartFiles(files: File[]): PartSequenceValidation {
  if (files.length === 0) {
    return {
      valid: false,
      baseOutputName: 'arsip_repack.big',
      sortedParts: [],
      missingPartNumbers: [],
      duplicatePartNumbers: [],
      warnings: [],
      error: 'Belum ada potongan part (.part1.bin, .part2.bin, ...) yang dipilih.',
      totalBytes: 0,
    };
  }

  const parsed: ParsedPartFile[] = [];
  const invalidNames: string[] = [];

  for (const file of files) {
    const info = parsePartFileInfo(file);
    if (!info) {
      invalidNames.push(file.name);
    } else {
      parsed.push(info);
    }
  }

  if (invalidNames.length > 0) {
    return {
      valid: false,
      baseOutputName: parsed[0]?.baseName ?? 'arsip_repack.big',
      sortedParts: [],
      missingPartNumbers: [],
      duplicatePartNumbers: [],
      warnings: [],
      error: `Format nama file tidak dikenali sebagai potongan part (.part1.bin, .part2.bin): ${invalidNames.slice(0, 3).join(', ')}.`,
      totalBytes: 0,
    };
  }

  const uniqueBases = Array.from(new Set(parsed.map((p) => p.baseName.toLowerCase())));
  if (uniqueBases.length > 1) {
    return {
      valid: false,
      baseOutputName: parsed[0].baseName,
      sortedParts: [...parsed].sort((a, b) => a.partNumber - b.partNumber),
      missingPartNumbers: [],
      duplicatePartNumbers: [],
      warnings: [],
      error: `Potongan berasal dari arsip yang berbeda (${Array.from(new Set(parsed.map((p) => p.baseName))).join(', ')}). Pilih hanya potongan dari arsip yang sama.`,
      totalBytes: parsed.reduce((sum, p) => sum + p.file.size, 0),
    };
  }

  const sortedParts = [...parsed].sort((a, b) => a.partNumber - b.partNumber);
  const seen = new Set<number>();
  const duplicates = new Set<number>();
  for (const p of sortedParts) {
    if (seen.has(p.partNumber)) duplicates.add(p.partNumber);
    seen.add(p.partNumber);
  }

  const duplicatePartNumbers = Array.from(duplicates).sort((a, b) => a - b);
  const maxPart = sortedParts[sortedParts.length - 1].partNumber;
  const missingPartNumbers: number[] = [];
  for (let n = 1; n <= maxPart; n++) {
    if (!seen.has(n)) missingPartNumbers.push(n);
  }

  const totalBytes = sortedParts.reduce((sum, p) => sum + p.file.size, 0);
  const warnings: string[] = [];

  if (sortedParts.length === 1 && maxPart === 1) {
    warnings.push('Hanya 1 part yang dipilih. Jika arsip asli terbagi menjadi beberapa part, pastikan semua part (.part2, dst.) ikut dipilih.');
  }

  let error: string | null = null;
  if (duplicatePartNumbers.length > 0) {
    error = `Ditemukan nomor part ganda (${duplicatePartNumbers.map((n) => `Part ${n}`).join(', ')}). Hapus duplikatnya terlebih dahulu.`;
  } else if (missingPartNumbers.length > 0) {
    error = `Urutan part tidak lengkap! Part yang hilang: ${missingPartNumbers.map((n) => `Part ${n}`).join(', ')}.`;
  }

  return {
    valid: error === null,
    baseOutputName: sortedParts[0].baseName,
    sortedParts,
    missingPartNumbers,
    duplicatePartNumbers,
    warnings,
    error,
    totalBytes,
  };
}

export interface MergePartsResult {
  blob: Blob;
  fileName: string;
  totalSize: number;
  magic: BigMagic | null;
  declaredSize: number | null;
  warning: string | null;
  cleanup?: () => Promise<void>;
}

const OPFS_MERGE_PREFIX = '__ea_big_merge_';

interface OpfsDirLike {
  entries?: () => AsyncIterable<[string, unknown]>;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<OpfsFileHandleLike>;
  removeEntry: (name: string) => Promise<void>;
}

interface OpfsWritableLike {
  write: (data: Uint8Array | ArrayBuffer | Blob) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

interface OpfsFileHandleLike {
  createWritable?: () => Promise<OpfsWritableLike>;
  getFile: () => Promise<File>;
}

function yieldWithDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function cleanupStaleOpfsMergeFiles(keepFileName?: string): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
    const root = (await navigator.storage.getDirectory()) as unknown as OpfsDirLike;
    if (typeof root.entries !== 'function') return;
    const toRemove: string[] = [];
    for await (const [name] of root.entries()) {
      if (name.startsWith(OPFS_MERGE_PREFIX) && name !== keepFileName) {
        toRemove.push(name);
      }
    }
    for (const name of toRemove) {
      try {
        await root.removeEntry(name);
      } catch {
        // Ignore single-entry cleanup failure
      }
    }
  } catch {
    // OPFS unavailable or restricted
  }
}

async function tryCreateOpfsMergeTarget(): Promise<{
  root: OpfsDirLike;
  handle: OpfsFileHandleLike;
  writable: OpfsWritableLike;
  tempName: string;
} | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
    await cleanupStaleOpfsMergeFiles();
    const root = (await navigator.storage.getDirectory()) as unknown as OpfsDirLike;
    const tempName = `${OPFS_MERGE_PREFIX}${Date.now()}.tmp`;
    const handle = await root.getFileHandle(tempName, { create: true });
    if (typeof handle.createWritable !== 'function') {
      try {
        await root.removeEntry(tempName);
      } catch {
        // Ignore
      }
      return null;
    }
    const writable = await handle.createWritable();
    return { root, handle, writable, tempName };
  } catch {
    return null;
  }
}

export async function mergeArchivePartFilesAsync(
  sortedParts: ParsedPartFile[],
  outputFileName: string,
  onProgress?: (progress: {
    percent: number;
    label: string;
    processedBytes: number;
    totalBytes: number;
  }) => void,
  signal?: AbortSignal
): Promise<MergePartsResult> {
  if (sortedParts.length === 0) {
    throw new Error('Tidak ada file part untuk digabungkan.');
  }

  const trimmedName = (outputFileName || 'arsip_repack.big').trim() || 'arsip_repack.big';
  const safeOutputName = trimmedName.toLowerCase().endsWith('.big')
    ? trimmedName
    : `${trimmedName}.big`;

  const totalBytes = sortedParts.reduce((sum, p) => sum + p.file.size, 0);
  const firstPart = sortedParts[0].file;
  let magic: BigMagic | null = null;
  let declaredSize: number | null = null;
  let warning: string | null = null;

  if (firstPart.size >= 16) {
    let headBuf: ArrayBuffer | null = null;
    try {
      headBuf = await firstPart.slice(0, 16).arrayBuffer();
      const headBytes = new Uint8Array(headBuf);
      const magicStr = String.fromCharCode(headBytes[0], headBytes[1], headBytes[2], headBytes[3]);
      if (VALID_MAGICS.includes(magicStr as BigMagic)) {
        magic = magicStr as BigMagic;
        const headView = new DataView(headBytes.buffer, headBytes.byteOffset, headBytes.byteLength);
        const sizeLE = headView.getUint32(4, true);
        const sizeBE = headView.getUint32(4, false);
        if (sizeLE === totalBytes) {
          declaredSize = sizeLE;
        } else if (sizeBE === totalBytes) {
          declaredSize = sizeBE;
        } else if (sizeLE >= totalBytes && sizeBE < totalBytes) {
          declaredSize = sizeLE;
        } else {
          const meta = parseHeaderMetadata(headBytes, totalBytes);
          declaredSize = meta.declaredSize;
        }
      } else {
        warning =
          'Header Part 1 tidak diawali signature BIGF/BIG4/BIG2. Pastikan urutan part dimulai dari Part 1 yang benar.';
      }
    } catch {
      throw new Error(
        `Tidak dapat membaca header Part 1 ("${firstPart.name}"). Izin akses berkas di perangkat mungkin terputus — pilih ulang file part tersebut.`
      );
    } finally {
      headBuf = null;
    }
  }

  const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB sequential chunks for low mobile/WebView peak RAM
  let mergedBlob: Blob | null = null;
  let opfsCleanup: (() => Promise<void>) | undefined;

  // Path 1: Stream 2 MB chunks directly into OPFS disk storage so peak JS RAM stays ~2 MB
  const opfsTarget = await tryCreateOpfsMergeTarget();
  if (opfsTarget) {
    let processedBytes = 0;
    let opfsFailed = false;
    try {
      for (let i = 0; i < sortedParts.length; i++) {
        const part = sortedParts[i];
        const partSize = part.file.size;
        let offset = 0;

        while (offset < partSize) {
          if (signal?.aborted) {
            throw new Error('Penggabungan part dibatalkan.');
          }
          const end = Math.min(partSize, offset + CHUNK_BYTES);
          let rawChunk: ArrayBuffer | null = null;
          let viewChunk: Uint8Array<ArrayBuffer> | null = null;
          try {
            rawChunk = await part.file.slice(offset, end).arrayBuffer();
            viewChunk = new Uint8Array(rawChunk);
            await opfsTarget.writable.write(viewChunk);
          } finally {
            // Explicitly release temporary 2 MB buffer references after each write
            viewChunk = null;
            rawChunk = null;
          }

          processedBytes += end - offset;
          offset = end;

          const pct = Math.min(97, Math.max(4, Math.round((processedBytes / Math.max(1, totalBytes)) * 96)));
          onProgress?.({
            percent: pct,
            label: `Menggabungkan Part ${part.partNumber}/${sortedParts.length} (${formatBytes(processedBytes)} / ${formatBytes(totalBytes)})...`,
            processedBytes,
            totalBytes,
          });
          await yieldWithDelay(8);
        }

        if (i + 1 < sortedParts.length) {
          await yieldWithDelay(35);
        }
      }

      if (signal?.aborted) {
        throw new Error('Penggabungan part dibatalkan.');
      }

      await opfsTarget.writable.close();
      const opfsFile = await opfsTarget.handle.getFile();
      mergedBlob = opfsFile;
      const tempName = opfsTarget.tempName;
      const rootDir = opfsTarget.root;
      opfsCleanup = async () => {
        try {
          await rootDir.removeEntry(tempName);
        } catch {
          // Ignore cleanup error
        }
      };
    } catch (err) {
      opfsFailed = true;
      try {
        await opfsTarget.writable.abort?.();
      } catch {
        // Ignore abort error
      }
      try {
        await opfsTarget.root.removeEntry(opfsTarget.tempName);
      } catch {
        // Ignore temp removal error
      }
      if (signal?.aborted || (err instanceof Error && err.message === 'Penggabungan part dibatalkan.')) {
        throw err;
      }
      // On file read errors, fail loudly instead of masking unreadable Android File URI
      if (err instanceof DOMException && (err.name === 'NotReadableError' || err.name === 'SecurityError')) {
        throw new Error(
          'Salah satu file part tidak dapat dibaca (izin akses penyimpanan Android berakhir). Pilih ulang file part lalu coba lagi.'
        );
      }
      // Otherwise (e.g. QuotaExceededError / unsupported createWritable), fall back to chunked Blob assembly
    }
    if (!opfsFailed && mergedBlob) {
      // Proceed to validation & return below
    } else {
      mergedBlob = null;
    }
  }

  // Path 2: Fallback — sequential 2 MB chunk verification + lazy Blob.slice assembly (no full buffer allocation)
  if (!mergedBlob) {
    const mergedBlobParts: BlobPart[] = [];
    let processedBytes = 0;

    try {
      for (let i = 0; i < sortedParts.length; i++) {
        const part = sortedParts[i];
        const partSize = part.file.size;
        let offset = 0;

        while (offset < partSize) {
          if (signal?.aborted) {
            mergedBlobParts.length = 0;
            throw new Error('Penggabungan part dibatalkan.');
          }
          const end = Math.min(partSize, offset + CHUNK_BYTES);

          // Probe chunk start & end byte readability sequentially without holding MBs in JS heap
          let probeStart: ArrayBuffer | null = null;
          let probeEnd: ArrayBuffer | null = null;
          try {
            probeStart = await part.file.slice(offset, Math.min(end, offset + 1)).arrayBuffer();
            if (probeStart.byteLength === 0) {
              throw new Error('Empty slice read');
            }
            if (end - offset > 1) {
              probeEnd = await part.file.slice(end - 1, end).arrayBuffer();
              if (probeEnd.byteLength === 0) {
                throw new Error('Empty tail slice read');
              }
            }
          } catch {
            throw new Error(
              `Gagal membaca Part ${part.partNumber} ("${part.file.name}"). Pilih ulang file part dari penyimpanan perangkat.`
            );
          } finally {
            probeStart = null;
            probeEnd = null;
          }

          mergedBlobParts.push(part.file.slice(offset, end));
          processedBytes += end - offset;
          offset = end;

          const pct = Math.min(97, Math.max(4, Math.round((processedBytes / Math.max(1, totalBytes)) * 96)));
          onProgress?.({
            percent: pct,
            label: `Menggabungkan Part ${part.partNumber}/${sortedParts.length} (${formatBytes(processedBytes)} / ${formatBytes(totalBytes)})...`,
            processedBytes,
            totalBytes,
          });
          await yieldWithDelay(10);
        }

        if (i + 1 < sortedParts.length) {
          await yieldWithDelay(35);
        }
      }

      mergedBlob = new Blob(mergedBlobParts, { type: 'application/octet-stream' });
    } finally {
      mergedBlobParts.length = 0;
    }
  }

  if (declaredSize !== null && Math.abs(declaredSize - mergedBlob.size) > 0) {
    warning =
      mergedBlob.size < declaredSize
        ? `Peringatan: Ukuran gabungan (${formatBytes(mergedBlob.size)}) lebih kecil dari ukuran arsip di header (${formatBytes(declaredSize)}). Kemungkinan ada part akhir yang belum dipilih!`
        : `Catatan: Ukuran gabungan (${formatBytes(mergedBlob.size)}) berbeda dari ukuran header (${formatBytes(declaredSize)}).`;
  }

  onProgress?.({
    percent: 100,
    label: `Penggabungan selesai (${formatBytes(mergedBlob.size)}) — 100%`,
    processedBytes: totalBytes,
    totalBytes,
  });

  return {
    blob: mergedBlob,
    fileName: safeOutputName,
    totalSize: mergedBlob.size,
    magic,
    declaredSize,
    warning,
    cleanup: opfsCleanup,
  };
}
