import {
  canNativeShareFile,
  downloadBlob,
  exportFullBackupZip,
  importFullBackupZip,
  shareOrDownload,
} from './backup.js';
import { getCategoriesByType, getCategory } from './categories.js';
import {
  clearAllData,
  deleteRecord,
  getAllRecords,
  getImagesByIds,
  getStorageInfo,
  requestPersistentStorage,
  saveRecordWithImages,
} from './db.js';
import { seedDemoRecords } from './demo-data.js';
import { compressReceiptImage, formatBytes } from './image-compressor.js';
import { generatePdfBlob } from './pdf-exporter.js';
import { generateXlsxBlob } from './xlsx-exporter.js';

const MAX_IMAGES_PER_RECORD = 6;

const state = {
  activeTab: 'ledger',
  currentMonth: getCurrentMonthStr(),
  allRecords: [],
  searchText: '',
  onlyReceipts: false,
  statsType: 'expense',
  exportScope: 'month',
  pdfPreset: 'compact',
  pdfPerPage: 4,
  lastPdf: null, // { blob, filename, url }
  // 编辑器临时状态
  editingRecordId: null,
  formType: 'expense',
  formCategory: 'meals',
  compressMode: 'receipt',
  draftImages: [], // [{ id?, blob, thumbBlob, thumbUrl, fullUrl, width, height, size, originalSize, mode, isExisting }]
  removedImageIds: [],
  // 详情弹窗状态
  viewingRecord: null,
  detailObjectUrls: [],
};

const $ = (id) => document.getElementById(id);

function getCurrentMonthStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getTodayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function formatMonthDisplay(ym) {
  const [y, m] = ym.split('-');
  return `${y}年${Number(m)}月`;
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatMoney(val) {
  return (Number(val) || 0).toFixed(2);
}

function formatDayLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${m}月${d}日 ${weeks[dt.getDay()]}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
}

// ===== 初始化 =====
async function init() {
  registerServiceWorker();
  bindEvents();
  initDefaultDates();
  updateMonthDisplay();
  await requestPersistentStorage();
  await reloadAllData();
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker
      .register('./sw.js')
      .then(() => {
        updateOfflineIndicator();
      })
      .catch(() => {
        // 忽略开发环境非 HTTPS 情况
      });
  }
  window.addEventListener('online', updateOfflineIndicator);
  window.addEventListener('offline', updateOfflineIndicator);
  updateOfflineIndicator();
}

function updateOfflineIndicator() {
  const el = $('offlineStatus');
  if (!navigator.onLine) {
    el.textContent = '离线模式运行中 · 数据存本机';
  } else {
    el.textContent = '纯本地存储 · 离线可用';
  }
}

function initDefaultDates() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const lastDay = new Date(y, now.getMonth() + 1, 0).getDate();
  $('exportStartDate').value = `${y}-${m}-01`;
  $('exportEndDate').value = `${y}-${m}-${String(lastDay).padStart(2, '0')}`;
  try {
    const savedName = localStorage.getItem('ledger_project_name') || '';
    $('exportProjectName').value = savedName;
  } catch {
    // ignore
  }
}

function getExportProjectName() {
  const el = $('exportProjectName');
  return el ? el.value.trim() : '';
}

