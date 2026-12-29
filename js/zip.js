/**
 * 零依赖标准 ZIP 打包与解包模块
 * - 支持 UTF-8 中文文件名（Flag bit 11 = 0x0800）
 * - 自动利用浏览器原生 CompressionStream('deflate-raw') 压缩文本/XML/JSON
 * - JPEG 等已压缩二进制自动走 Stored (method=0) 零冗余开销
 * - 完整支持解析自身及外部生成的标准 ZIP（Stored & Deflate）
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

// 预计算 IEEE 802.3 CRC32 表
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function supportsDeflateRaw() {
  try {
    new CompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
}

async function deflateRaw(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * 构建 ZIP 文件 Blob
 * @param {Array<{name: string, data: string | Uint8Array | Blob, compress?: boolean}>} entries
 * @param {string} mimeType
 */
export async function createZipBlob(entries, mimeType = 'application/zip') {
  const canDeflate = supportsDeflateRaw();
  const { dosTime, dosDate } = getDosDateTime();

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    let rawBytes;
    if (typeof entry.data === 'string') {
      rawBytes = textEncoder.encode(entry.data);
    } else if (entry.data instanceof Blob) {
      rawBytes = new Uint8Array(await entry.data.arrayBuffer());
    } else if (entry.data instanceof Uint8Array) {
      rawBytes = entry.data;
    } else {
      rawBytes = new Uint8Array(entry.data);
    }

    const crc = crc32(rawBytes);
    const shouldCompress = entry.compress !== false && canDeflate && rawBytes.length > 64;

    let method = 0;
    let payload = rawBytes;
    if (shouldCompress) {
      const deflated = await deflateRaw(rawBytes);
      if (deflated.length < rawBytes.length) {
        method = 8;
        payload = deflated;
      }
    }

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);          // version needed: 2.0
    lv.setUint16(6, 0x0800, true);      // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, payload);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);          // version made by
    cv.setUint16(6, 20, true);          // version needed
    cv.setUint16(8, 0x0800, true);      // UTF-8 flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, rawBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);          // extra len
    cv.setUint16(32, 0, true);          // comment len
    cv.setUint16(34, 0, true);          // disk start
    cv.setUint16(36, 0, true);          // internal attr
    cv.setUint32(38, 0, true);          // external attr
    cv.setUint32(42, offset, true);     // local header offset
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + payload.length;
  }

  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: mimeType });
}

/**
 * 解析标准 ZIP 文件，返回 Map<filename, Uint8Array>
 */
export async function readZipBlob(blobOrArrayBuffer) {
  const ab = blobOrArrayBuffer instanceof ArrayBuffer
    ? blobOrArrayBuffer
    : await blobOrArrayBuffer.arrayBuffer();
  const bytes = new Uint8Array(ab);
  const view = new DataView(ab);

  // 从末尾向前查找 EOCD 签名 0x06054b50
  let eocdPos = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('无效的 ZIP 备份文件');

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  const files = new Map();
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);

    const name = textDecoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    // 读取 Local File Header 定位数据起点
    const lfNameLen = view.getUint16(localOffset + 26, true);
    const lfExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lfNameLen + lfExtraLen;
    const compSlice = bytes.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = compSlice.slice();
    } else if (method === 8) {
      data = await inflateRaw(compSlice);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式: ${method}`);
    }
    files.set(name, data);
  }

  return files;
}
