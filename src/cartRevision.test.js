/** @jest-environment node */
jest.mock("firebase/firestore", () => ({ getDocFromCache: jest.fn(), setDoc: jest.fn() }));

beforeEach(() => {
  jest.resetModules();
  const storage = new Map();
  global.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  global.crypto = require("crypto").webcrypto;
  global.window = { alert: jest.fn() };
});

test("a late snapshot between taps cannot undo the latest quantity", () => {
  const { readCart, writeCart, applyCartSnapshot } = require("./cartRevision");
  const writes = [];
  const send = (_, data) => {
    writes.push(data);
    return new Promise(() => {}); // Offline writes have no server acknowledgement yet.
  };
  const tap = () => {
    const [item] = JSON.parse(readCart("A") || "[]");
    const product = JSON.stringify([{ quantity: (item?.quantity || 0) + 1 }]);
    writeCart("A", "A", { product }, send);
  };
  tap();
  tap();
  applyCartSnapshot("A", writes[0]);
  applyCartSnapshot("A", writes[1]);
  tap();
  tap();
  applyCartSnapshot("A", writes[2]);
  tap();
  applyCartSnapshot("A", writes[4]);
  applyCartSnapshot("A", writes[3]);
  expect(writes.map(w => JSON.parse(w.product)[0].quantity)).toEqual([1, 2, 3, 4, 5]);
  expect(readCart("A")).toBe(writes[4].product);
});

test("clearing one table blocks stale items but allows a subsequent legacy update", async () => {
  const { readCart, writeCart, applyCartSnapshot } = require("./cartRevision");
  const send = jest.fn().mockResolvedValue(undefined);
  await writeCart("A", "A", { product: "[1]" }, send);
  await writeCart("B", "B", { product: "[2]" }, send);
  await writeCart("A", "A", { product: "[]" }, send);
  const [old, other, cleared] = send.mock.calls.map(([, data]) => data);
  applyCartSnapshot("A", cleared);
  expect(applyCartSnapshot("A", old)).toBe(false);
  expect(readCart("A")).toBe("[]");
  expect(applyCartSnapshot("B", other)).toBe(true);
  expect(readCart("B")).toBe("[2]");
  applyCartSnapshot("A", { product: "[3]" });
  applyCartSnapshot("A", cleared);
  expect(readCart("A")).toBe("[3]");
});

test("a rejected write cannot roll back edits made during cache recovery", async () => {
  const { readCart, writeCart } = require("./cartRevision");
  const { getDocFromCache } = require("firebase/firestore");
  let finish;
  getDocFromCache.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const failed = writeCart("A", "A", { product: "[1]" }, () => Promise.reject(new Error("denied")));
  await Promise.resolve();
  expect(getDocFromCache).toHaveBeenCalledWith("A");
  await writeCart("A", "A", { product: "[2]" }, () => Promise.resolve());
  finish({ exists: () => false });
  await expect(failed).rejects.toThrow("denied");
  expect(readCart("A")).toBe("[2]");
});

test("a report tab replaying an old edit cannot lower the next quantity", () => {
  const editor = require("./cartRevision");
  let reports;
  jest.isolateModules(() => { reports = require("./cartRevision"); });
  const writes = [];
  const tap = () => {
    const quantity = Number(editor.readCart("A") || 0) + 1;
    editor.writeCart("A", "A", { product: String(quantity) }, (_, data) => {
      writes.push(data);
      return new Promise(() => {});
    });
  };
  tap();
  tap();
  editor.applyCartSnapshot("A", writes[1]);
  expect(reports.applyCartSnapshot("A", writes[0], true)).toBe(false);
  expect(localStorage.getItem("A")).toBe("2");
  localStorage.setItem("A", "1"); // Simulate an older client without the cross-tab check.
  tap();
  expect(writes.map(w => w.product)).toEqual(["1", "2", "3"]);
  reports.applyCartSnapshot("A", writes[2]);
  expect(reports.readCart("A")).toBe("3");
});

test("an accepted edit from another page replaces local edits, including a clear", async () => {
  const { writeCart, readCart, applyCartSnapshot, cacheCart } = require("./cartRevision");
  const send = jest.fn().mockResolvedValue(undefined);
  await writeCart("A", "A", { product: "[1]" }, send);
  cacheCart("A", "[2]");
  expect(readCart("A")).toBe("[2]");
  applyCartSnapshot("A", { product: "[]", posCartRevision: { writer: "second", seq: 1 } });
  applyCartSnapshot("A", send.mock.calls[0][1]);
  expect(readCart("A")).toBe("[]");
  applyCartSnapshot("A", { product: "[4]" });
  expect(readCart("A")).toBe("[4]");
});

test("removing the table discards the page's edit and its pending rollback", async () => {
  const { writeCart, readCart, forgetCart } = require("./cartRevision");
  let reject;
  const pending = writeCart("A", "A", { product: "[1]" }, () => new Promise((_, no) => { reject = no; }));
  forgetCart("A");
  localStorage.setItem("A", "[2]");
  reject(new Error("denied"));
  await expect(pending).rejects.toThrow("denied");
  expect(readCart("A")).toBe("[2]");
});

