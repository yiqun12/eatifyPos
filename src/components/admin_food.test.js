import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDoc, updateDoc } from 'firebase/firestore';
import Food from './admin_food';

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

const openMenu = () => render(<Food store="shop" menuDraft={{ current: null }} />);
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
