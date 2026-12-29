/**
 * 零依赖压缩 PDF 账单生成器（PDF 1.4 + DCTDecode 无损嵌入 JPEG）
 * 特点：
 * - 无需打包庞大中文字体（0 字体包袱、0 乱码风险）
 * - 第 1 页生成清晰的账单汇总封面，后续页按 A4 2x2（每页4张）或 1x2（每页2张）拼版排版收据
 * - 针对收据特化压缩：支持灰度增强 + 低体积高清晰 JPEG，100 张凭证 PDF 通常仅 3~5MB
 * - 每张收据标注与 XLSX 表格完全一致的凭证编号（R-001, R-002 ...）
 */

import { getCategory } from './categories.js';
import { getImageById } from './db.js';
import { canvasToBlob, loadImageFromBlob } from './image-compressor.js';
import { assignReceiptCodes } from './xlsx-exporter.js';

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const FONT_STACK = '"PingFang SC", "Microsoft YaHei", "HarmonyOS Sans SC", "Helvetica Neue", Arial, sans-serif';

const PRESETS = {
  compact: {
    width: 1190,
    height: 1684,
    coverQuality: 0.72,
    pageQuality: 0.54,
    forceGrayscaleReceipts: true,
  },
  standard: {
    width: 1588,
    height: 2246,
    coverQuality: 0.80,
    pageQuality: 0.70,
    forceGrayscaleReceipts: false,
  },
};

/**
 * 导出压缩 PDF Blob
 * @param {Array} records
 * @param {string} periodLabel
 * @param {{preset?: 'compact'|'standard', perPage?: 4|2, onProgress?: (done: number, total: number, msg: string) => void}} options
 */
export async function generatePdfBlob(records, periodLabel, options = {}) {
  const presetKey = options.preset === 'standard' ? 'standard' : 'compact';
  const preset = PRESETS[presetKey];
  const perPage = options.perPage === 2 ? 2 : 4;
  const projectName = (options.projectName || '').trim();
  const onProgress = options.onProgress || (() => {});

  const { sorted, receiptItems, totalReceipts } = assignReceiptCodes(records);
  const receiptPageCount = Math.ceil(receiptItems.length / perPage);
  const totalPages = 1 + receiptPageCount;

  const jpegPages = [];

  // 1. 生成封面汇总页
  onProgress(0, totalPages, '正在生成账单概览页...');
  const coverBytes = await renderSummaryCoverPage({
    sorted,
    periodLabel,
    projectName,
    totalReceipts,
    totalPages,
    preset,
  });
  jpegPages.push(coverBytes);
  onProgress(1, totalPages, `已完成第 1 / ${totalPages} 页`);

  // 2. 逐页生成收据拼版页（按页按需读图，防止一次性读入所有图片导致内存暴涨）
  for (let p = 0; p < receiptPageCount; p++) {
    const slice = receiptItems.slice(p * perPage, (p + 1) * perPage);
    const pageNo = p + 2;
    onProgress(pageNo - 1, totalPages, `正在压缩排版第 ${pageNo} / ${totalPages} 页...`);

    const pageBytes = await renderReceiptGridPage({
      items: slice,
      periodLabel,
      projectName,
      pageNo,
      totalPages,
      perPage,
      preset,
    });
    jpegPages.push(pageBytes);
    onProgress(pageNo, totalPages, `已完成第 ${pageNo} / ${totalPages} 页`);
  }

  onProgress(totalPages, totalPages, '正在封装 PDF 文件...');
  const pdfBlob = buildPdfFromJpegs(jpegPages);
  return {
    blob: pdfBlob,
    pageCount: totalPages,
    receiptCount: totalReceipts,
  };
}

