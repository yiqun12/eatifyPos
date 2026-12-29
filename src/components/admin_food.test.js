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
  getDoc.mockResolvedValue({ data: () => ({ key: JSON.stringify(menu) }) });
  updateDoc.mockResolvedValue();
});

test('opening, filtering and clearing search never write a menu or erase options', async () => {
  localStorage.setItem('shop', '[]');
  openMenu();
  await screen.findByDisplayValue('Soup');
  const search = screen.getByPlaceholderText('Search for items...');
  change(search, 'Soup');
  change(search, '');
  save();
  expect(updateDoc).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop')).toBe('[]');
  change(screen.getByDisplayValue('3'), '9');
  await act(async () => { save(); });
  expect(JSON.parse(updateDoc.mock.calls[0][1].key)).toEqual([{ ...menu[0], subtotal: '9' }, menu[1]]);
});

test('loading and invalid data cannot be submitted, but a valid empty menu can be edited', async () => {
  let finish;
  getDoc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  openMenu();
  const button = screen.getByText('Save Changes').closest('button');
  expect(button.disabled).toBe(true);
  await act(async () => { finish({ data: () => ({ key: 'null' }) }); });
  expect(button.disabled).toBe(true);
  expect(updateDoc).not.toHaveBeenCalled();
  getDoc.mockResolvedValueOnce({ data: () => ({ key: '[]' }) });
  fireEvent.click(screen.getByText('Refresh Data'));
  change(await screen.findByPlaceholderText('Enter Meal Name'), 'Tea');
  fireEvent.click(screen.getByText('Add New'));
  await act(async () => { save(); });
  expect(JSON.parse(updateDoc.mock.calls[0][1].key)).toEqual([expect.objectContaining({ name: 'Tea' })]);
});

test('only one save is in flight and a later edit needs its own save', async () => {
  let finish;
  updateDoc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  openMenu();
  const price = await screen.findByDisplayValue('3');
  change(price, '11');
  const button = screen.getByText('Save Changes').closest('button');
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  change(price, '27');
  await act(async () => { finish(); });
  expect(updateDoc).toHaveBeenCalledTimes(1);
  await act(async () => { save(); });
  save();
  expect(updateDoc.mock.calls.map(([, data]) => JSON.parse(data.key)[0].subtotal)).toEqual(['11', '27']);
});

test('failed save is retryable without another edit', async () => {
  openMenu();
  change(await screen.findByDisplayValue('3'), '11');
  updateDoc.mockRejectedValueOnce(new Error('denied'));
  await act(async () => { save(); });
  await act(async () => { save(); });
  expect(updateDoc).toHaveBeenCalledTimes(2);
  expect(updateDoc.mock.calls[1][1]).toEqual(updateDoc.mock.calls[0][1]);
});
