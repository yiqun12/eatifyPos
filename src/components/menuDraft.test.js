import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDoc, onSnapshot, runTransaction } from 'firebase/firestore';
import { hasMenuSave, resumeMenuSaves } from './menuSync';
import Food from './admin_food';
import { menuChanges, saveMenu } from './menuDraft';

jest.mock('firebase/firestore', () => ({ doc: (...args) => args, getDoc: jest.fn(), runTransaction: jest.fn(), onSnapshot: jest.fn() }));
jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'user' } }) }));
jest.mock('../pages/myHook', () => ({ useMyHook: () => ({ saveId: jest.fn() }) }));
jest.mock('firebase/compat/app', () => ({}));
jest.mock('firebase/compat/functions', () => ({}));
jest.mock('./ScanMenu', () => () => null);
jest.mock('react-lazy-load', () => ({ children }) => children);
jest.mock('react-helmet', () => ({ Helmet: () => null }));
jest.mock('axios', () => ({}));
jest.mock('pinyin', () => text => [text]);

const key = JSON.stringify([{ id: 'a', name: 'Rice', CHI: '饭', category: 'Food', subtotal: '3',
  availability: [], attributesArr: { Size: { variations: [{ type: 'Large', price: 1 }] } } }]);
const snapshot = value => ({ exists: () => true, data: () => ({ key: value }) });
const draft = { current: null };
const open = () => render(<Food store="shop" menuDraft={draft} />);
const save = () => screen.getByText('Save Changes').closest('button');

const update = jest.fn();
const unsubscribe = jest.fn();
let remote, notify;
const online = () => act(async () => {
  await notify({ metadata: { fromCache: false, hasPendingWrites: false } });
});

beforeEach(() => {
  jest.clearAllMocks();
  remote = key;
  notify = undefined;
  onSnapshot.mockImplementation((_, options, listener) => {
    notify = listener;
    return unsubscribe;
  });
  runTransaction.mockImplementation((db, callback) => callback({
    get: async () => snapshot(remote),
    update: (ref, data) => { update(ref, data); remote = data.key; }
  }));
  localStorage.clear();
  draft.current = null;
  window.alert = jest.fn();
  getDoc.mockReturnValue(new Promise(() => {}));
});

test.each([null, '[]', 'null', '{broken'])('fast exit before loading with %p cache', async cached => {
  if (cached !== null) {
    localStorage.setItem('shop', cached);
    localStorage.setItem('Old_shop', key);
  }
  let finish;
  getDoc.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const page = open();
  expect(save().disabled).toBe(true);
  fireEvent.click(save());
  page.unmount();
  await act(async () => finish(snapshot(key)));
  expect(menuChanges(draft.current)).toBeNull();
  expect(localStorage.getItem('shop')).toBe(cached);
  expect(onSnapshot).not.toHaveBeenCalled();
});

test('loading preserves options and a deliberate last deletion can still be saved', async () => {
  getDoc.mockResolvedValue(snapshot(key));
  open();
  await screen.findByDisplayValue('Rice');
  expect(localStorage.getItem('shop')).toBe(key);
  expect(menuChanges(draft.current)).toBeNull();
  fireEvent.click(screen.getByText('Delete'));
  expect(menuChanges(draft.current).key).toBe('[]');
  await act(async () => { fireEvent.click(save()); });
  await online();
  expect(update).toHaveBeenCalledWith(expect.anything(), { key: '[]' });
  expect(menuChanges(draft.current)).toBeNull();
});

test('cached edits survive a late response, and exit saves the actual draft', async () => {
  localStorage.setItem('shop', key);
  localStorage.setItem('Old_shop', key);
  let finish;
  getDoc.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  open();
  fireEvent.change(screen.getByDisplayValue('Rice'), { target: { value: 'Rice bowl' } });
  await act(async () => finish(snapshot(key)));
  const changes = menuChanges(draft.current);
  expect(changes.key).toBe(key.replace('Rice', 'Rice bowl'));
  await saveMenu('user', changes);
  await online();
  expect(update).toHaveBeenCalledWith(expect.anything(), { key: changes.key });
  expect(menuChanges(draft.current)).toBeNull();
});

test('a valid empty menu accepts the first dish', async () => {
  getDoc.mockResolvedValue(snapshot('[]'));
  open();
  fireEvent.change(await screen.findByPlaceholderText('Enter Meal Name'), { target: { value: 'Rice' } });
  fireEvent.click(screen.getByText('Add New'));
  expect(JSON.parse(menuChanges(draft.current).key)).toMatchObject([{ name: 'Rice' }]);
});

test('a newer refresh wins even if the first read finishes last', async () => {
  let finish;
  getDoc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot(key));
  open();
  fireEvent.click(screen.getByText('Refresh Data'));
  await screen.findByDisplayValue('Rice');
  await act(async () => finish(snapshot('[]')));
  expect(localStorage.getItem('shop')).toBe(key);
  expect(menuChanges(draft.current)).toBeNull();
});