async function renderSummaryCoverPage({ sorted, periodLabel, projectName, totalReceipts, totalPages, preset }) {
  const W = preset.width;
  const H = preset.height;
  const scale = W / 1190;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 背景白底
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  const pad = 70 * scale;

  // 顶部主题条
  ctx.fillStyle = '#0F766E';
  ctx.fillRect(0, 0, W, 16 * scale);

  // 标题与副标题
  const mainTitle = projectName ? `${projectName} · 收支与凭证汇总表` : '收支与凭证汇总表';
  const titleFontSize = mainTitle.length > 18 ? 36 : 44;
  ctx.fillStyle = '#0F172A';
  ctx.font = `700 ${titleFontSize * scale}px ${FONT_STACK}`;
  ctx.fillText(truncateText(ctx, mainTitle, W - pad * 2), pad, 108 * scale);

  ctx.fillStyle = '#64748B';
  ctx.font = `400 ${24 * scale}px ${FONT_STACK}`;
  ctx.fillText(`统计周期：${periodLabel}`, pad, 152 * scale);

  const genDate = new Date().toLocaleDateString('zh-CN');
  ctx.textAlign = 'right';
  ctx.fillText(`生成日期：${genDate}  ·  共 ${totalPages} 页`, W - pad, 152 * scale);
  ctx.textAlign = 'left';

  // 分割线
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2 * scale;
  ctx.beginPath();
  ctx.moveTo(pad, 182 * scale);
  ctx.lineTo(W - pad, 182 * scale);
  ctx.stroke();

  // 计算汇总数据
  let totalExpense = 0;
  let totalIncome = 0;
  const expCatMap = new Map();
  for (const r of sorted) {
    const amt = Number(r.amount) || 0;
    if (r.type === 'income') {
      totalIncome += amt;
    } else {
      totalExpense += amt;
      const cat = getCategory(r.category, 'expense');
      const prev = expCatMap.get(cat.name) || { name: cat.name, amount: 0, count: 0, color: cat.color };
      prev.amount += amt;
      prev.count += 1;
      expCatMap.set(cat.name, prev);
    }
  }
  const net = totalIncome - totalExpense;
  const expCats = [...expCatMap.values()].sort((a, b) => b.amount - a.amount).slice(0, 8);

  // 三大核心指标卡片
  const cardGap = 24 * scale;
  const cardW = (W - pad * 2 - cardGap * 2) / 3;
  const cardH = 152 * scale;
  const cardY = 218 * scale;

  drawSummaryCard(ctx, pad, cardY, cardW, cardH, scale, {
    label: '总支出',
    value: `¥${totalExpense.toFixed(2)}`,
    sub: `${sorted.filter((x) => x.type === 'expense').length} 笔支出`,
    accent: '#E11D48',
    bg: '#FFF1F2',
  });
  drawSummaryCard(ctx, pad + cardW + cardGap, cardY, cardW, cardH, scale, {
    label: '总收入',
    value: `¥${totalIncome.toFixed(2)}`,
    sub: `${sorted.filter((x) => x.type === 'income').length} 笔收入`,
    accent: '#059669',
    bg: '#ECFDF5',
  });
  drawSummaryCard(ctx, pad + (cardW + cardGap) * 2, cardY, cardW, cardH, scale, {
    label: '净结余',
    value: `${net >= 0 ? '¥' : '-¥'}${Math.abs(net).toFixed(2)}`,
    sub: `含收据凭证 ${totalReceipts} 张`,
    accent: '#0F766E',
    bg: '#F0FDFA',
  });

  // 支出分类排行
  let y = cardY + cardH + 68 * scale;
  ctx.fillStyle = '#0F172A';
  ctx.font = `700 ${30 * scale}px ${FONT_STACK}`;
  ctx.fillText('支出分类概览', pad, y);
  y += 38 * scale;

  if (expCats.length === 0) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = `400 ${24 * scale}px ${FONT_STACK}`;
    ctx.fillText('本周期暂无支出记录', pad, y + 20 * scale);
    y += 60 * scale;
  } else {
    const barMaxW = W - pad * 2 - 260 * scale;
    for (const c of expCats) {
      const pct = totalExpense > 0 ? c.amount / totalExpense : 0;

      ctx.fillStyle = '#1E293B';
      ctx.font = `600 ${23 * scale}px ${FONT_STACK}`;
      ctx.fillText(`${c.name}`, pad, y + 24 * scale);

      ctx.fillStyle = '#64748B';
      ctx.font = `400 ${20 * scale}px ${FONT_STACK}`;
      ctx.fillText(`${c.count} 笔 · ${(pct * 100).toFixed(1)}%`, pad + 135 * scale, y + 24 * scale);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#0F172A';
      ctx.font = `600 ${24 * scale}px ${FONT_STACK}`;
      ctx.fillText(`¥${c.amount.toFixed(2)}`, W - pad, y + 24 * scale);
      ctx.textAlign = 'left';

      // 进度条轨道
      const barY = y + 38 * scale;
      const barH = 14 * scale;
      drawRoundRect(ctx, pad, barY, W - pad * 2, barH, 7 * scale);
      ctx.fillStyle = '#F1F5F9';
      ctx.fill();

      const fillW = Math.max(14 * scale, (W - pad * 2) * pct);
      drawRoundRect(ctx, pad, barY, fillW, barH, 7 * scale);
      ctx.fillStyle = c.color || '#0F766E';
      ctx.fill();

      y += 72 * scale;
      if (y > H - 400 * scale) break;
    }
  }

  // 底部凭证说明框
  const boxY = Math.max(y + 24 * scale, H - 300 * scale);
  const boxH = 180 * scale;
  drawRoundRect(ctx, pad, boxY, W - pad * 2, boxH, 16 * scale);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2 * scale;
  ctx.stroke();

  ctx.fillStyle = '#0F766E';
  ctx.font = `700 ${24 * scale}px ${FONT_STACK}`;
  ctx.fillText('凭证对照说明', pad + 32 * scale, boxY + 48 * scale);

  ctx.fillStyle = '#475569';
  ctx.font = `400 ${21 * scale}px ${FONT_STACK}`;
  const rangeText =
    totalReceipts > 0
      ? `本 PDF 共收录 ${totalReceipts} 张收据凭证（编号 R-001 至 R-${String(totalReceipts).padStart(3, '0')}），分布于第 2 ~ ${totalPages} 页。`
      : '本周期账单未附带收据图片，仅展示收支概览。';
  ctx.fillText(rangeText, pad + 32 * scale, boxY + 94 * scale);
  ctx.fillText('每张凭证左上角编号与同期导出的 XLSX 账单「凭证编号」列一一对应，方便核对归档。', pad + 32 * scale, boxY + 134 * scale);

  // 页脚
  ctx.fillStyle = '#94A3B8';
  ctx.font = `400 ${19 * scale}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillText(`第 1 / ${totalPages} 页`, W / 2, H - 46 * scale);
  ctx.textAlign = 'left';

  const blob = await canvasToBlob(canvas, 'image/jpeg', preset.coverQuality);
  return new Uint8Array(await blob.arrayBuffer());
}

function drawSummaryCard(ctx, x, y, w, h, scale, { label, value, sub, accent, bg }) {
  drawRoundRect(ctx, x, y, w, h, 16 * scale);
  ctx.fillStyle = bg;
  ctx.fill();

  ctx.fillStyle = '#475569';
  ctx.font = `600 ${22 * scale}px ${FONT_STACK}`;
  ctx.fillText(label, x + 26 * scale, y + 42 * scale);

  ctx.fillStyle = accent;
  ctx.font = `700 ${36 * scale}px ${FONT_STACK}`;
  ctx.fillText(value, x + 26 * scale, y + 96 * scale);

  ctx.fillStyle = '#64748B';
  ctx.font = `400 ${19 * scale}px ${FONT_STACK}`;
  ctx.fillText(sub, x + 26 * scale, y + 132 * scale);
}

async function renderReceiptGridPage({ items, periodLabel, projectName, pageNo, totalPages, perPage, preset }) {
  const W = preset.width;
  const H = preset.height;
  const scale = W / 1190;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: preset.forceGrayscaleReceipts });

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  const pad = 48 * scale;
  const headerH = 72 * scale;
  const footerH = 44 * scale;

  // 顶部简洁页眉
  const headerTitle = projectName
    ? `${projectName} · 收据凭证附件（${periodLabel}）`
    : `收据凭证附件 · ${periodLabel}`;
  ctx.fillStyle = '#0F172A';
  ctx.font = `700 ${24 * scale}px ${FONT_STACK}`;
  ctx.fillText(truncateText(ctx, headerTitle, W - pad * 2 - 180 * scale), pad, 52 * scale);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748B';
  ctx.font = `400 ${20 * scale}px ${FONT_STACK}`;
  ctx.fillText(`第 ${pageNo} / ${totalPages} 页`, W - pad, 52 * scale);
  ctx.textAlign = 'left';

  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1.5 * scale;
  ctx.beginPath();
  ctx.moveTo(pad, headerH);
  ctx.lineTo(W - pad, headerH);
  ctx.stroke();

  const cols = perPage === 2 ? 1 : 2;
  const rows = 2;
  const gap = 22 * scale;
  const gridTop = headerH + 20 * scale;
  const gridH = H - gridTop - footerH - 12 * scale;
  const gridW = W - pad * 2;
  const cellW = (gridW - gap * (cols - 1)) / cols;
  const cellH = (gridH - gap * (rows - 1)) / rows;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + gap);
    const y = gridTop + row * (cellH + gap);

    // 卡片边框
    drawRoundRect(ctx, x, y, cellW, cellH, 12 * scale);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.5 * scale;
    ctx.stroke();

    // 卡片顶部元信息区
    const metaH = 82 * scale;
    ctx.save();
    drawRoundRect(ctx, x, y, cellW, metaH, 12 * scale);
    ctx.clip();
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(x, y, cellW, metaH);
    ctx.restore();

    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1 * scale;
    ctx.beginPath();
    ctx.moveTo(x, y + metaH);
    ctx.lineTo(x + cellW, y + metaH);
    ctx.stroke();

    const rec = item.record;
    const cat = getCategory(rec.category, rec.type);

    // 编号徽章 R-001
    const badgeX = x + 14 * scale;
    const badgeY = y + 12 * scale;
    const badgeW = 86 * scale;
    const badgeH = 30 * scale;
    drawRoundRect(ctx, badgeX, badgeY, badgeW, badgeH, 6 * scale);
    ctx.fillStyle = '#0F766E';
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${18 * scale}px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.fillText(item.code, badgeX + badgeW / 2, badgeY + 21 * scale);
    ctx.textAlign = 'left';

    // 日期 + 分类
    ctx.fillStyle = '#1E293B';
    ctx.font = `600 ${20 * scale}px ${FONT_STACK}`;
    ctx.fillText(`${rec.date} · ${cat.name}`, badgeX + badgeW + 12 * scale, badgeY + 22 * scale);

    // 金额右对齐
    const sign = rec.type === 'income' ? '+' : '-';
    ctx.textAlign = 'right';
    ctx.fillStyle = rec.type === 'income' ? '#059669' : '#E11D48';
    ctx.font = `700 ${22 * scale}px ${FONT_STACK}`;
    ctx.fillText(`${sign}¥${Number(rec.amount).toFixed(2)}`, x + cellW - 14 * scale, badgeY + 22 * scale);
    ctx.textAlign = 'left';

    // 第二行：备注
    ctx.fillStyle = '#64748B';
    ctx.font = `400 ${18 * scale}px ${FONT_STACK}`;
    const noteText = rec.note ? truncateText(ctx, `备注：${rec.note}`, cellW - 28 * scale) : '备注：无';
    ctx.fillText(noteText, x + 14 * scale, y + 68 * scale);

    // 主体图片区
    const imgPad = 12 * scale;
    const areaX = x + imgPad;
    const areaY = y + metaH + imgPad;
    const areaW = cellW - imgPad * 2;
    const areaH = cellH - metaH - imgPad * 2;

    try {
      const imgRecord = await getImageById(item.imageId);
      if (imgRecord && imgRecord.blob) {
        const img = await loadImageFromBlob(imgRecord.blob);
        const ratio = Math.min(areaW / img.naturalWidth, areaH / img.naturalHeight);
        const dw = Math.max(1, Math.round(img.naturalWidth * ratio));
        const dh = Math.max(1, Math.round(img.naturalHeight * ratio));
        const dx = Math.round(areaX + (areaW - dw) / 2);
        const dy = Math.round(areaY + (areaH - dh) / 2);

        ctx.drawImage(img, dx, dy, dw, dh);

        // 极致压缩模式下，如果原图是彩色图，在导出时再对图片区域做灰度化进一步压小体积
        if (preset.forceGrayscaleReceipts && imgRecord.mode !== 'receipt') {
          grayscaleRegion(ctx, dx, dy, dw, dh);
        }
      } else {
        drawMissingPlaceholder(ctx, areaX, areaY, areaW, areaH, scale);
      }
    } catch {
      drawMissingPlaceholder(ctx, areaX, areaY, areaW, areaH, scale);
    }
  }

  // 页脚
  ctx.fillStyle = '#94A3B8';
  ctx.font = `400 ${17 * scale}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillText(`第 ${pageNo} / ${totalPages} 页`, W / 2, H - 18 * scale);
  ctx.textAlign = 'left';

  const blob = await canvasToBlob(canvas, 'image/jpeg', preset.pageQuality);
  return new Uint8Array(await blob.arrayBuffer());
}

