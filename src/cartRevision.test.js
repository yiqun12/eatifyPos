/** @jest-environment node */
jest.mock("firebase/firestore", () => ({ getDocFromCache: jest.fn() }));

beforeEach(() => {
  jest.resetModules();
  const storage = new Map();
  global.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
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