function sanitizeFilePrefix(name) {
  const clean = (name || '').trim().replace(/[\\/:*?"<>|]/g, '_');
  return clean ? `${clean}_` : '';
}

async function reloadAllData() {
  state.allRecords = await getAllRecords();
  renderActiveView();
}

function getMonthRecords(ym = state.currentMonth) {
  return state.allRecords.filter((r) => (r.month || r.date.slice(0, 7)) === ym);
}

function updateMonthDisplay() {
  $('btnCurrentMonth').textContent = formatMonthDisplay(state.currentMonth);
}

// ===== 视图切换与渲染 =====
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${tab}`);
  });
  // 月份切换器在账单、统计、导出（按月模式）中均有用
  $('globalMonthSwitcher').style.visibility = tab === 'data' ? 'hidden' : 'visible';
  renderActiveView();
}

function renderActiveView() {
  if (state.activeTab === 'ledger') renderLedgerView();
  else if (state.activeTab === 'stats') renderStatsView();
  else if (state.activeTab === 'export') renderExportView();
  else if (state.activeTab === 'data') renderDataView();
}

// ===== 视图 1：账单流水 =====
function renderLedgerView() {
  const monthRecords = getMonthRecords();
  let exp = 0;
  let inc = 0;
  let receipts = 0;
  for (const r of monthRecords) {
    if (r.type === 'income') inc += Number(r.amount) || 0;
    else exp += Number(r.amount) || 0;
    receipts += (r.imageIds || []).length;
  }

  $('sumExpense').textContent = formatMoney(exp);
  $('sumIncome').textContent = formatMoney(inc);
  const bal = inc - exp;
  $('sumBalance').textContent = `${bal < 0 ? '-' : ''}${formatMoney(Math.abs(bal))}`;
  $('sumReceipts').textContent = `${receipts} 张`;

  // 过滤
  const kw = state.searchText.trim().toLowerCase();
  const filtered = monthRecords.filter((r) => {
    if (state.onlyReceipts && !(r.imageIds && r.imageIds.length > 0)) return false;
    if (!kw) return true;
    const cat = getCategory(r.category, r.type);
    return (
      (r.note || '').toLowerCase().includes(kw) ||
      cat.name.toLowerCase().includes(kw) ||
      String(r.amount).includes(kw)
    );
  });

  const container = $('recordsContainer');
  if (filtered.length === 0) {
    const isFiltered = kw || state.onlyReceipts;
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-emoji">${isFiltered ? '🔎' : '🧾'}</div>
        <div><strong>${isFiltered ? '没有找到匹配的账单' : `${formatMonthDisplay(state.currentMonth)} 还没有记账`}</strong></div>
        <p>${isFiltered ? '试试清除筛选条件或切换月份' : '点击右上角「+ 记一笔」，拍张小票试试看'}</p>
        ${
          !isFiltered && state.allRecords.length === 0
            ? '<button class="btn outline small" id="btnEmptySeed" type="button">导入几笔示例账单体验</button>'
            : ''
        }
      </div>
    `;
    const seedBtn = $('btnEmptySeed');
    if (seedBtn) seedBtn.addEventListener('click', handleSeedDemo);
    return;
  }

  // 按日期分组
  const groups = new Map();
  for (const r of filtered) {
    if (!groups.has(r.date)) groups.set(r.date, []);
    groups.get(r.date).push(r);
  }

  let html = '';
  for (const [dateStr, list] of groups.entries()) {
    let dayExp = 0;
    let dayInc = 0;
    for (const item of list) {
      if (item.type === 'income') dayInc += Number(item.amount) || 0;
      else dayExp += Number(item.amount) || 0;
    }
    const daySummaryParts = [];
    if (dayExp > 0) daySummaryParts.push(`支 ¥${formatMoney(dayExp)}`);
    if (dayInc > 0) daySummaryParts.push(`收 ¥${formatMoney(dayInc)}`);

    html += `
      <div class="day-group">
        <div class="day-header">
          <span>${formatDayLabel(dateStr)}</span>
          <span>${daySummaryParts.join(' · ')}</span>
        </div>
        <div class="day-card">
          ${list
            .map((r) => {
              const cat = getCategory(r.category, r.type);
              const imgCount = (r.imageIds || []).length;
              const sign = r.type === 'income' ? '+' : '-';
              return `
                <div class="record-item" data-id="${escapeHtml(r.id)}">
                  <div class="cat-avatar" style="background: ${cat.color}18">${cat.icon}</div>
                  <div class="record-main">
                    <div class="record-top">
                      <span class="record-cat">${escapeHtml(cat.name)}</span>
                      ${imgCount > 0 ? `<span class="receipt-tag">🧾 ${imgCount}张</span>` : ''}
                    </div>
                    <div class="record-note">${escapeHtml(r.note || '无备注')}</div>
                  </div>
                  <div class="record-amount ${r.type}">${sign}¥${formatMoney(r.amount)}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }
  container.innerHTML = html;

  container.querySelectorAll('.record-item').forEach((el) => {
    el.addEventListener('click', () => openDetailModal(el.dataset.id));
  });
}

