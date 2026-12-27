import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDocFromCache, getDocFromServer, runTransaction } from 'firebase/firestore';
import MenuSettings from './MenuSettings';
import { openMenu } from './menuSession';

jest.mock('../firebase', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'user' } }) }));
jest.mock('../pages/myHook', () => ({ useMyHook: () => ({ saveId: () => {} }) }));
jest.mock('firebase/firestore', () => ({
  doc: (...args) => ({ id: args[4] }),
  getDocFromCache: jest.fn(), getDocFromServer: jest.fn(), runTransaction: jest.fn()
}));
jest.mock('firebase/compat/app', () => ({}));
jest.mock('firebase/compat/functions', () => ({}));
jest.mock('axios', () => ({}));
jest.mock('pinyin', () => jest.fn());
jest.mock('react-lazy-load', () => ({ children }) => children);
jest.mock('./ScanMenu', () => () => null);

const menu = name => [{ id: 'dish', name, CHI: '菜', subtotal: '3', category: 'Food',
  availability: ['Morning'], attributesArr: { Size: { variations: [], isSingleSelected: true } } }];
const snapshot = (name, metadata = {}) => ({
  exists: () => true, metadata, data: () => ({ key: JSON.stringify(menu(name)) })
});
const ref = { id: 'shop' };
let leave, resolveServer;
beforeEach(() => {
  localStorage.clear();
  leave = jest.fn();
  getDocFromCache.mockResolvedValue(snapshot('Cached', { fromCache: true }));
  getDocFromServer.mockImplementation(() => new Promise(resolve => { resolveServer = resolve; }));
});

test('cached data is read only, and leaving before the server responds cannot save or seed a draft', async () => {
  const view = render(<MenuSettings store="shop" onLeave={leave} />);
  await screen.findByText(/Cached 菜/);
  expect(screen.queryByText('Save Changes')).toBeNull();
  view.unmount();
  await act(async () => { resolveServer(snapshot('Late')); });
  expect(leave).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop')).toBeNull();
});

test('server data wins, mounting preserves options, and leaving captures the actual edited menu', async () => {
  const view = render(<MenuSettings store="shop" onLeave={leave} />);
  await screen.findByText(/Cached 菜/);
  await act(async () => { resolveServer(snapshot('Fresh')); });
  expect(screen.queryByText(/Cached 菜/)).toBeNull();
  expect(JSON.parse(localStorage.getItem('shop'))).toEqual(menu('Fresh'));
  fireEvent.change(view.container.querySelector('input[name="subtotal"][placeholder="3"]'), { target: { value: '17' } });
  view.unmount();
  const [draft] = leave.mock.calls[0];
  expect(draft.items).toEqual([{ ...menu('Fresh')[0], subtotal: '17' }]);
});

test('a previous store cannot replace the next editor, even after a cache miss', async () => {
  getDocFromCache.mockRejectedValue(new Error('miss'));
  const view = render(<MenuSettings store="shop" onLeave={leave} />);
  const first = resolveServer;
  view.rerender(<MenuSettings store="another" onLeave={leave} />);
  await act(async () => { resolveServer(snapshot('Second')); first(snapshot('First')); });
  expect(localStorage.getItem('shop')).toBeNull();
  expect(JSON.parse(localStorage.getItem('another'))).toEqual(menu('Second'));
  view.unmount();
  expect(leave).not.toHaveBeenCalled();
});

test('server failure keeps the preview read only and retry requests a fresh copy', async () => {
  getDocFromServer.mockRejectedValueOnce(new Error('offline'));
  render(<MenuSettings store="shop" onLeave={leave} />);
  fireEvent.click(await screen.findByText('Retry'));
  await act(async () => { resolveServer(snapshot('Fresh')); });
  expect(JSON.parse(localStorage.getItem('shop'))).toEqual(menu('Fresh'));
});