function grayscaleRegion(ctx, x, y, w, h) {
  const imgData = ctx.getImageData(x, y, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    let g = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    g = (g - 128) * 1.12 + 134;
    if (g > 238) g = 255;
    if (g < 0) g = 0;
    d[i] = g;
    d[i + 1] = g;
    d[i + 2] = g;
  }
  ctx.putImageData(imgData, x, y);
}

function drawMissingPlaceholder(ctx, x, y, w, h, scale) {
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#94A3B8';
  ctx.font = `400 ${20 * scale}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillText('图片已丢失或无法读取', x + w / 2, y + h / 2);
  ctx.textAlign = 'left';
}

function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}...`).width > maxWidth) {
    s = s.slice(0, -1);
  }
  return `${s}...`;
}

function drawRoundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * 解析 JPEG 帧头获取精确像素宽高与通道数
 */
function parseJpegInfo(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('非有效 JPEG 数据');
  }
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    while (i < bytes.length && bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker >= 0xd0 && marker <= 0xd8) continue;

    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2 ||
      marker === 0xc3
    ) {
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      const components = bytes[i + 7];
      return { width, height, components };
    }
    i += segLen;
  }
  throw new Error('无法解析 JPEG 尺寸信息');
}

/**
 * 将多页 JPEG 字节流直接封装为标准 PDF 1.4 Blob
 */
