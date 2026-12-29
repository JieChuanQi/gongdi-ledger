/**
 * 工地记账演示数据生成器（生成贴近工程现场的示例账单与模拟收据）
 */

import { saveRecordWithImages } from './db.js';
import { canvasToBlob, compressReceiptImage } from './image-compressor.js';

function formatDateOffset(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function generateMockReceiptBlob({ shop, title, date, items, total, no, payer }) {
  const W = 720;
  const H = 980;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 模拟微微泛黄的收据/出库单纸底
  ctx.fillStyle = '#F7F3E8';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(120, 100, 70, 0.04)';
  for (let i = 0; i < 160; i++) {
    ctx.fillRect(Math.random() * W, Math.random() * H, 28, 3);
  }

  const font = '"PingFang SC", "Microsoft YaHei", monospace';
  ctx.fillStyle = '#1E1E1E';
  ctx.textAlign = 'center';
  ctx.font = `700 34px ${font}`;
  ctx.fillText(shop, W / 2, 90);

  ctx.font = `500 22px ${font}`;
  ctx.fillStyle = '#444444';
  ctx.fillText(title || '收款收据 / 结算凭证', W / 2, 134);

  ctx.textAlign = 'left';
  ctx.font = `400 21px ${font}`;
  ctx.fillText(`单据编号：${no}`, 56, 194);
  ctx.fillText(`开单日期：${date}`, 56, 228);

  const drawDash = (y) => {
    ctx.strokeStyle = '#666666';
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(52, y);
    ctx.lineTo(W - 52, y);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  drawDash(258);

  ctx.font = `600 22px ${font}`;
  ctx.fillStyle = '#111111';
  ctx.fillText('项目 / 规格', 56, 298);
  ctx.textAlign = 'right';
  ctx.fillText('数量 / 金额', W - 56, 298);
  ctx.textAlign = 'left';

  let y = 352;
  ctx.font = `400 22px ${font}`;
  for (const it of items) {
    ctx.fillStyle = '#222222';
    ctx.fillText(it.name, 56, y);
    ctx.textAlign = 'right';
    ctx.fillText(`${it.qty}   ¥${it.price.toFixed(2)}`, W - 56, y);
    ctx.textAlign = 'left';
    y += 50;
  }

  drawDash(y + 16);
  y += 72;

  ctx.font = `700 32px ${font}`;
  ctx.fillStyle = '#111111';
  ctx.fillText('合计金额', 56, y);
  ctx.textAlign = 'right';
  ctx.fillText(`¥${total.toFixed(2)}`, W - 56, y);
  ctx.textAlign = 'left';

  y += 62;
  ctx.font = `400 21px ${font}`;
  ctx.fillStyle = '#444444';
  ctx.fillText(`经办人：${payer || '项目部采购'}`, 56, y);
  ctx.fillText('结算方式：转账 / 现金已结清', 56, y + 36);

  // 底部签字栏
  ctx.strokeStyle = '#888888';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(56, H - 150, W - 112, 86);
  ctx.font = `400 20px ${font}`;
  ctx.fillStyle = '#444444';
  ctx.fillText('收款单位/签字：___________________', 76, H - 98);

  return canvasToBlob(canvas, 'image/jpeg', 0.92);
}

export async function seedDemoRecords() {
  const demos = [
    {
      type: 'expense',
      amount: 1860.0,
      category: 'materials',
      date: formatDateOffset(0),
      note: '五金建材部采购水泥、扎丝及切割片',
      receipt: {
        shop: '宏达建材五金经营部',
        title: '销售送货单 / 结算凭证',
        no: 'JC20261200412',
        payer: '现场材料员',
        items: [
          { name: 'P.O42.5 袋装水泥', qty: '30袋', price: 780.0 },
          { name: '镀锌扎丝 22#', qty: '15捆', price: 360.0 },
          { name: '树脂砂轮切割片', qty: '4盒', price: 240.0 },
          { name: '膨胀螺栓及五金辅材', qty: '1批', price: 480.0 },
        ],
      },
    },
    {
      type: 'expense',
      amount: 2400.0,
      category: 'machinery',
      date: formatDateOffset(1),
      note: '60型小型挖机场地平整 2 个台班',
      receipt: {
        shop: '顺通工程机械租赁',
        title: '机械台班结算单',
        no: 'JX20261200198',
        payer: '工地现场负责人',
        items: [
          { name: '60型挖掘机台班费', qty: '2台班', price: 2200.0 },
          { name: '板车进出场拖车费', qty: '1趟', price: 200.0 },
        ],
      },
    },
    {
      type: 'expense',
      amount: 342.5,
      category: 'meals',
      date: formatDateOffset(2),
      note: '工地食堂采买肉菜粮油及饮用水',
      receipt: {
        shop: '农贸市场生鲜批发',
        title: '采购小票',
        no: 'HS20261200881',
        payer: '后勤采购',
        items: [
          { name: '前腿肉 / 五花肉', qty: '8斤', price: 112.0 },
          { name: '大米 25kg装', qty: '1袋', price: 125.0 },
          { name: '土豆/白菜/青椒等时蔬', qty: '1批', price: 69.5 },
          { name: '桶装饮用水', qty: '3桶', price: 36.0 },
        ],
      },
    },
    {
      type: 'expense',
      amount: 1200.0,
      category: 'temp_wage',
      date: formatDateOffset(3),
      note: '清理场地零工 4 人日结工资（300元/人）',
      receipt: {
        shop: '临时用工工资签收单',
        title: '点工费用结算凭证',
        no: 'LG20261200063',
        payer: '现场带班',
        items: [
          { name: '王*明（杂工清理 1天）', qty: '1工日', price: 300.0 },
          { name: '李*军（杂工清理 1天）', qty: '1工日', price: 300.0 },
          { name: '张*强（材料搬运 1天）', qty: '1工日', price: 300.0 },
          { name: '陈*华（材料搬运 1天）', qty: '1工日', price: 300.0 },
        ],
      },
    },
    {
      type: 'expense',
      amount: 685.0,
      category: 'utilities',
      date: formatDateOffset(4),
      note: '工人宿舍及项目部本月水电费',
      receipt: null,
    },
    {
      type: 'income',
      amount: 20000.0,
      category: 'petty_cash',
      date: formatDateOffset(5),
      note: '本月工地备用金拨款到账',
      receipt: null,
    },
  ];

  for (const item of demos) {
    const images = [];
    if (item.receipt) {
      const rawBlob = await generateMockReceiptBlob({
        ...item.receipt,
        date: item.date,
        total: item.amount,
      });
      const compressed = await compressReceiptImage(rawBlob, 'receipt');
      images.push(compressed);
    }
    await saveRecordWithImages(
      {
        type: item.type,
        amount: item.amount,
        category: item.category,
        date: item.date,
        note: item.note,
      },
      images
    );
  }
  return demos.length;
}
