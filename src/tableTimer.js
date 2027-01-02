// count is a UUID for one opening, even when the same product is on several tables.
function timerKey(store, table, item) {
  return `activeTimer-${store}-${table}-${item.id}-${item.count}`;
}

// A scheduled callback can still hold the table name from before a move.
export function findTableTimer(store, table, item) {
  const key = timerKey(store, table, item);
  if (localStorage.getItem(key)) return { key, table };

  const suffix = `-${item.id}-${item.count}`;
  for (const candidate of Object.keys(localStorage)) {
    if (!candidate.startsWith(`activeTimer-${store}-`) || !candidate.endsWith(suffix)) continue;
    try {
      const timer = JSON.parse(localStorage.getItem(candidate));
      if (timer?.originalStore === store && timer.itemSnapshot?.id === item.id &&
          timer.itemSnapshot.count === item.count) {
        return { key: candidate, table: timer.originalSelectedTable };
      }
    } catch { /* Ignore unrelated damaged records. */ }
  }
  return null;
}

export function moveTableTimers(store, from, to, rows) {
  for (const row of rows) {
    if (!row.isTableItem || !row.count || row.posTimer !== undefined) continue;
    const current = findTableTimer(store, from, row);
    if (!current || current.table === to) continue;
    try {
      const timer = JSON.parse(localStorage.getItem(current.key));
      timer.originalSelectedTable = to;
      localStorage.setItem(timerKey(store, to, row), JSON.stringify(timer));
      localStorage.removeItem(current.key);
    } catch (error) {
      // Keep the old record if storage is full. Never interrupt the table move.
      console.warn('Could not move table timer', error);
    }
  }
}

// Absence means an opening created before timer sync. Null means settled.
export function tableRunning(store, row) {
  return row.posTimer !== undefined ? !!row.posTimer :
    !!localStorage.getItem(`${store}-${row.id}-${row.count}-isSent_startTime`);
}
