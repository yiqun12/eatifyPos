import { v4 as uuid } from 'uuid';

// A disconnected register can only propose a rule change. Never enqueue
// the cart it saw at edit time as a Firestore write.
const key = ref => 'posTableRules:' + ref.path;
const memory = new Map();

export function pendingRules(ref) {
  if (memory.has(ref.path)) return [...memory.get(ref.path)];
  try {
    const edits = JSON.parse(localStorage.getItem(key(ref)) || '[]');
    return Array.isArray(edits) ? edits.filter(e =>
      e?.version && e.count && Number.isFinite(e.start) && e.settings?.billingRule) : [];
  } catch { return []; }
}

function save(ref, edits) {
  try {
    if (edits.length) localStorage.setItem(key(ref), JSON.stringify(edits));
    else localStorage.removeItem(key(ref));
    memory.delete(ref.path);
  } catch (error) {
    memory.set(ref.path, edits);
    console.warn('Keeping table rules in memory until sync', error);
  }
}

function matches(row, edit) {
  return row?.isTableItem && row.id === edit.id && row.count === edit.count &&
    row.posTimer?.timerSetAt === edit.start;
}

export function stageRule(ref, row, settings) {
  const edits = pendingRules(ref);
  const previous = edits.find(e => matches(row, e));
  const version = row.posTimer.ruleVersion || null;
  // Two fast saves may straddle the acknowledgement of our first save.
  const base = previous && previous.version === version ? previous.base : version;
  const edit = { id: row.id, count: row.count, start: row.posTimer.timerSetAt,
    base, previous: version, version: uuid(), settings };
  save(ref, [...edits.filter(e => e !== previous), edit]);
}

// Merge only into this opening, only while it is still using the rule
// we edited. Settled, moved and replaced items must stay untouched.
export function applyRules(rows, edits) {
  let changed = false;
  for (const edit of edits) {
    const row = rows.find(r => matches(r, edit));
    if (!row) continue;
    const version = row.posTimer.ruleVersion || null;
    if (version !== edit.base && version !== edit.previous) continue;
    const { billingRule, customFirstBlockDuration, customInitialSegmentMinutes,
      customSubsequentSegmentMinutes } = edit.settings;
    Object.assign(row.posTimer, { billingRule, customFirstBlockDuration,
      customInitialSegmentMinutes, customSubsequentSegmentMinutes, ruleVersion: edit.version });
    changed = true;
  }
  return changed;
}

export function finishRules(ref, edits) {
  if (!edits.length) return;
  const rest = pendingRules(ref).filter(e => !edits.some(done => done.version === e.version));
  save(ref, rest);
}
