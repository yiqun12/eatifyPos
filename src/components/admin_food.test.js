import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDoc, onSnapshot, runTransaction } from 'firebase/firestore';
import axios from 'axios';
import Food from './admin_food';

jest.mock('firebase/firestore', () => ({ doc: (...args) => args, getDoc: jest.fn(), runTransaction: jest.fn(), onSnapshot: jest.fn() }));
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

const updateDoc = jest.fn();
let online;
beforeEach(async () => {
  updateDoc.mockClear();
  onSnapshot.mockImplementation((ref, opts, cb) => { online=cb; return jest.fn(); });
  runTransaction.mockImplementation((db,run) => run({get:getDoc,update:updateDoc}));
  localStorage.clear();
  window.alert = jest.fn();
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ key: JSON.stringify(menu) }) });
  render(<Food store="shop" menuDraft={{ current: null }} />);
  await screen.findByDisplayValue('Soup');
});

async function save() {
  await act(async () => { fireEvent.click(screen.getByText('Save Changes')); });
  await act(async () => online({metadata:{fromCache:false}}));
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

function startTranslation(source = 'Rice') {
  let finish;
  axios.post.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByDisplayValue(source).nextElementSibling);
  return async () => {
    await act(async () => {
      finish({ data: { data: { translations: [{ translatedText: '米饭' }] } } });
    });
  };
}

const translated = { ...menu[0], CHI: '米饭' };
const change = (input, value) => fireEvent.change(input, { target: { value } });

test('late translation preserves both price edits', async () => {
  const finish = startTranslation();
  change(screen.getByDisplayValue('3'), '9');
  change(screen.getByDisplayValue('7'), '27');
  await finish();
  expect(await save()).toEqual([{ ...translated, subtotal: '9' }, { ...menu[1], subtotal: '27' }]);
});

test('late translation keeps a newly added dish', async () => {
  const finish = startTranslation();
  change(screen.getByPlaceholderText('Enter Meal Name'), 'Coffee');
  fireEvent.click(screen.getByText('Add New'));
  await finish();
  expect(await save()).toEqual([expect.objectContaining({ name: 'Coffee' }), translated, menu[1]]);
});

test.each([0, 1])('translation does not restore deleted row %i', async index => {
  const finish = startTranslation();
  fireEvent.click(screen.getAllByText('Delete')[index]);
  await finish();
  expect(await save()).toEqual(index === 0 ? [menu[1]] : [translated]);
});

test('an English translation cannot replace a manual correction', async () => {
  const finish = startTranslation('Rice中文');
  change(screen.getByDisplayValue('Rice'), 'Steamed rice');
  await finish();
  expect(await save()).toEqual([{ ...menu[0], name: 'Steamed rice' }, menu[1]]);
});

test('a failed translation never becomes the saved dish name', async () => {
  axios.post.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    fireEvent.click(screen.getByDisplayValue('Rice').nextElementSibling);
  });
  fireEvent.click(screen.getByText('Save Changes'));
  expect(updateDoc).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('shop'))).toEqual(menu);
});
