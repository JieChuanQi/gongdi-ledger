/**
 * 零依赖标准 XLSX 账单导出器（ECMA-376 OOXML）
 * - Sheet 1「账单汇总」：周期概览 + 收支分类统计
 * - Sheet 2「账单明细」：按日期排序的完整明细，含与 PDF 对应的凭证编号（R-001）
 */

import { getCategory } from './categories.js';
import { createZipBlob } from './zip.js';

/**
 * 为一组账单记录分配与 PDF 完全一致的凭证编号（R-001, R-002 ...）
 * 返回按日期升序排列的列表及每条记录对应的凭证编号数组
 */
export function assignReceiptCodes(records) {
  const sorted = [...records].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return (a.createdAt || 0) - (b.createdAt || 0);
  });

  let seq = 1;
  const codeMap = new Map();
  const receiptItems = [];

  for (const r of sorted) {
    const ids = Array.isArray(r.imageIds) ? r.imageIds : [];
    const codes = [];
    for (const imgId of ids) {
      const code = `R-${String(seq).padStart(3, '0')}`;
      seq++;
      codes.push(code);
      receiptItems.push({ code, imageId: imgId, record: r });
    }
    codeMap.set(r.id, codes);
  }

  return { sorted, codeMap, receiptItems, totalReceipts: seq - 1 };
}