test('a stale exit confirmation cannot overwrite a newer draft', async () => {
  localStorage.setItem('shop', key);
  localStorage.setItem('Old_shop', key);
  open();
  fireEvent.change(screen.getByDisplayValue('Rice'), { target: { value: 'Rice bowl' } });
  const changes = menuChanges(draft.current);
  expect(changes).not.toBeNull();
  localStorage.setItem('shop', '[]');
  await saveMenu('user', changes);
  expect(onSnapshot).not.toHaveBeenCalled();
  expect(localStorage.getItem('Old_shop')).toBe(key);
});

async function editPrice(value) {
  const price = document.querySelectorAll('[name=subtotal]')[1];
  fireEvent.change(price, { target: { value } });
  fireEvent.click(save());
}

test('a second save back to the original price survives an offline reload', async () => {
  getDoc.mockResolvedValue(snapshot(key));
  const page = open();
  await screen.findByDisplayValue('Rice');
  await editPrice('11');
  await notify({ metadata: { fromCache: true } });
  await editPrice('3');
  expect(update).not.toHaveBeenCalled();
  expect(menuChanges(draft.current)).toBeNull();
  expect(hasMenuSave('user', 'shop')).toBe(true);
  const stop = resumeMenuSaves('user');
  page.unmount();
  stop();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  resumeMenuSaves('user');
  await online();
  expect(update.mock.calls.map(([, data]) => JSON.parse(data.key)[0].subtotal)).toEqual(['11', '3']);
  expect(localStorage.getItem('Old_shop')).toBe(key);
  expect(hasMenuSave('user', 'shop')).toBe(false);
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

test('a concurrent server edit blocks a stale draft without losing local edits', async () => {
  getDoc.mockResolvedValue(snapshot(key));
  open();
  await screen.findByDisplayValue('Rice');
  await editPrice('11');
  remote = key.replace('Rice', 'New dish');
  await online();
  expect(update).not.toHaveBeenCalled();
  expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('changed on the server'));
  expect(JSON.parse(localStorage.getItem('shop'))[0].subtotal).toBe('11');
  expect(localStorage.getItem('Old_shop')).toBe(key);
  expect(menuChanges(draft.current)).not.toBeNull();
  expect(hasMenuSave('user', 'shop')).toBe(false);
});

test('a pending change already committed before the reload needs no second write', async () => {
  getDoc.mockResolvedValue(snapshot(key));
  open();
  await screen.findByDisplayValue('Rice');
  await editPrice('11');
  remote = localStorage.getItem('shop');
  await online();
  expect(update).not.toHaveBeenCalled();
  expect(localStorage.getItem('Old_shop')).toBe(remote);
  expect(hasMenuSave('user', 'shop')).toBe(false);
});

test('a delayed confirmation cannot replace the last price saved by the editor', async () => {
  getDoc.mockResolvedValue(snapshot(key));
  open();
  await screen.findByDisplayValue('Rice');
  await editPrice('11');
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const commit = runTransaction.getMockImplementation();
  runTransaction.mockImplementationOnce(async (...args) => {
    await commit(...args);
    await delayed;
  });
  const first = notify({ metadata: { fromCache: false } });
  await editPrice('17');
  await editPrice('3');
  expect(window.alert).not.toHaveBeenCalled();
  await act(async () => { release(); await first; });
  expect(update.mock.calls.map(([, data]) => JSON.parse(data.key)[0].subtotal)).toEqual(['11', '3']);
  expect(document.querySelectorAll('[name=subtotal]')[1].value).toBe('3');
  expect(remote).toBe(key);
  expect(menuChanges(draft.current)).toBeNull();
});

test('a rejected offline save remains an editable draft after reopening', async () => {
  getDoc.mockResolvedValue(snapshot(key));
  const page = open();
  await screen.findByDisplayValue('Rice');
  await editPrice('11');
  page.unmount();
  resumeMenuSaves('user')();
  draft.current = null;
  resumeMenuSaves('user');
  remote = key.replace('Rice', 'New dish');
  open();
  await online();
  expect(screen.getByRole('alert').textContent).toMatch(/Server menu changed/);
  expect(JSON.parse(menuChanges(draft.current).key)[0].subtotal).toBe('11');
  expect(update).not.toHaveBeenCalled();
});

test('an older offline snapshot cannot roll back the confirmed price', async () => {
  const saved = key.replace('"3"', '"17"');
  localStorage.setItem('shop', saved);
  localStorage.setItem('Old_shop', saved);
  getDoc.mockResolvedValue({ ...snapshot(key), metadata: { fromCache: true } });
  await act(async () => { open(); });
  expect(document.querySelectorAll('[name=subtotal]')[1].value).toBe('17');
  expect(localStorage.getItem('Old_shop')).toBe(saved);
  expect(menuChanges(draft.current)).toBeNull();
});
