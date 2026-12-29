export const EXPENSE_CATEGORIES = [
  { id: 'meals', name: '伙食费', icon: '🍚', color: '#F97316' },
  { id: 'rent', name: '租房房费', icon: '🏠', color: '#0EA5E9' },
  { id: 'utilities', name: '水电费', icon: '💡', color: '#EAB308' },
  { id: 'materials', name: '材料费', icon: '🧱', color: '#B45309' },
  { id: 'machinery', name: '租赁机械费', icon: '🚜', color: '#D97706' },
  { id: 'temp_wage', name: '临时工工资', icon: '👷', color: '#EF4444' },
  { id: 'staff_wage', name: '正式工工资', icon: '🪪', color: '#DC2626' },
  { id: 'hospitality', name: '招待费', icon: '🍽️', color: '#EC4899' },
  { id: 'social', name: '人情往来', icon: '🎁', color: '#8B5CF6' },
  { id: 'office', name: '办公支出', icon: '🖨️', color: '#3B82F6' },
  { id: 'fuel_transport', name: '燃油运输费', icon: '🚚', color: '#6366F1' },
  { id: 'maintenance', name: '维修保养费', icon: '🔧', color: '#475569' },
  { id: 'safety_ppe', name: '劳保安全费', icon: '🦺', color: '#14B8A6' },
  { id: 'other_exp', name: '其他支出', icon: '🧾', color: '#64748B' },
];

export const INCOME_CATEGORIES = [
  { id: 'project_pay', name: '工程款', icon: '🏗️', color: '#059669' },
  { id: 'petty_cash', name: '备用金拨款', icon: '🏦', color: '#0F766E' },
  { id: 'deposit_back', name: '押金退回', icon: '↩️', color: '#0284C7' },
  { id: 'scrap_sale', name: '废料变卖', icon: '♻️', color: '#10B981' },
  { id: 'refund', name: '退款返还', icon: '💳', color: '#0D9488' },
  { id: 'other_inc', name: '其他收入', icon: '💰', color: '#64748B' },
];

// 兼容此前旧分类 ID，避免已有测试数据报错
const LEGACY_MAP = {
  food: 'meals',
  daily: 'office',
  transport: 'fuel_transport',
  shopping: 'materials',
  medical: 'safety_ppe',
  family: 'rent',
  leisure: 'hospitality',
  education: 'office',
  travel: 'fuel_transport',
  salary: 'petty_cash',
  bonus: 'project_pay',
  invest: 'other_inc',
  gift_in: 'other_inc',
};

const ALL_MAP = new Map(
  [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].map((c) => [c.id, c])
);

export function getCategory(id, type = 'expense') {
  if (ALL_MAP.has(id)) return ALL_MAP.get(id);
  const mapped = LEGACY_MAP[id];
  if (mapped && ALL_MAP.has(mapped)) return ALL_MAP.get(mapped);
  return type === 'income'
    ? INCOME_CATEGORIES[INCOME_CATEGORIES.length - 1]
    : EXPENSE_CATEGORIES[EXPENSE_CATEGORIES.length - 1];
}

export function getCategoriesByType(type) {
  return type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
}