// ===== 视图 2：月度统计 =====
function renderStatsView() {
  const monthRecords = getMonthRecords().filter((r) => r.type === state.statsType);
  const total = monthRecords.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  $('statsTotalLabel').textContent = `${formatMonthDisplay(state.currentMonth)}总${state.statsType === 'income' ? '收入' : '支出'}`;
  $('statsTotalAmount').textContent = `¥${formatMoney(total)}`;
  $('statsTotalAmount').className = state.statsType === 'income' ? 'text-income' : 'text-expense';

  const map = new Map();
  for (const r of monthRecords) {
    const cat = getCategory(r.category, r.type);
    const prev = map.get(cat.id) || { cat, amount: 0, count: 0 };
    prev.amount += Number(r.amount) || 0;
    prev.count += 1;
    map.set(cat.id, prev);
  }

  const list = [...map.values()].sort((a, b) => b.amount - a.amount);
  const box = $('statsChartList');
  if (list.length === 0) {
    box.innerHTML = `<div class="empty-state"><div class="empty-emoji">📊</div><div>本月暂无${state.statsType === 'income' ? '收入' : '支出'}记录</div></div>`;
    return;
  }

  box.innerHTML = list
    .map(({ cat, amount, count }) => {
      const pct = total > 0 ? (amount / total) * 100 : 0;
      return `
        <div class="stats-item">
          <div class="stats-item-head">
            <div class="stats-item-left">
              <span>${cat.icon}</span>
              <strong>${escapeHtml(cat.name)}</strong>
              <span class="stats-pct">${count} 笔 · ${pct.toFixed(1)}%</span>
            </div>
            <strong>¥${formatMoney(amount)}</strong>
          </div>
          <div class="stats-bar-track">
            <div class="stats-bar-fill" style="width:${Math.max(2, pct).toFixed(1)}%; background:${cat.color}"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ===== 视图 3：账单导出 =====
function getExportSelection() {
  if (state.exportScope === 'month') {
    return {
      records: getMonthRecords(),
      label: formatMonthDisplay(state.currentMonth),
      fileTag: state.currentMonth,
    };
  }
  if (state.exportScope === 'custom') {
    const s = $('exportStartDate').value;
    const e = $('exportEndDate').value;
    const records = state.allRecords.filter((r) => {
      if (s && r.date < s) return false;
      if (e && r.date > e) return false;
      return true;
    });
    return {
      records,
      label: `${s || '起'} 至 ${e || '今'}`,
      fileTag: `${s || 'start'}_${e || 'end'}`,
    };
  }
  return {
    records: state.allRecords,
    label: '全部账单',
    fileTag: 'all',
  };
}

function renderExportView() {
  const { records } = getExportSelection();
  let exp = 0;
  let inc = 0;
  let receiptCount = 0;
  for (const r of records) {
    if (r.type === 'income') inc += Number(r.amount) || 0;
    else exp += Number(r.amount) || 0;
    receiptCount += (r.imageIds || []).length;
  }

  $('exportRangeBadge').textContent = `${records.length} 笔 · ${receiptCount} 张凭证`;
  $('expPreviewExpense').textContent = `¥${formatMoney(exp)}`;
  $('expPreviewIncome').textContent = `¥${formatMoney(inc)}`;
  $('expPreviewReceipts').textContent = `${receiptCount} 张`;

  // 检测是否支持移动端原生文件分享
  const testBlob = new Blob(['a'], { type: 'application/pdf' });
  const supportsShare = canNativeShareFile(testBlob, 'test.pdf');
  $('btnShareXlsx').classList.toggle('hidden', !supportsShare);
  $('btnShareLastPdf').classList.toggle('hidden', !supportsShare);
}

async function handleExportXlsx(preferShare = false) {
  const { records, label, fileTag } = getExportSelection();
  if (records.length === 0) {
    showToast('当前范围内没有账单记录');
    return;
  }
  const projectName = getExportProjectName();
  const btn = $('btnExportXlsx');
  btn.disabled = true;
  try {
    const blob = await generateXlsxBlob(records, label, { projectName });
    const filename = `${sanitizeFilePrefix(projectName)}收支账单_${fileTag}.xlsx`;
    const res = await shareOrDownload(blob, filename, filename, preferShare);
    if (res === 'shared') showToast('已调起分享');
    else if (res === 'downloaded') showToast(`已导出 ${filename}（${formatBytes(blob.size)}）`);
  } catch (err) {
    console.error(err);
    showToast(`导出 XLSX 失败：${err.message || err}`);
  } finally {
    btn.disabled = false;
  }
}

async function handleExportPdf() {
  const { records, label, fileTag } = getExportSelection();
  if (records.length === 0) {
    showToast('当前范围内没有账单记录');
    return;
  }

  const projectName = getExportProjectName();
  const btn = $('btnExportPdf');
  const progBox = $('pdfProgressBox');
  const progText = $('pdfProgressText');
  const progFill = $('pdfProgressFill');
  const resultBox = $('pdfResultBox');

  btn.disabled = true;
  progBox.classList.remove('hidden');
  resultBox.classList.add('hidden');
  progFill.style.width = '5%';

  try {
    const { blob, pageCount, receiptCount } = await generatePdfBlob(records, label, {
      preset: state.pdfPreset,
      perPage: state.pdfPerPage,
      projectName,
      onProgress(done, total, msg) {
        const pct = total > 0 ? Math.round((done / total) * 100) : 50;
        progText.textContent = msg;
        progFill.style.width = `${Math.max(8, pct)}%`;
      },
    });

    if (state.lastPdf && state.lastPdf.url) {
      URL.revokeObjectURL(state.lastPdf.url);
    }
    const filename = `${sanitizeFilePrefix(projectName)}收据凭证_${fileTag}.pdf`;
    const url = URL.createObjectURL(blob);
    state.lastPdf = { blob, filename, url };

    $('pdfResultInfo').textContent = `已生成 ${pageCount} 页（含 ${receiptCount} 张收据），体积仅 ${formatBytes(blob.size)}`;
    resultBox.classList.remove('hidden');

    // 自动触发下载，方便用户直接拿到文件
    downloadBlob(blob, filename);
    showToast(`PDF 已生成并开始下载（${formatBytes(blob.size)}）`);
  } catch (err) {
    console.error(err);
    showToast(`生成 PDF 失败：${err.message || err}`);
  } finally {
    btn.disabled = false;
    progBox.classList.add('hidden');
  }
}

// ===== 视图 4：本地存储与备份 =====
async function renderDataView() {
  const info = await getStorageInfo();
  $('stRecords').textContent = `${info.recordCount} 笔`;
  $('stImages').textContent = `${info.imageCount} 张`;
  $('stImgSize').textContent = formatBytes(info.imagesBytes);
  $('stQuota').textContent = info.quota ? formatBytes(info.quota) : '动态分配';
  $('persistBadge').textContent = info.persisted ? '持久化已开启' : '标准本地存储';
}

async function handleBackupZip() {
  const btn = $('btnBackupZip');
  btn.disabled = true;
  try {
    const projectName = getExportProjectName();
    const blob = await exportFullBackupZip();
    const filename = `${sanitizeFilePrefix(projectName)}账目全量备份_${getTodayStr()}.zip`;
    await shareOrDownload(blob, filename, filename, false);
    showToast(`备份成功（${formatBytes(blob.size)}）`);
  } catch (err) {
    console.error(err);
    showToast(`备份失败：${err.message || err}`);
  } finally {
    btn.disabled = false;
  }
}

async function handleRestoreZipFile(file) {
  if (!file) return;
  const replace = confirm('请选择恢复方式：\n\n点「确定」= 合并导入（保留现有记录并补充/更新备份记录）\n点「取消」= 放弃本次导入');
  if (!replace) return;

  try {
    const res = await importFullBackupZip(file, 'merge');
    await reloadAllData();
    showToast(`已恢复 ${res.records} 笔账单与 ${res.images} 张收据`);
  } catch (err) {
    console.error(err);
    showToast(`恢复失败：${err.message || err}`);
  }
}

async function handleSeedDemo() {
  try {
    showToast('正在生成示例账单与模拟小票...');
    const count = await seedDemoRecords();
    state.currentMonth = getCurrentMonthStr();
    updateMonthDisplay();
    await reloadAllData();
    showToast(`已导入 ${count} 笔演示账单（含 4 张小票）`);
  } catch (err) {
    console.error(err);
    showToast(`导入失败：${err.message || err}`);
  }
}

async function handleClearAll() {
  if (!confirm('确定要清空本地全部账单和收据图片吗？建议先导出 ZIP 备份，此操作无法撤销。')) return;
  await clearAllData();
  await reloadAllData();
  showToast('已清空全部本地数据');
}

// ===== 记一笔 / 编辑弹窗 =====
function cleanupDraftUrls() {
  for (const img of state.draftImages) {
    if (img.thumbUrl) URL.revokeObjectURL(img.thumbUrl);
    if (img.fullUrl) URL.revokeObjectURL(img.fullUrl);
  }
  state.draftImages = [];
  state.removedImageIds = [];
}

async function openEditorModal(record = null) {
  cleanupDraftUrls();
  state.editingRecordId = record ? record.id : null;
  $('editorTitle').textContent = record ? '编辑账单' : '记一笔';

  state.formType = record ? record.type : 'expense';
  state.formCategory = record ? record.category : getCategoriesByType(state.formType)[0].id;
  $('fieldAmount').value = record ? String(record.amount) : '';
  $('fieldDate').value = record ? record.date : getTodayStr();
  $('fieldNote').value = record ? record.note || '' : '';

  syncFormTypeUI();
  renderCategoryGrid();

  if (record && record.imageIds && record.imageIds.length > 0) {
    const imgs = await getImagesByIds(record.imageIds);
    state.draftImages = imgs.map((im) => ({
      id: im.id,
      blob: im.blob,
      thumbBlob: im.thumbBlob || im.blob,
      thumbUrl: URL.createObjectURL(im.thumbBlob || im.blob),
      fullUrl: URL.createObjectURL(im.blob),
      width: im.width,
      height: im.height,
      size: im.size || im.blob.size,
      originalSize: im.originalSize || im.blob.size,
      mode: im.mode || 'receipt',
      createdAt: im.createdAt,
      isExisting: true,
    }));
  }
  renderEditorThumbs();

  $('editorModal').classList.remove('hidden');
  setTimeout(() => $('fieldAmount').focus(), 60);
}

function closeEditorModal() {
  $('editorModal').classList.add('hidden');
  cleanupDraftUrls();
}

function syncFormTypeUI() {
  document.querySelectorAll('#formTypeSwitch .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.type === state.formType);
  });
}

function renderCategoryGrid() {
  const cats = getCategoriesByType(state.formType);
  if (!cats.some((c) => c.id === state.formCategory)) {
    state.formCategory = cats[0].id;
  }
  const grid = $('categoryGrid');
  grid.innerHTML = cats
    .map(
      (c) => `
      <button type="button" class="cat-tile ${c.id === state.formCategory ? 'active' : ''}" data-cat="${c.id}">
        <span class="cat-emoji">${c.icon}</span>
        <span>${escapeHtml(c.name)}</span>
      </button>
    `
    )
    .join('');

  grid.querySelectorAll('.cat-tile').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.formCategory = btn.dataset.cat;
      grid.querySelectorAll('.cat-tile').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
}

async function handleSelectedImageFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const remain = MAX_IMAGES_PER_RECORD - state.draftImages.length;
  if (remain <= 0) {
    showToast(`单笔最多附带 ${MAX_IMAGES_PER_RECORD} 张收据`);
    return;
  }
  const toProcess = files.slice(0, remain);
  const statusEl = $('compressStatus');
  statusEl.classList.remove('hidden');

  try {
    for (let i = 0; i < toProcess.length; i++) {
      statusEl.textContent = `正在智能压缩第 ${i + 1} / ${toProcess.length} 张收据...`;
      const compressed = await compressReceiptImage(toProcess[i], state.compressMode);
      state.draftImages.push({
        ...compressed,
        thumbUrl: URL.createObjectURL(compressed.thumbBlob),
        fullUrl: URL.createObjectURL(compressed.blob),
        isExisting: false,
      });
    }
    renderEditorThumbs();
  } catch (err) {
    console.error(err);
    showToast('图片处理失败，请确认选择的是有效图片');
  } finally {
    statusEl.classList.add('hidden');
  }
}

function renderEditorThumbs() {
  const list = $('editorThumbList');
  if (state.draftImages.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = state.draftImages
    .map((im, idx) => {
      const savedPct =
        im.originalSize > im.size
          ? `省${Math.round((1 - im.size / im.originalSize) * 100)}%`
          : '';
      const metaLabel = `${formatBytes(im.size)}${savedPct ? ` · ${savedPct}` : ''}`;
      return `
        <div class="thumb-card">
          <img src="${im.thumbUrl}" alt="收据预览" data-idx="${idx}" />
          <button type="button" class="thumb-remove" data-remove="${idx}" aria-label="移除">✕</button>
          <div class="thumb-meta">${metaLabel}</div>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('img').forEach((imgEl) => {
    imgEl.addEventListener('click', () => {
      const item = state.draftImages[Number(imgEl.dataset.idx)];
      if (!item) return;
      const meta = `压缩后 ${formatBytes(item.size)}（原图 ${formatBytes(item.originalSize)} · ${item.mode === 'receipt' ? '黑白增强' : '彩色压缩'}）`;
      openLightbox(item.fullUrl, meta);
    });
  });

  list.querySelectorAll('.thumb-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.remove);
      const removed = state.draftImages.splice(idx, 1)[0];
      if (removed) {
        if (removed.isExisting && removed.id) {
          state.removedImageIds.push(removed.id);
        }
        if (removed.thumbUrl) URL.revokeObjectURL(removed.thumbUrl);
        if (removed.fullUrl) URL.revokeObjectURL(removed.fullUrl);
      }
      renderEditorThumbs();
    });
  });
}

