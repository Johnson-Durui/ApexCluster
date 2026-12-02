import type { ImageInspectFile, ImageInspectResult, ImageInspector } from './types.js';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_DIMENSION = 16_384;
const MAX_PIXELS = 64_000_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND_CRC = 0xae426082;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assertBounds(width: number, height: number, name: string): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_DIMENSION ||
    height > MAX_DIMENSION ||
    width * height > MAX_PIXELS
  ) {
    throw new Error(`图片尺寸超出允许范围 (${name}: ${width}x${height})`);
  }
}

function isValidPngColorBitDepth(colorType: number, bitDepth: number): boolean {
  switch (colorType) {
    case 0:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16;
    case 2:
    case 4:
    case 6:
      return bitDepth === 8 || bitDepth === 16;
    case 3:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8;
    default:
      return false;
  }
}

function parsePng(bytes: Buffer, name: string): ImageInspectResult {
  if (bytes.length < 45) throw new Error(`PNG 文件过短或被截断 (${name})`);
  let offset = 8;
  let width = 0;
  let height = 0;
  let hasIhdr = false;
  let hasIdat = false;
  let hasIend = false;

  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    if (length > 0x7fffffff || offset + 12 + length > bytes.length) {
      throw new Error(`PNG 数据块截断或长度非法 (${name})`);
    }
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    for (let i = 0; i < 4; i++) {
      const ch = bytes[typeStart + i]!;
      const isAlpha = (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);
      if (!isAlpha) throw new Error(`PNG 数据块类型无效 (${name})`);
    }
    const type = bytes.subarray(typeStart, dataStart).toString('ascii');
    const storedCrc = bytes.readUInt32BE(dataEnd);

    if (!hasIhdr) {
      if (type !== 'IHDR' || length !== 13) throw new Error(`PNG 缺少合法 IHDR 头 (${name})`);
      if (crc32(bytes, typeStart, dataEnd) !== storedCrc) throw new Error(`PNG IHDR CRC 校验失败 (${name})`);
      width = bytes.readUInt32BE(dataStart);
      height = bytes.readUInt32BE(dataStart + 4);
      const bitDepth = bytes[dataStart + 8]!;
      const colorType = bytes[dataStart + 9]!;
      const compression = bytes[dataStart + 10]!;
      const filter = bytes[dataStart + 11]!;
      const interlace = bytes[dataStart + 12]!;
      if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
        throw new Error(`PNG IHDR 压缩或交错参数无效 (${name})`);
      }
      if (!isValidPngColorBitDepth(colorType, bitDepth)) {
        throw new Error(`PNG 位深与色彩类型不合法 (${name})`);
      }
      assertBounds(width, height, name);
      hasIhdr = true;
    } else if (type === 'IDAT') {
      if (length > 0) hasIdat = true;
    } else if (type === 'IEND') {
      if (length !== 0 || storedCrc !== PNG_IEND_CRC) throw new Error(`PNG IEND 尾块无效 (${name})`);
      hasIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!hasIhdr || !hasIdat || !hasIend) {
    throw new Error(`PNG 结构不完整（缺少 IHDR/IDAT/IEND）(${name})`);
  }
  return { mime: 'image/png', width, height, bytes: bytes.length };
}

const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function parseJpeg(bytes: Buffer, name: string): ImageInspectResult {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error(`JPEG 文件头无效 (${name})`);
  }
  let offset = 2;
  let width = 0;
  let height = 0;
  let hasSos = false;
  let hasEoi = false;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error(`JPEG 标记流损坏 (${name})`);
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++]!;

    if (marker === 0xd9) {
      hasEoi = true;
      break;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) throw new Error(`JPEG 分段长度截断 (${name})`);
    const segLen = bytes.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new Error(`JPEG 分段越界 (${name})`);
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segLen < 8) throw new Error(`JPEG SOF 分段过短 (${name})`);
      const precision = bytes[offset + 2]!;
      if (precision !== 8 && precision !== 12 && precision !== 16) {
        throw new Error(`JPEG 采样精度无效 (${name})`);
      }
      height = bytes.readUInt16BE(offset + 3);
      width = bytes.readUInt16BE(offset + 5);
      const components = bytes[offset + 7]!;
      if (components < 1 || components > 4) throw new Error(`JPEG 颜色分量数无效 (${name})`);
      assertBounds(width, height, name);
    }

    if (marker === 0xda) {
      hasSos = true;
      offset += segLen;
      // Scan entropy-coded payload until next non-stuffed, non-restart marker.
      let foundNextMarker = false;
      while (offset < bytes.length - 1) {
        if (bytes[offset] === 0xff) {
          let nextIdx = offset + 1;
          while (nextIdx < bytes.length && bytes[nextIdx] === 0xff) nextIdx++;
          if (nextIdx >= bytes.length) break;
          const next = bytes[nextIdx]!;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            offset = nextIdx + 1;
            continue;
          }
          offset = nextIdx - 1;
          foundNextMarker = true;
          break;
        }
        offset++;
      }
      if (!foundNextMarker) break;
      continue;
    }

    offset += segLen;
  }

  if (!width || !height || !hasSos || !hasEoi) {
    throw new Error(`JPEG 结构不完整（缺少 SOF/SOS/EOI）(${name})`);
  }
  return { mime: 'image/jpeg', width, height, bytes: bytes.length };
}

