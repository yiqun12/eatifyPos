import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDoc, updateDoc } from 'firebase/firestore';
import Food from './admin_food';
import { menuChanges, saveMenu } from './menuDraft';

jest.mock('firebase/firestore', () => ({ doc: (...args) => args, getDoc: jest.fn(), updateDoc: jest.fn() }));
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

beforeEach(() => {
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
  expect(updateDoc).not.toHaveBeenCalled();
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
  expect(updateDoc).toHaveBeenCalledWith(expect.anything(), { key: '[]' });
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
  expect(updateDoc).toHaveBeenCalledWith(expect.anything(), { key: changes.key });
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
  expect(updateDoc).not.toHaveBeenCalled();
  expect(localStorage.getItem('Old_shop')).toBe(key);
});