test('save uses this session and acknowledges only the submitted snapshot', async () => {
  const editor = openMenu(ref, snapshot('Original'));
  const update = jest.fn();
  runTransaction.mockImplementation((db, save) => save({ get: async () => snapshot('Original'), update }));
  editor.edit(menu('Submitted'));
  localStorage.setItem('shop', '[]');
  const saving = editor.save();
  editor.edit(menu('Later'));
  await saving;
  expect(update).toHaveBeenCalledWith(ref, { key: JSON.stringify(menu('Submitted')) });
  expect(editor.dirty).toBe(true);
  expect(JSON.parse(localStorage.getItem('Old_shop'))).toEqual(menu('Submitted'));
});

test('a concurrent cloud edit prevents overwrite and keeps the draft', async () => {
  const editor = openMenu(ref, snapshot('Original'));
  const update = jest.fn();
  runTransaction.mockImplementation((db, save) => save({ get: async () => snapshot('Other'), update }));
  editor.edit(menu('Mine'));
  await expect(editor.save()).rejects.toThrow('changed');
  expect(update).not.toHaveBeenCalled();
  expect(editor.dirty).toBe(true);
});

test.each([{ fromCache: true }, { hasPendingWrites: true }])('unverified data cannot open an editor', metadata => {
  expect(() => openMenu(ref, snapshot('Local', metadata))).toThrow();
});

test('a late cache result cannot replace the editor or a user edit', async () => {
  let resolveCache;
  getDocFromCache.mockImplementationOnce(() => new Promise(resolve => { resolveCache = resolve; }));
  getDocFromServer.mockResolvedValueOnce(snapshot('Fresh'));
  render(<MenuSettings store="shop" onLeave={leave} />);
  await screen.findByText('Save Changes');
  await act(async () => { resolveCache(snapshot('Stale')); });
  expect(screen.queryByText(/Stale 菜/)).toBeNull();
  expect(JSON.parse(localStorage.getItem('shop'))).toEqual(menu('Fresh'));
});

test('revoked access hides the cache even if it resolves after the error', async () => {
  let resolveCache;
  getDocFromCache.mockImplementationOnce(() => new Promise(resolve => { resolveCache = resolve; }));
  getDocFromServer.mockRejectedValueOnce({ code: 'permission-denied' });
  render(<MenuSettings store="shop" onLeave={leave} />);
  await screen.findByText('Retry');
  await act(async () => { resolveCache(snapshot('Stale')); });
  expect(screen.queryByText(/Stale 菜/)).toBeNull();
  expect(screen.queryByText('Save Changes')).toBeNull();
});

test('toolbar saves the visible price even when storage is full and leaves cleanly', async () => {
  const update = jest.fn();
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const storage = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota exceeded');
  });
  try {
    getDocFromServer.mockResolvedValueOnce(snapshot('Fresh'));
    runTransaction.mockImplementation((db, save) => save({ get: async () => snapshot('Fresh'), update }));
    const view = render(<MenuSettings store="shop" onLeave={leave} />);
    const save = await screen.findByText('Save Changes');
    const price = view.container.querySelector('input[name="subtotal"][placeholder="3"]');
    fireEvent.change(price, { target: { value: '18' } });
    await act(async () => { fireEvent.click(save); });
    expect(update).toHaveBeenCalledWith(ref, { key: JSON.stringify([{ ...menu('Fresh')[0], subtotal: '18' }]) });
    expect(alert).toHaveBeenCalledWith('Saved Successful');
    view.unmount();
    expect(leave).not.toHaveBeenCalled();
  } finally {
    storage.mockRestore();
    warn.mockRestore();
    alert.mockRestore();
  }
});

test('the preview keeps dishes named in only one language and hides empty placeholders', async () => {
  const items = [
    { ...menu('Enter Meal Name')[0], id: 'one', CHI: '鸡汤' },
    { ...menu('Soup')[0], id: 'two', CHI: '填写菜品名称' },
    { ...menu('Enter Meal Name')[0], id: 'three', CHI: '填写菜品名称' }
  ];
  getDocFromCache.mockResolvedValueOnce({ exists: () => true, data: () => ({ key: JSON.stringify(items) }) });
  const view = render(<MenuSettings store="shop" onLeave={leave} />);
  await screen.findByText(/鸡汤/);
  expect(view.container.querySelectorAll('tbody tr')).toHaveLength(2);
  expect(screen.getByText(/Soup/)).toBeTruthy();
});