function parseWebp(bytes: Buffer, name: string): ImageInspectResult {
  if (
    bytes.length < 20 ||
    bytes.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    bytes.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    throw new Error(`WebP 文件头无效 (${name})`);
  }
  const riffSize = bytes.readUInt32LE(4);
  if (riffSize < 12 || 8 + riffSize > bytes.length + 1) {
    throw new Error(`WebP RIFF 长度截断 (${name})`);
  }
  const limit = Math.min(bytes.length, 8 + riffSize);
  let offset = 12;
  let width = 0;
  let height = 0;
  let hasImagePayload = false;

  while (offset + 8 <= limit) {
    const fourcc = bytes.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > limit) throw new Error(`WebP 数据块越界 (${name})`);

    if (fourcc === 'VP8 ') {
      if (chunkSize < 10) throw new Error(`WebP VP8 块过短 (${name})`);
      if ((bytes[dataStart]! & 1) !== 0) throw new Error(`WebP VP8 首帧不是关键帧 (${name})`);
      if (bytes[dataStart + 3] !== 0x9d || bytes[dataStart + 4] !== 0x01 || bytes[dataStart + 5] !== 0x2a) {
        throw new Error(`WebP VP8 同步码无效 (${name})`);
      }
      if (!width || !height) {
        width = bytes.readUInt16LE(dataStart + 6) & 0x3fff;
        height = bytes.readUInt16LE(dataStart + 8) & 0x3fff;
      }
      hasImagePayload = true;
    } else if (fourcc === 'VP8L') {
      if (chunkSize < 5 || bytes[dataStart] !== 0x2f) throw new Error(`WebP VP8L 块头无效 (${name})`);
      const bits = bytes.readUInt32LE(dataStart + 1);
      if (!width || !height) {
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      }
      hasImagePayload = true;
    } else if (fourcc === 'VP8X') {
      if (chunkSize < 10) throw new Error(`WebP VP8X 块过短 (${name})`);
      width = (bytes[dataStart + 4]! | (bytes[dataStart + 5]! << 8) | (bytes[dataStart + 6]! << 16)) + 1;
      height = (bytes[dataStart + 7]! | (bytes[dataStart + 8]! << 8) | (bytes[dataStart + 9]! << 16)) + 1;
    } else if (fourcc === 'ANMF' && chunkSize > 16) {
      hasImagePayload = true;
    }

    offset = dataEnd + (chunkSize & 1);
  }

  if (!width || !height || !hasImagePayload) {
    throw new Error(`WebP 缺少合法图像帧数据 (${name})`);
  }
  assertBounds(width, height, name);
  return { mime: 'image/webp', width, height, bytes: bytes.length };
}

/** Fail-closed pure-TypeScript PNG/JPEG/WebP structure & dimension validator. */
export function inspectImageLocal(bytes: Buffer, name = 'image'): ImageInspectResult {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new Error(`图片字节为空 (${name})`);
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`图片超过 20 MiB 上限 (${name})`);
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return parsePng(bytes, name);
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return parseJpeg(bytes, name);
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return parseWebp(bytes, name);
  }
  throw new Error(`不支持或已损坏的图片格式 (${name}，仅支持 PNG/JPEG/WebP)`);
}

function isPrimaryOfflineError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return false;
  if (!error || typeof error !== 'object') return false;
  const err = error as { status?: unknown; code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
  if (typeof err.status === 'number') {
    // 503 means document-worker is disabled or Docker container is not running; 415/422/502 mean the image itself failed validation.
    return err.status === 503;
  }
  const causeCode = (err.cause as { code?: unknown } | undefined)?.code;
  const code = String(err.code ?? causeCode ?? '');
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return true;
  }
  const msg = String(err.message ?? '');
  if (/fetch failed|ECONNREFUSED|文档服务已关闭|文档容器未就绪|文档服务尚未就绪|socket hang up/i.test(msg)) {
    return true;
  }
  if (err.name === 'TimeoutError') return true;
  return false;
}

export type PrimaryImageInspector = (
  file: ImageInspectFile,
  signal: AbortSignal,
) => Promise<{ mime: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number; bytes?: number }>;

/**
 * Wraps an optional primary inspector (e.g. Docker DocumentProvider.inspectImage)
 * and falls back cleanly to fail-closed local PNG/JPEG/WebP inspection whenever
 * the document worker is disabled or unreachable.
 */
export function createResilientImageInspector(primary?: PrimaryImageInspector): ImageInspector {
  return async (file: ImageInspectFile, signal: AbortSignal): Promise<ImageInspectResult> => {
    signal.throwIfAborted();
    if (primary) {
      try {
        const result = await primary(file, signal);
        return {
          mime: result.mime,
          width: result.width,
          height: result.height,
          bytes: result.bytes ?? file.bytes.length,
        };
      } catch (error) {
        if (!isPrimaryOfflineError(error, signal)) throw error;
      }
    }
    const local = inspectImageLocal(file.bytes, file.name);
    if (file.mime && file.mime !== 'application/octet-stream' && local.mime !== file.mime) {
      throw new Error(`图片实际解码格式 (${local.mime}) 与声明格式 (${file.mime}) 不一致`);
    }
    return local;
  };
}
