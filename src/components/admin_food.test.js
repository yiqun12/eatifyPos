import { LanguageProvider, LanguageSelector } from '../Language';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDoc, updateDoc } from 'firebase/firestore';
import Food, { hasMenuChanges, saveMenuDraft } from './admin_food';

jest.mock('firebase/firestore', () => ({ doc: (...args) => args, getDoc: jest.fn(), updateDoc: jest.fn() }));
jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'user' } }) }));
jest.mock('../pages/myHook', () => ({ useMyHook: () => ({ saveId: jest.fn() }) }));
jest.mock('firebase/compat/app', () => ({}));
jest.mock('firebase/compat/functions', () => ({}));
jest.mock('./ScanMenu', () => () => null);
jest.mock('react-lazy-load', () => ({ children }) => children);
jest.mock('react-helmet', () => ({ Helmet: () => null }));
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('pinyin', () => text => [text]);

const group = (...types) => ({
  isSingleSelected: true,
  variations: types.map((type, price) => ({ type, price })),
});
const dish = (name, subtotal) => ({
  id: name, name, CHI: name + '中文', category: 'Meal', subtotal,
  availability: [], attributesArr: { Size: group('Small', 'Large'), Sauce: group('Mild', 'Hot') },
});
const menu = [dish('Rice', '3'), dish('Soup', '7')];

const openMenu = (draft = { current: null }) => render(<Food store="shop" menuDraft={draft} />);
const change = (input, value) => fireEvent.change(input, { target: { value } });
const save = () => fireEvent.click(screen.getByText('Save Changes'));

beforeEach(() => {
  localStorage.clear();
  window.alert = jest.fn();
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ key: JSON.stringify(menu) }) });
  updateDoc.mockResolvedValue();
});

test('one initial cache write and no menu writes from filtering or clearing search', async () => {
  localStorage.setItem('shop', '[]');
  const writes = jest.spyOn(Storage.prototype, 'setItem');
  try {
    openMenu();
    await screen.findByDisplayValue('Soup');
    const search = screen.getByPlaceholderText('Search for items...');
    change(search, 'Soup');
    change(search, '');
    expect(writes.mock.calls.filter(([k]) => k === 'shop')).toEqual([['shop', JSON.stringify(menu)]]);
    expect(localStorage.getItem('Old_shop')).toBe(JSON.stringify(menu));
    await act(async () => { save(); });
    expect(JSON.parse(updateDoc.mock.calls[0][1].key)).toEqual(menu);
  } finally {
    writes.mockRestore();
  }
});

test('toggling Size and deleting just Small keeps the other variations on save', async () => {
  openMenu();
  await screen.findByDisplayValue('Soup');
  fireEvent.click(screen.getAllByText('Edit Details')[1]);
  fireEvent.click(screen.getByText('Size').parentElement.querySelector('input[type=checkbox]'));
  fireEvent.click(screen.getByText(/^Small\(/).querySelector('i'));
  await act(async () => { save(); });
  const items = JSON.parse(updateDoc.mock.calls[0][1].key);
  expect(items[0].attributesArr).toEqual({
    Size: { isSingleSelected: false, variations: [{ type: 'Large', price: 1 }] },
    Sauce: group('Mild', 'Hot'),
  });
  expect(items[1]).toEqual(menu[1]);
});

test('an incomplete or invalid load cannot save, but a valid empty menu can be edited', async () => {
  let finish;
  getDoc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  openMenu();
  const button = screen.getByText('Save Changes').closest('button');
  expect(button.disabled).toBe(true);
  save();
  expect(localStorage.getItem('shop')).toBeNull();
  await act(async () => { finish({ exists: () => true, data: () => ({ key: 'null' }) }); });
  expect(button.disabled).toBe(true);
  expect(updateDoc).not.toHaveBeenCalled();
  getDoc.mockResolvedValueOnce({ exists: () => true, data: () => ({ key: '[]' }) });
  await act(async () => { fireEvent.click(screen.getByText('Refresh Data')); });
  change(screen.getByPlaceholderText('Enter Meal Name'), 'Tea');
  fireEvent.click(screen.getByText('Add New'));
  await act(async () => { save(); });
  expect(JSON.parse(updateDoc.mock.calls[0][1].key)).toEqual([expect.objectContaining({ name: 'Tea' })]);
});

test('reverting a price before the first acknowledgement still needs an exit save', async () => {
  const draft = { current: null };
  let first, second;
  updateDoc.mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { second = resolve; }));
  openMenu(draft);
  const price = await screen.findByDisplayValue('3');
  change(price, '11');
  save();
  expect(hasMenuChanges(draft.current)).toBe(false);
  change(price, '3');
  expect(hasMenuChanges(draft.current)).toBe(true);
  const submitted = jest.fn();
  const exit = saveMenuDraft(draft.current, 'user', submitted);
  expect(submitted).toHaveBeenCalledTimes(1);
  expect(updateDoc.mock.calls.map(([, data]) => JSON.parse(data.key)[0].subtotal)).toEqual(['11', '3']);
  await act(async () => { first(); });
  expect(hasMenuChanges(draft.current)).toBe(false);
  second();
  expect(await exit).toBe(true);
  expect(JSON.parse(localStorage.getItem('Old_shop'))).toEqual(menu);
});

test.each(['direct', 'exit'])('a second tab only reloaded the baseline before %s save', async mode => {
  const draft = { current: null };
  openMenu(draft);
  change(await screen.findByDisplayValue('3'), '11');
  localStorage.setItem('shop', JSON.stringify(menu));
  if (mode === 'direct') await act(async () => { save(); });
  else expect(await saveMenuDraft(draft.current, 'user')).toBe(true);
  const { key } = updateDoc.mock.calls[0][1];
  expect(JSON.parse(key)[0].subtotal).toBe('11');
  expect(localStorage.getItem('shop')).toBe(key);
  expect(localStorage.getItem('Old_shop')).toBe(key);
});

test.each([true, false])('never overwrite another tab’s edits (saved: %s)', async saved => {
  const draft = { current: null };
  openMenu(draft);
  change(await screen.findByDisplayValue('3'), '11');
  const other = JSON.stringify([menu[0], { ...menu[1], subtotal: '27' }]);
  localStorage.setItem('shop', other);
  if (saved) localStorage.setItem('Old_shop', other);
  await act(async () => { save(); });
  expect(updateDoc).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop')).toBe(other);
  expect(hasMenuChanges(draft.current)).toBe(true);
});

test('changing language with a menu draft keeps the edited price and never triggers a save', async () => {
  const draft = { current: null };
  render(<LanguageProvider><LanguageSelector /><Food store="shop" menuDraft={draft} /></LanguageProvider>);
  change(await screen.findByDisplayValue('3'), '11');
  const picker = screen.getByLabelText('Language / 语言');
  change(picker, 'zh');
  expect(screen.getByText('保存更改')).toBeTruthy();
  expect(screen.getByDisplayValue('11')).toBeTruthy();
  change(screen.getByPlaceholderText('搜索菜品…'), 'Soup');
  change(picker, 'en');
  expect(screen.getByPlaceholderText('Search for items...').value).toBe('Soup');
  change(screen.getByPlaceholderText('Search for items...'), '');
  expect(screen.getByDisplayValue('11')).toBeTruthy();
  expect(hasMenuChanges(draft.current)).toBe(true);
  expect(updateDoc).not.toHaveBeenCalled();
  await act(async () => { save(); });
  expect(JSON.parse(updateDoc.mock.calls[0][1].key)[0].subtotal).toBe('11');
  change(picker, 'auto');
});
