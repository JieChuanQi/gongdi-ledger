/**
 * IndexedDB 本地持久化存储层
 * - records: 账单结构化数据（轻量，快速列表检索）
 * - images: 压缩后的收据图片 Blob 与缩略图 Blob（按需读取，避免内存占用过高）
 */

const DB_NAME = 'SimpleLedgerDB';
const DB_VERSION = 1;
const STORE_RECORDS = 'records';
const STORE_IMAGES = 'images';

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const recStore = db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
        recStore.createIndex('date', 'date', { unique: false });
        recStore.createIndex('month', 'month', { unique: false });
        recStore.createIndex('type', 'type', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        const imgStore = db.createObjectStore(STORE_IMAGES, { keyPath: 'id' });
        imgStore.createIndex('recordId', 'recordId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function generateId(prefix = 'rec') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 申请浏览器持久化存储，尽量防止系统空间紧张时自动清理本地数据
 */
export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persisted) {
      const already = await navigator.storage.persisted();
      if (already) return true;
      if (navigator.storage.persist) {
        return await navigator.storage.persist();
      }
    }
  } catch {
    // 忽略不支持的环境
  }
  return false;
}

export async function getStorageInfo() {
  const [records, images] = await Promise.all([getAllRecords(), getAllImagesMeta()]);
  const imagesBytes = images.reduce((sum, img) => sum + (img.size || 0) + (img.thumbSize || 0), 0);
  let quota = null;
  let usage = null;
  let persisted = false;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      quota = est.quota || null;
      usage = est.usage || null;
    }
    if (navigator.storage && navigator.storage.persisted) {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    // ignore
  }
  return {
    recordCount: records.length,
    imageCount: images.length,
    imagesBytes,
    usage,
    quota,
    persisted,
  };
}

/**
 * 保存或更新一条账单及其关联图片
 * @param {object} recordData
 * @param {Array<{id?: string, blob: Blob, thumbBlob: Blob, width: number, height: number, size: number, originalSize: number, mode: string}>} imagesList
 * @param {string[]} removedImageIds 编辑时被用户移除的旧图片 id
 */
export async function saveRecordWithImages(recordData, imagesList = [], removedImageIds = []) {
  const db = await openDB();
  const now = Date.now();
  const recordId = recordData.id || generateId('rec');
  const month = recordData.date.slice(0, 7); // YYYY-MM

  const imageIds = [];
  const imagesToWrite = [];

  for (const img of imagesList) {
    const imgId = img.id || generateId('img');
    imageIds.push(imgId);
    if (img.blob) {
      imagesToWrite.push({
        id: imgId,
        recordId,
        blob: img.blob,
        thumbBlob: img.thumbBlob || img.blob,
        width: img.width || 0,
        height: img.height || 0,
        size: img.blob.size,
        thumbSize: (img.thumbBlob || img.blob).size,
        originalSize: img.originalSize || img.blob.size,
        mode: img.mode || 'receipt',
        createdAt: img.createdAt || now,
      });
    }
  }

  const record = {
    id: recordId,
    type: recordData.type === 'income' ? 'income' : 'expense',
    amount: Math.round(Number(recordData.amount) * 100) / 100,
    category: recordData.category,
    date: recordData.date,
    month,
    note: (recordData.note || '').trim(),
    imageIds,
    createdAt: recordData.createdAt || now,
    updatedAt: now,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_RECORDS, STORE_IMAGES], 'readwrite');
    const recStore = tx.objectStore(STORE_RECORDS);
    const imgStore = tx.objectStore(STORE_IMAGES);

    recStore.put(record);
    for (const img of imagesToWrite) {
      imgStore.put(img);
    }
    for (const oldId of removedImageIds) {
      imgStore.delete(oldId);
    }

    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllRecords() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const req = tx.objectStore(STORE_RECORDS).getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getRecordsByRange(startDate, endDate) {
  const all = await getAllRecords();
  return all.filter((r) => {
    if (startDate && r.date < startDate) return false;
    if (endDate && r.date > endDate) return false;
    return true;
  });
}

export async function getRecordById(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const req = tx.objectStore(STORE_RECORDS).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function getImagesByRecordId(recordId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    const idx = tx.objectStore(STORE_IMAGES).index('recordId');
    const req = idx.getAll(recordId);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getImageById(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    const req = tx.objectStore(STORE_IMAGES).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function getImagesByIds(ids) {
  if (!ids || ids.length === 0) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    const store = tx.objectStore(STORE_IMAGES);
    const results = new Array(ids.length);
    let pending = ids.length;
    ids.forEach((id, i) => {
      const req = store.get(id);
      req.onsuccess = () => {
        results[i] = req.result || null;
        if (--pending === 0) resolve(results.filter(Boolean));
      };
      req.onerror = () => reject(req.error);
    });
  });
}

export async function getAllImages() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    const req = tx.objectStore(STORE_IMAGES).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function getAllImagesMeta() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    const req = tx.objectStore(STORE_IMAGES).openCursor();
    const list = [];
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor) {
        const v = cursor.value;
        list.push({
          id: v.id,
          recordId: v.recordId,
          size: v.size || (v.blob ? v.blob.size : 0),
          thumbSize: v.thumbSize || (v.thumbBlob ? v.thumbBlob.size : 0),
        });
        cursor.continue();
      } else {
        resolve(list);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRecord(id) {
  const db = await openDB();
  const imgs = await getImagesByRecordId(id);
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_RECORDS, STORE_IMAGES], 'readwrite');
    tx.objectStore(STORE_RECORDS).delete(id);
    const imgStore = tx.objectStore(STORE_IMAGES);
    for (const img of imgs) {
      imgStore.delete(img.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllData() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_RECORDS, STORE_IMAGES], 'readwrite');
    tx.objectStore(STORE_RECORDS).clear();
    tx.objectStore(STORE_IMAGES).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function importBackupBulk(records, images, mode = 'merge') {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_RECORDS, STORE_IMAGES], 'readwrite');
    const recStore = tx.objectStore(STORE_RECORDS);
    const imgStore = tx.objectStore(STORE_IMAGES);

    if (mode === 'replace') {
      recStore.clear();
      imgStore.clear();
    }
    for (const r of records) {
      recStore.put(r);
    }
    for (const img of images) {
      imgStore.put(img);
    }
    tx.oncomplete = () => resolve({ records: records.length, images: images.length });
    tx.onerror = () => reject(tx.error);
  });
}
