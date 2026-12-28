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

beforeEach(async () => {
  localStorage.clear();
  window.alert = jest.fn();
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ key: JSON.stringify(menu) }) });
  render(<Food store="shop" menuDraft={{ current: null }} />);
  await screen.findByDisplayValue('Soup');
});

async function save() {
  await act(async () => { fireEvent.click(screen.getByText('Save Changes')); });
  expect(updateDoc).toHaveBeenCalledTimes(1);
  return JSON.parse(updateDoc.mock.calls[0][1].key);
}

test('loading and filtering do not change the menu submitted on save', async () => {
  const input = screen.getByPlaceholderText('Search for items...');
  fireEvent.change(input, { target: { value: 'Soup' } });
  fireEvent.change(input, { target: { value: '' } });
  fireEvent.click(screen.getByText('Save Changes'));
  expect(updateDoc).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('shop'))).toEqual(menu);
});

test('switching Size to multi-select preserves other options and dishes', async () => {
  fireEvent.click(screen.getAllByText('Edit Details')[2]);
  fireEvent.click(screen.getByText('Size').parentElement.querySelector('input'));
  const { Size, Sauce } = menu[1].attributesArr;
  expect(await save()).toEqual([menu[0], {
    ...menu[1], attributesArr: { Size: { ...Size, isSingleSelected: false }, Sauce },
  }]);
});

test('removing Hot keeps Mild, both sizes and the other dish', async () => {
  fireEvent.click(screen.getAllByText('Edit Details')[1]);
  fireEvent.click(screen.getByText(/^Hot\(/).querySelector('span'));
  expect(await save()).toEqual([{
    ...menu[0], attributesArr: { ...menu[0].attributesArr, Sauce: group('Mild') },
  }, menu[1]]);
});