function buildPdfFromJpegs(jpegList) {
  const enc = new TextEncoder();
  const chunks = [];
  let byteLength = 0;

  const pushStr = (s) => {
    const b = enc.encode(s);
    chunks.push(b);
    byteLength += b.length;
  };
  const pushBytes = (b) => {
    chunks.push(b);
    byteLength += b.length;
  };

  // PDF 头部（含二进制注释行，符合 PDF 规范）
  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const offsets = [0]; // index 0 = free object 0
  const pageObjIds = [];
  const totalPages = jpegList.length;

  // 对象编号分配：
  // 1: Catalog
  // 2: Pages
  // 每页 i (0..N-1):
  //   pageId  = 3 + i * 3
  //   imgId   = 4 + i * 3
  //   contId  = 5 + i * 3
  for (let i = 0; i < totalPages; i++) {
    pageObjIds.push(3 + i * 3);
  }

  // 1 0 obj (Catalog)
  offsets[1] = byteLength;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2 0 obj (Pages)
  offsets[2] = byteLength;
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`
  );

  for (let i = 0; i < totalPages; i++) {
    const jpeg = jpegList[i];
    const info = parseJpegInfo(jpeg);
    const colorSpace = info.components === 1 ? '/DeviceGray' : '/DeviceRGB';

    const pageId = 3 + i * 3;
    const imgId = 4 + i * 3;
    const contId = 5 + i * 3;

    // Page object
    offsets[pageId] = byteLength;
    pushStr(
      `${pageId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT} ${A4_HEIGHT_PT}] ` +
        `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contId} 0 R >>\n` +
        `endobj\n`
    );

    // Image XObject
    offsets[imgId] = byteLength;
    pushStr(
      `${imgId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} ` +
        `/ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\n` +
        `stream\n`
    );
    pushBytes(jpeg);
    pushStr('\nendstream\nendobj\n');

    // Content stream
    const contentStr = `q\n${A4_WIDTH_PT} 0 0 ${A4_HEIGHT_PT} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = enc.encode(contentStr);
    offsets[contId] = byteLength;
    pushStr(
      `${contId} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`
    );
    pushBytes(contentBytes);
    pushStr('endstream\nendobj\n');
  }

  // xref 交叉引用表
  const xrefOffset = byteLength;
  const objCount = offsets.length;
  pushStr(`xref\n0 ${objCount}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < objCount; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }

  // trailer
  pushStr(
    `trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return new Blob(chunks, { type: 'application/pdf' });
}
