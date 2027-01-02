// A genuine zero can be a complimentary item. Missing totals in older carts
// need to be reconstructed from the base price, chosen options and quantity.
function money(value) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && value.trim() ? Number(value) : NaN;
}

export function optionPrice(selected, options) {
  let price = 0;
  for (const [name, value] of Object.entries(selected || {})) {
    const choices = options?.[name]?.variations;
    for (const type of Array.isArray(value) ? value : [value]) {
      const choice = choices?.find(option => option.type === type);
      if (choice) price += Number(choice.price || 0);
    }
  }
  return price;
}

export function lineTotal(item) {
  const stored = money(item.itemTotalPrice);
  if (Number.isFinite(stored)) return stored;
  const unit = money(item.subtotal) + optionPrice(item.attributeSelected, item.attributesArr);
  return Math.round(unit * (item.quantity ?? 1) * 100) / 100;
}

export function cartLineKey(item) {
  // Two openings can share a timestamp and product but have independent timers.
  return item.isTableItem && item.count
    ? JSON.stringify([item.id, item.count])
    : item.id + '-' + JSON.stringify(item.attributeSelected);
}

export function groupAndSumItems(items) {
  const groups = new Map();
  // Keep the original row ID when a new item is prepended to the cart.
  for (const item of [...items].reverse()) {
    const key = cartLineKey(item);
    const previous = groups.get(key);
    const total = lineTotal(item);
    if (!previous) {
      groups.set(key, { ...item, itemTotalPrice: Number.isFinite(total) ? total : item.itemTotalPrice });
    } else {
      previous.quantity = Number(previous.quantity) + Number(item.quantity);
      previous.itemTotalPrice = Math.round((previous.itemTotalPrice + total) * 100) / 100;
    }
  }
  return [...groups.values()].reverse();
}
