/**
 * 收据图片智能压缩引擎
 * 针对小票、发票等文字单调场景：
 * - receipt 模式（推荐）：长边缩放至 1100px + 灰度化 + 对比度增强（白底更干净、黑字更锐利）+ JPEG 0.58，通常可将 3~5MB 照片压至 45~90KB
 * - color 模式：长边缩放至 1280px + JPEG 0.68，保留完整色彩（适合带红章的发票或彩色商品照片）
 */

export async function compressReceiptImage(fileOrBlob, mode = 'receipt') {
  const originalSize = fileOrBlob.size || 0;
  const img = await loadImageFromBlob(fileOrBlob);

  const isReceipt = mode === 'receipt';
  const maxSide = isReceipt ? 1100 : 1280;
  const quality = isReceipt ? 0.58 : 0.68;

  const { width, height } = fitDimensions(img.naturalWidth, img.naturalHeight, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: isReceipt });

  // 填充白底，防止透明 PNG 变黑底
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);

  if (isReceipt) {
    enhanceReceiptGrayscale(ctx, width, height);
  }

  const blob = await canvasToBlob(canvas, 'image/jpeg', quality);

  // 生成轻量缩略图用于列表与预览卡片（~8-15KB）
  const thumbDim = fitDimensions(width, height, 280);
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = thumbDim.width;
  thumbCanvas.height = thumbDim.height;
  const tctx = thumbCanvas.getContext('2d');
  tctx.fillStyle = '#FFFFFF';
  tctx.fillRect(0, 0, thumbDim.width, thumbDim.height);
  tctx.drawImage(canvas, 0, 0, thumbDim.width, thumbDim.height);
  const thumbBlob = await canvasToBlob(thumbCanvas, 'image/jpeg', 0.55);

  return {
    blob,
    thumbBlob,
    width,
    height,
    size: blob.size,
    originalSize,
    mode,
  };
}

/**
 * 收据灰度 + 自适应亮度/对比度增强：
 * 去除纸张泛黄与微弱阴影，提高文字锐度，极大提升 JPEG 压缩率
 */
function enhanceReceiptGrayscale(ctx, width, height) {
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const len = data.length;

  // 采样统计亮度分布（5% ~ 95% 分位做轻量自动色阶，避免过曝或全黑）
  const hist = new Uint32Array(256);
  const step = Math.max(4, Math.floor(len / 4 / 20000) * 4);
  let samples = 0;
  for (let i = 0; i < len; i += step) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    hist[lum]++;
    samples++;
  }

  let low = 15;
  let high = 235;
  let acc = 0;
  const lowCut = samples * 0.02;
  const highCut = samples * 0.92;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowCut) {
      low = Math.min(v, 90);
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= highCut) {
      high = Math.max(v, 165);
      break;
    }
  }
  const range = Math.max(40, high - low);

  // 构建 256 级查找表，极大加速像素处理
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let norm = ((v - low) / range) * 255;
    // 轻微 S 曲线：拉白纸底、压深文字
    norm = (norm - 128) * 1.18 + 138;
    if (norm > 236) norm = 255; // 干净纯白底显著减小 JPEG 体积
    lut[v] = norm < 0 ? 0 : norm > 255 ? 255 : norm;
  }

  for (let i = 0; i < len; i += 4) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    const out = lut[lum];
    data[i] = out;
    data[i + 1] = out;
    data[i + 2] = out;
  }

  ctx.putImageData(imageData, 0, 0);
}

export function fitDimensions(origW, origH, maxSide) {
  if (!origW || !origH) return { width: 1, height: 1 };
  const largest = Math.max(origW, origH);
  if (largest <= maxSide) return { width: origW, height: origH };
  const ratio = maxSide / largest;
  return {
    width: Math.max(1, Math.round(origW * ratio)),
    height: Math.max(1, Math.round(origH * ratio)),
  };
}

export function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.6) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas 导出图片失败'));
      },
      type,
      quality
    );
  });
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
