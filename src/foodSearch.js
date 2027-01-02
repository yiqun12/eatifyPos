import pinyin from 'pinyin';

// Keep a single search term when switching languages, including for monolingual menus.
export function matchesFood(food, query) {
  if (!query) return true;
  const needle = query.toLowerCase();
  const name = typeof food?.name === 'string' ? food.name : '';
  const chinese = typeof food?.CHI === 'string' ? food.CHI : '';
  if (name.toLowerCase().includes(needle) || chinese.toLowerCase().includes(needle)) return true;
  return !!chinese && pinyin(chinese, { style: pinyin.STYLE_NORMAL }).join('').toLowerCase().includes(needle);
}

// Compute once per menu snapshot. The original category stays the filter key.
export function categoryLabels(foods, isChinese) {
  const labels = new Map();
  for (const row of foods) {
    const key = row?.category;
    if (typeof key !== 'string' || !key) continue;
    if (isChinese && typeof row.categoryCHI === 'string' && row.categoryCHI.trim()) {
      labels.set(key, row.categoryCHI);
    } else if (!labels.has(key)) {
      labels.set(key, key.charAt(0).toUpperCase() + key.slice(1));
    }
  }
  return labels;
}