export function formatCodeRange(codes) {
  if (!codes || codes.length === 0) return '-';
  if (codes.length === 1) return codes[0];
  return `${codes[0]} ~ ${codes[codes.length - 1]}`;
}

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index) {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const mod = (n - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function strCell(ref, text, style = 0) {
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}

function numCell(ref, value, style = 5) {
  const safeNum = Number.isFinite(Number(value)) ? Number(value) : 0;
  return `<c r="${ref}" t="n" s="${style}"><v>${safeNum}</v></c>`;
}

function buildWorksheetXml({ rows, colWidths = [], merges = [] }) {
  const colsXml = colWidths.length
    ? `<cols>${colWidths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('')}</cols>`
    : '';

  const rowsXml = rows
    .map((row) => {
      const heightAttr = row.height ? ` ht="${row.height}" customHeight="1"` : '';
      const cellsXml = row.cells
        .map((c, ci) => {
          if (c == null) return '';
          const ref = `${colLetter(ci)}${row.r}`;
          if (c.t === 'n') return numCell(ref, c.v, c.s ?? 5);
          return strCell(ref, c.v, c.s ?? 4);
        })
        .join('');
      return `<row r="${row.r}"${heightAttr}>${cellsXml}</row>`;
    })
    .join('');

  const mergesXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges
        .map((m) => `<mergeCell ref="${m}"/>`)
        .join('')}</mergeCells>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"/></sheetViews>
  <sheetFormatPr defaultRowHeight="21"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
  ${mergesXml}
</worksheet>`;
}

function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
    <numFmt numFmtId="165" formatCode="0.0%"/>
  </numFmts>
  <fonts count="4">
    <font><sz val="11"/><color rgb="FF1E293B"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="14"/><color rgb="FF0F766E"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="164" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;
}

export async function generateXlsxBlob(records, periodLabel, options = {}) {
  const projectName = (options.projectName || '').trim();
  const reportTitle = projectName
    ? `${projectName} · 收支汇总表（${periodLabel}）`
    : `收支汇总表（${periodLabel}）`;
  const { sorted, codeMap, totalReceipts } = assignReceiptCodes(records);

  let totalExpense = 0;
  let totalIncome = 0;
  const expCatMap = new Map();
  const incCatMap = new Map();

  for (const r of sorted) {
    const amt = Number(r.amount) || 0;
    const cat = getCategory(r.category, r.type);
    const map = r.type === 'income' ? incCatMap : expCatMap;
    if (r.type === 'income') totalIncome += amt;
    else totalExpense += amt;

    const prev = map.get(cat.name) || { name: cat.name, count: 0, amount: 0 };
    prev.count += 1;
    prev.amount += amt;
    map.set(cat.name, prev);
  }

  const net = totalIncome - totalExpense;
  const expCats = [...expCatMap.values()].sort((a, b) => b.amount - a.amount);
  const incCats = [...incCatMap.values()].sort((a, b) => b.amount - a.amount);

  // ===== Sheet 1: 账单汇总 =====
  const s1Rows = [];
  const s1Merges = ['A1:D1'];
  let rIdx = 1;

  s1Rows.push({
    r: rIdx++,
    height: 30,
    cells: [{ t: 's', v: reportTitle, s: 1 }],
  });
  s1Rows.push({
    r: rIdx++,
    height: 20,
    cells: [{ t: 's', v: `导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`, s: 0 }],
  });
  rIdx++; // 空行

  s1Rows.push({
    r: rIdx++,
    height: 24,
    cells: [
      { t: 's', v: '统计指标', s: 2 },
      { t: 's', v: '数值', s: 2 },
      { t: 's', v: '单位 / 说明', s: 2 },
      { t: 's', v: '备注', s: 2 },
    ],
  });
  s1Rows.push({
    r: rIdx++,
    cells: [
      { t: 's', v: '总支出', s: 3 },
      { t: 'n', v: totalExpense, s: 5 },
      { t: 's', v: '元', s: 3 },
      { t: 's', v: `共 ${sorted.filter((x) => x.type === 'expense').length} 笔`, s: 4 },
    ],
  });
  s1Rows.push({
    r: rIdx++,
    cells: [
      { t: 's', v: '总收入', s: 3 },
      { t: 'n', v: totalIncome, s: 5 },
      { t: 's', v: '元', s: 3 },
      { t: 's', v: `共 ${sorted.filter((x) => x.type === 'income').length} 笔`, s: 4 },
    ],
  });
  s1Rows.push({
    r: rIdx++,
    cells: [
      { t: 's', v: '净结余', s: 7 },
      { t: 'n', v: net, s: 8 },
      { t: 's', v: '元', s: 7 },
      { t: 's', v: `总收入 - 总支出`, s: 4 },
    ],
  });
  s1Rows.push({
    r: rIdx++,
    cells: [
      { t: 's', v: '收据凭证数', s: 3 },
      { t: 'n', v: totalReceipts, s: 3 },
      { t: 's', v: '张', s: 3 },
      { t: 's', v: totalReceipts > 0 ? `对应 PDF 编号 R-001 ~ R-${String(totalReceipts).padStart(3, '0')}` : '无附带凭证', s: 4 },
    ],
  });

  rIdx++; // 空行

  // 支出分类汇总表
  s1Rows.push({
    r: rIdx++,
    height: 24,
    cells: [
      { t: 's', v: '支出分类', s: 2 },
      { t: 's', v: '笔数', s: 2 },
      { t: 's', v: '金额 (元)', s: 2 },
      { t: 's', v: '占比', s: 2 },
    ],
  });
  if (expCats.length === 0) {
    s1Rows.push({
      r: rIdx++,
      cells: [
        { t: 's', v: '暂无支出记录', s: 3 },
        { t: 'n', v: 0, s: 3 },
        { t: 'n', v: 0, s: 5 },
        { t: 'n', v: 0, s: 6 },
      ],
    });
  } else {
    for (const c of expCats) {
      s1Rows.push({
        r: rIdx++,
        cells: [
          { t: 's', v: c.name, s: 4 },
          { t: 'n', v: c.count, s: 3 },
          { t: 'n', v: c.amount, s: 5 },
          { t: 'n', v: totalExpense > 0 ? c.amount / totalExpense : 0, s: 6 },
        ],
      });
    }
    s1Rows.push({
      r: rIdx++,
      cells: [
        { t: 's', v: '支出合计', s: 7 },
        { t: 'n', v: expCats.reduce((s, x) => s + x.count, 0), s: 7 },
        { t: 'n', v: totalExpense, s: 8 },
        { t: 'n', v: 1, s: 6 },
      ],
    });
  }

  if (incCats.length > 0) {
    rIdx++;
    s1Rows.push({
      r: rIdx++,
      height: 24,
      cells: [
        { t: 's', v: '收入分类', s: 2 },
        { t: 's', v: '笔数', s: 2 },
        { t: 's', v: '金额 (元)', s: 2 },
        { t: 's', v: '占比', s: 2 },
      ],
    });
    for (const c of incCats) {
      s1Rows.push({
        r: rIdx++,
        cells: [
          { t: 's', v: c.name, s: 4 },
          { t: 'n', v: c.count, s: 3 },
          { t: 'n', v: c.amount, s: 5 },
          { t: 'n', v: totalIncome > 0 ? c.amount / totalIncome : 0, s: 6 },
        ],
      });
    }
    s1Rows.push({
      r: rIdx++,
      cells: [
        { t: 's', v: '收入合计', s: 7 },
        { t: 'n', v: incCats.reduce((s, x) => s + x.count, 0), s: 7 },
        { t: 'n', v: totalIncome, s: 8 },
        { t: 'n', v: 1, s: 6 },
      ],
    });
  }

  const sheet1Xml = buildWorksheetXml({
    rows: s1Rows,
    colWidths: [18, 16, 16, 32],
    merges: s1Merges,
  });

  // ===== Sheet 2: 账单明细 =====
  const s2Rows = [];
  let dIdx = 1;
  s2Rows.push({
    r: dIdx++,
    height: 25,
    cells: [
      { t: 's', v: '序号', s: 2 },
      { t: 's', v: '凭证编号', s: 2 },
      { t: 's', v: '日期', s: 2 },
      { t: 's', v: '收支类型', s: 2 },
      { t: 's', v: '科目分类', s: 2 },
      { t: 's', v: '金额 (元)', s: 2 },
      { t: 's', v: '备注说明', s: 2 },
      { t: 's', v: '凭证张数', s: 2 },
    ],
  });

  sorted.forEach((rec, i) => {
    const cat = getCategory(rec.category, rec.type);
    const codes = codeMap.get(rec.id) || [];
    s2Rows.push({
      r: dIdx++,
      cells: [
        { t: 'n', v: i + 1, s: 3 },
        { t: 's', v: formatCodeRange(codes), s: 3 },
        { t: 's', v: rec.date, s: 3 },
        { t: 's', v: rec.type === 'income' ? '收入' : '支出', s: 3 },
        { t: 's', v: cat.name, s: 3 },
        { t: 'n', v: Number(rec.amount) || 0, s: 5 },
        { t: 's', v: rec.note || '', s: 4 },
        { t: 'n', v: codes.length, s: 3 },
      ],
    });
  });

  // 底部汇总行
  s2Rows.push({
    r: dIdx++,
    height: 24,
    cells: [
      { t: 's', v: '汇总', s: 7 },
      { t: 's', v: `${totalReceipts} 张凭证`, s: 7 },
      { t: 's', v: periodLabel, s: 7 },
      { t: 's', v: '支出合计', s: 7 },
      { t: 's', v: `收入 ¥${totalIncome.toFixed(2)}`, s: 7 },
      { t: 'n', v: totalExpense, s: 8 },
      { t: 's', v: `净结余：¥${net.toFixed(2)}`, s: 7 },
      { t: 'n', v: totalReceipts, s: 7 },
    ],
  });

  const sheet2Xml = buildWorksheetXml({
    rows: s2Rows,
    colWidths: [8, 16, 14, 10, 14, 14, 32, 10],
  });

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="账单汇总" sheetId="1" r:id="rId1"/>
    <sheet name="账单明细" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return createZipBlob(
    [
      { name: '[Content_Types].xml', data: contentTypesXml },
      { name: '_rels/.rels', data: rootRelsXml },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
      { name: 'xl/styles.xml', data: buildStylesXml() },
      { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
      { name: 'xl/worksheets/sheet2.xml', data: sheet2Xml },
    ],
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}