test("acknowledging an older write cannot clear a newer pending marker", async () => {
  const { writeCart, applyCartSnapshot } = require("./cartRevision");
  const sends = [];
  const send = (_, data) => new Promise(resolve => sends.push({ data, resolve }));
  const first = writeCart("A", "A", { product: "[1]" }, send);
  const second = writeCart("A", "A", { product: "[2]" }, send);
  sends[0].resolve();
  await first;
  expect(localStorage.getItem("posCartPending:A")).toBeTruthy();
  applyCartSnapshot("A", sends[1].data);
  sends[1].resolve();
  await second;
  expect(localStorage.getItem("posCartPending:A")).toBeNull();
});

test("a stale marker must not hide a server rollback or another writer", () => {
  const { applyCartSnapshot, readCart } = require("./cartRevision");
  localStorage.setItem("posCartPending:A", "page1:8");
  const previous = { product: "[6]", posCartRevision: { writer: "page1", seq: 6 } };
  expect(applyCartSnapshot("A", previous, true)).toBe(false);
  expect(applyCartSnapshot("A", previous, false)).toBe(true);
  expect(readCart("A")).toBe("[6]");
  expect(applyCartSnapshot("A", { product: "[]", posCartRevision: { writer: "page2", seq: 1 } }, true)).toBe(true);
  expect(readCart("A")).toBe("[]");
});

test("a pending editor reads the other page's newer edit during handoff", async () => {
  const first = require("./cartRevision");
  let second;
  jest.isolateModules(() => { second = require("./cartRevision"); });
  const send = () => new Promise(() => {});
  first.writeCart("A", "A", { product: "[1]" }, send);
  second.writeCart("A", "A", { product: "[1,2]" }, send);
  expect(first.readCart("A")).toBe("[1,2]");
  first.writeCart("A", "A", { product: "[1,2,3]" }, send);
  expect(second.readCart("A")).toBe("[1,2,3]");
  await second.writeCart("A", "A", { product: "[]" }, () => Promise.resolve());
  expect(first.readCart("A")).toBe("[]");
});

describe('timed cart snapshots', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function table() {
    const { setDoc } = require('firebase/firestore');
    const { applyCartSnapshot, stopTableAlarms } = require('./cartRevision');
    const { billingSettings, startTiming } = require('./timedItems');
    setDoc.mockResolvedValue(undefined);
    const row = { count: 'one', quantity: 1, posTimer:
      startTiming(60, billingSettings('exact_minute'), 'Auto Checkout', 10) };
    const snapshot = (key, rows) => applyCartSnapshot(key,
      { product: JSON.stringify(rows), posOrder: { id: 'same-ticket' } }, false,
      { id: key, parent: { id: 'Table', parent: { id: 's', path: 'shops/s' } } });
    return { row, snapshot, setDoc, stopTableAlarms };
  }

  test('moving and editing a row reuses the deadline and charges only the target cart', () => {
    const { row, snapshot, setDoc } = table();
    snapshot('s-A', [row]);
    jest.advanceTimersByTime(240000);
    snapshot('s-C', [row]);
    snapshot('s-A', []);
    snapshot('s-C', [{ ...row, posTimer: { ...row.posTimer, billingRule: 'first_hour_block_then_15min' } }]);
    jest.advanceTimersByTime(360000);
    expect(setDoc).toHaveBeenCalledTimes(1);
    const [target, data] = setDoc.mock.calls[0];
    expect(target.id).toBe('s-C');
    expect(data.posOrder.id).toBe('same-ticket');
    expect(JSON.parse(data.product)[0]).toMatchObject({ posTimer: null, itemTotalPrice: 60 });
  });

  test('a remote deletion and an account switch disarm old timers', () => {
    const { row, snapshot, setDoc, stopTableAlarms } = table();
    snapshot('s-A', [row]);
    snapshot('s-A', []);
    expect(jest.getTimerCount()).toBe(0);
    snapshot('s-B', [row]);
    stopTableAlarms('shops/s');
    jest.advanceTimersByTime(600001);
    expect(setDoc).not.toHaveBeenCalled();
  });

  test('two deadlines on the same table use one pending alarm', () => {
    const { row, snapshot, setDoc } = table();
    const later = { ...row, count: 'two', posTimer: { ...row.posTimer, dueAt: row.posTimer.dueAt + 60000 } };
    snapshot('s-A', [row, later]);
    snapshot('s-A', [row, later]);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(660000);
    expect(setDoc).toHaveBeenCalledTimes(2);
    expect(JSON.parse(setDoc.mock.calls[1][1].product).map(x => x.itemTotalPrice)).toEqual([10, 11]);
    expect(jest.getTimerCount()).toBe(0);
  });
});
