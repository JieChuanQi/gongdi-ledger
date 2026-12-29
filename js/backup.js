/**
 * 全量 ZIP 备份与恢复 + 跨端分享/下载工具
 */

import { getAllImages, getAllRecords, importBackupBulk } from './db.js';
import { canvasToBlob, fitDimensions, loadImageFromBlob } from './image-compressor.js';
import { createZipBlob, readZipBlob } from './zip.js';

/**
 * 导出完整本地数据（ledger-backup.json + images/*.jpg）为单个 ZIP 文件
 */
export async function exportFullBackupZip() {
  const [records, images] = await Promise.all([getAllRecords(), getAllImages()]);

  const meta = {
    app: 'SimpleLedger',
    version: 1,
    exportedAt: new Date().toISOString(),
    recordCount: records.length,
    imageCount: images.length,
    records,
    imagesMeta: images.map((img) => ({
      id: img.id,
      recordId: img.recordId,
      width: img.width || 0,
      height: img.height || 0,
      size: img.size || (img.blob ? img.blob.size : 0),
      originalSize: img.originalSize || img.size || 0,
      mode: img.mode || 'receipt',
      createdAt: img.createdAt || Date.now(),
      file: `images/${img.id}.jpg`,
    })),
  };

  const entries = [
    { name: 'ledger-backup.json', data: JSON.stringify(meta, null, 2), compress: true },
  ];

  for (const img of images) {
    if (img.blob) {
      entries.push({
        name: `images/${img.id}.jpg`,
        data: img.blob,
        compress: false, // JPEG 已经压缩过，走 Stored 速度最快
      });
    }
  }

  return createZipBlob(entries, 'application/zip');
}

/**
 * 从备份 ZIP 恢复数据
 * @param {File|Blob} zipFile
 * @param {'merge'|'replace'} mode
 */
export async function importFullBackupZip(zipFile, mode = 'merge') {
  const files = await readZipBlob(zipFile);
  const jsonBytes = files.get('ledger-backup.json');
  if (!jsonBytes) {
    throw new Error('备份包缺少 ledger-backup.json，请确认文件是否正确');
  }

  const meta = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));
  if (!meta || meta.app !== 'SimpleLedger' || !Array.isArray(meta.records)) {
    throw new Error('备份文件格式不匹配');
  }

  const imagesToRestore = [];
  const imagesMeta = Array.isArray(meta.imagesMeta) ? meta.imagesMeta : [];

  for (const im of imagesMeta) {
    const imgBytes = files.get(im.file);
    if (!imgBytes) continue;
    const blob = new Blob([imgBytes], { type: 'image/jpeg' });
    let thumbBlob = blob;
    try {
      const loaded = await loadImageFromBlob(blob);
      const td = fitDimensions(loaded.naturalWidth, loaded.naturalHeight, 280);
      const tc = document.createElement('canvas');
      tc.width = td.width;
      tc.height = td.height;
      const tctx = tc.getContext('2d');
      tctx.fillStyle = '#FFFFFF';
      tctx.fillRect(0, 0, td.width, td.height);
      tctx.drawImage(loaded, 0, 0, td.width, td.height);
      thumbBlob = await canvasToBlob(tc, 'image/jpeg', 0.55);
    } catch {
      thumbBlob = blob;
    }

    imagesToRestore.push({
      id: im.id,
      recordId: im.recordId,
      blob,
      thumbBlob,
      width: im.width || 0,
      height: im.height || 0,
      size: blob.size,
      thumbSize: thumbBlob.size,
      originalSize: im.originalSize || blob.size,
      mode: im.mode || 'receipt',
      createdAt: im.createdAt || Date.now(),
    });
  }

  return importBackupBulk(meta.records, imagesToRestore, mode);
}

/**
 * 触发浏览器标准文件下载
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * 检查浏览器是否支持原生文件分享（手机端可直接分享到微信/文件传输助手）
 */
export function canNativeShareFile(blob, filename) {
  try {
    if (!navigator.share || !navigator.canShare) return false;
    const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * 优先尝试系统分享（若用户取消不报错），不支持时自动降级为下载
 */
export async function shareOrDownload(blob, filename, title = filename, preferShare = false) {
  if (preferShare && canNativeShareFile(blob, filename)) {
    try {
      const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      await navigator.share({ title, files: [file] });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      // 分享失败回退到下载
    }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}