async function handleSaveRecord(e) {
  e.preventDefault();
  const amount = parseFloat($('fieldAmount').value);
  if (!Number.isFinite(amount) || amount <= 0) {
    showToast('请输入有效的金额');
    $('fieldAmount').focus();
    return;
  }
  const date = $('fieldDate').value;
  if (!date) {
    showToast('请选择日期');
    return;
  }

  const saveBtn = $('btnSaveRecord');
  saveBtn.disabled = true;
  try {
    const existing = state.editingRecordId
      ? state.allRecords.find((r) => r.id === state.editingRecordId)
      : null;

    await saveRecordWithImages(
      {
        id: state.editingRecordId || undefined,
        type: state.formType,
        amount,
        category: state.formCategory,
        date,
        note: $('fieldNote').value,
        createdAt: existing ? existing.createdAt : undefined,
      },
      state.draftImages,
      state.removedImageIds
    );

    const recordMonth = date.slice(0, 7);
    state.currentMonth = recordMonth;
    updateMonthDisplay();
    closeEditorModal();
    await reloadAllData();
    showToast(existing ? '账单已更新' : '已保存到本地');
  } catch (err) {
    console.error(err);
    showToast(`保存失败：${err.message || err}`);
  } finally {
    saveBtn.disabled = false;
  }
}

// ===== 详情弹窗 =====
function cleanupDetailUrls() {
  for (const u of state.detailObjectUrls) URL.revokeObjectURL(u);
  state.detailObjectUrls = [];
}

async function openDetailModal(recordId) {
  const rec = state.allRecords.find((r) => r.id === recordId);
  if (!rec) return;
  cleanupDetailUrls();
  state.viewingRecord = rec;

  const cat = getCategory(rec.category, rec.type);
  const sign = rec.type === 'income' ? '+' : '-';
  const imgs = rec.imageIds && rec.imageIds.length ? await getImagesByIds(rec.imageIds) : [];

  const thumbsHtml = imgs.length
    ? `
      <div class="form-section" style="margin-top: 12px;">
        <div class="field-label">收据凭证（点击查看大图）</div>
        <div class="thumb-list" id="detailThumbList">
          ${imgs
            .map((im, i) => {
              const tUrl = URL.createObjectURL(im.thumbBlob || im.blob);
              const fUrl = URL.createObjectURL(im.blob);
              state.detailObjectUrls.push(tUrl, fUrl);
              return `
                <div class="thumb-card">
                  <img src="${tUrl}" data-full="${fUrl}" data-meta="本地存储 ${formatBytes(im.size || im.blob.size)}（原图 ${formatBytes(im.originalSize || im.blob.size)}）" alt="凭证${i + 1}" />
                  <div class="thumb-meta">${formatBytes(im.size || im.blob.size)}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `
    : '<div class="muted" style="margin-top:8px;">此笔账单未附带收据图片</div>';

  $('detailBody').innerHTML = `
    <div class="detail-hero">
      <div style="display:flex;align-items:center;gap:10px;">
        <div class="cat-avatar" style="background:${cat.color}18">${cat.icon}</div>
        <div>
          <div style="font-weight:700;font-size:16px;">${escapeHtml(cat.name)}</div>
          <div class="muted">${rec.type === 'income' ? '收入' : '支出'}</div>
        </div>
      </div>
      <div class="detail-amount ${rec.type === 'income' ? 'text-income' : 'text-expense'}">${sign}¥${formatMoney(rec.amount)}</div>
    </div>
    <div class="detail-rows">
      <div class="detail-row"><span>记账日期</span><span>${escapeHtml(rec.date)}</span></div>
      <div class="detail-row"><span>备注说明</span><span>${escapeHtml(rec.note || '无')}</span></div>
    </div>
    ${thumbsHtml}
  `;

  $('detailBody').querySelectorAll('#detailThumbList img').forEach((el) => {
    el.addEventListener('click', () => openLightbox(el.dataset.full, el.dataset.meta));
  });

  $('detailModal').classList.remove('hidden');
}

function closeDetailModal() {
  $('detailModal').classList.add('hidden');
  cleanupDetailUrls();
  state.viewingRecord = null;
}

// ===== 灯箱 =====
function openLightbox(url, metaText = '') {
  $('lightboxImg').src = url;
  $('lightboxMeta').textContent = metaText;
  $('imageLightbox').classList.remove('hidden');
}

function closeLightbox() {
  $('imageLightbox').classList.add('hidden');
  $('lightboxImg').removeAttribute('src');
}

// ===== 事件绑定 =====
function bindEvents() {
  // 底部导航
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // 月份切换
  $('btnPrevMonth').addEventListener('click', () => {
    state.currentMonth = shiftMonth(state.currentMonth, -1);
    updateMonthDisplay();
    renderActiveView();
  });
  $('btnNextMonth').addEventListener('click', () => {
    state.currentMonth = shiftMonth(state.currentMonth, 1);
    updateMonthDisplay();
    renderActiveView();
  });
  $('btnCurrentMonth').addEventListener('click', () => {
    state.currentMonth = getCurrentMonthStr();
    updateMonthDisplay();
    renderActiveView();
  });

  // 搜索与过滤
  $('searchInput').addEventListener('input', (e) => {
    state.searchText = e.target.value;
    renderLedgerView();
  });
  $('btnOnlyReceipts').addEventListener('click', () => {
    state.onlyReceipts = !state.onlyReceipts;
    $('btnOnlyReceipts').classList.toggle('active', state.onlyReceipts);
    renderLedgerView();
  });

  // 记一笔按钮与编辑器弹窗
  $('btnQuickAdd').addEventListener('click', () => openEditorModal(null));
  $('btnCloseEditor').addEventListener('click', closeEditorModal);
  $('btnCancelEditor').addEventListener('click', closeEditorModal);
  $('editorModal').addEventListener('click', (e) => {
    if (e.target === $('editorModal')) closeEditorModal();
  });
  $('recordForm').addEventListener('submit', handleSaveRecord);

  document.querySelectorAll('#formTypeSwitch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.formType = btn.dataset.type;
      syncFormTypeUI();
      renderCategoryGrid();
    });
  });

  document.querySelectorAll('#compressModeSwitch .mini-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.compressMode = btn.dataset.mode;
      document.querySelectorAll('#compressModeSwitch .mini-pill').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  $('inputCamera').addEventListener('change', (e) => {
    handleSelectedImageFiles(e.target.files);
    e.target.value = '';
  });
  $('inputGallery').addEventListener('change', (e) => {
    handleSelectedImageFiles(e.target.files);
    e.target.value = '';
  });

  // 详情弹窗
  $('btnCloseDetail').addEventListener('click', closeDetailModal);
  $('detailModal').addEventListener('click', (e) => {
    if (e.target === $('detailModal')) closeDetailModal();
  });
  $('btnEditRecord').addEventListener('click', () => {
    const rec = state.viewingRecord;
    closeDetailModal();
    if (rec) openEditorModal(rec);
  });
  $('btnDeleteRecord').addEventListener('click', async () => {
    const rec = state.viewingRecord;
    if (!rec) return;
    if (!confirm('确定要删除这笔账单及其关联的收据图片吗？')) return;
    await deleteRecord(rec.id);
    closeDetailModal();
    await reloadAllData();
    showToast('已删除账单');
  });

  // 灯箱
  $('btnCloseLightbox').addEventListener('click', closeLightbox);
  $('imageLightbox').addEventListener('click', (e) => {
    if (e.target === $('imageLightbox')) closeLightbox();
  });

  // 统计页切换
  document.querySelectorAll('#statsTypeSwitch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.statsType = btn.dataset.type;
      document.querySelectorAll('#statsTypeSwitch .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderStatsView();
    });
  });

  // 导出页配置
  document.querySelectorAll('#exportScopeSwitch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.exportScope = btn.dataset.scope;
      document.querySelectorAll('#exportScopeSwitch .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      $('customRangeBox').classList.toggle('hidden', state.exportScope !== 'custom');
      renderExportView();
    });
  });
  $('exportStartDate').addEventListener('change', renderExportView);
  $('exportEndDate').addEventListener('change', renderExportView);
  $('exportProjectName').addEventListener('input', (e) => {
    try {
      localStorage.setItem('ledger_project_name', e.target.value);
    } catch {
      // ignore
    }
  });

  document.querySelectorAll('#pdfPresetSwitch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pdfPreset = btn.dataset.preset;
      document.querySelectorAll('#pdfPresetSwitch .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });
  document.querySelectorAll('#pdfDensitySwitch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pdfPerPage = Number(btn.dataset.perpage) || 4;
      document.querySelectorAll('#pdfDensitySwitch .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  $('btnExportXlsx').addEventListener('click', () => handleExportXlsx(false));
  $('btnShareXlsx').addEventListener('click', () => handleExportXlsx(true));
  $('btnExportPdf').addEventListener('click', handleExportPdf);
  $('btnPreviewPdf').addEventListener('click', () => {
    if (state.lastPdf) window.open(state.lastPdf.url, '_blank');
  });
  $('btnDownloadLastPdf').addEventListener('click', () => {
    if (state.lastPdf) downloadBlob(state.lastPdf.blob, state.lastPdf.filename);
  });
  $('btnShareLastPdf').addEventListener('click', () => {
    if (state.lastPdf) {
      shareOrDownload(state.lastPdf.blob, state.lastPdf.filename, state.lastPdf.filename, true);
    }
  });

  // 数据页
  $('btnBackupZip').addEventListener('click', handleBackupZip);
  $('btnRestoreZip').addEventListener('click', () => $('restoreZipInput').click());
  $('restoreZipInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    handleRestoreZipFile(file);
  });
  $('btnSeedDemo').addEventListener('click', handleSeedDemo);
  $('btnClearAll').addEventListener('click', handleClearAll);
}

init();
