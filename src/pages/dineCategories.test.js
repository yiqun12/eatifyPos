import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { onSnapshot } from 'firebase/firestore';
import { MyHookProvider } from './myHook';
import Food from './inStore_food';

jest.mock('react-lazy-load', () => ({ children }) => children);
jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'test' } }) }));
jest.mock('firebase/firestore', () => ({ doc: jest.fn(), onSnapshot: jest.fn() }));
jest.mock('../cartRevision', () => ({ readCart: () => '[]', writeCart: jest.fn() }));

const placeholder = { id:'p', category:'Temporary Use', name:'Enter Meal Name', CHI:'填写菜品名称', subtotal:'1', attributesArr:{} };
const table = { ...placeholder, id:'t', category:'开台', name:'Room', CHI:'开台包间', subtotal:'25' };
const tea = { ...placeholder, id:'d', category:'其他', name:'Tea', CHI:'茶' };

function show(items) {
  const listener = onSnapshot.mock.calls[0][1];
  act(() => listener({ exists: () => !!items, data: () => ({ key: JSON.stringify(items) }) }));
}

beforeEach(() => {
  localStorage.clear();
  render(<MyHookProvider><Food store="shop" selectedTable="A1" /></MyHookProvider>);
});

test('opens the first populated category without changing the cached menu', () => {
  const items = [placeholder, table, tea];
  show(items);
  expect(screen.queryAllByText('Temporary Use')).toHaveLength(0);
  expect(screen.getByText(/Room/)).toBeTruthy();
  expect(screen.queryByText(/Tea/)).toBeNull();
  expect(JSON.parse(localStorage.getItem('Food_arrays'))).toEqual(items);
  fireEvent.change(screen.getByRole('searchbox'), { target:{value:'Tea'} });
  expect(screen.getByText(/Tea/)).toBeTruthy();
});

test('a real temporary item makes the category appear and removing it restores the next category', () => {
  const real = { ...placeholder, id:'real', name:'Water', subtotal:'0' };
  show([placeholder, real, table]);
  expect(screen.getAllByText('Temporary Use').length).toBeGreaterThan(0);
  expect(screen.getByText(/Water/)).toBeTruthy();
  expect(screen.queryByText(/Enter Meal Name/)).toBeNull();
  show([placeholder, table]);
  expect(screen.queryAllByText('Temporary Use')).toHaveLength(0);
  expect(screen.getByText(/Room/)).toBeTruthy();
});

test('keeps a Chinese-only name and handles an empty menu', () => {
  localStorage.setItem('Google-language', 'Chinese');
  show([placeholder, { ...tea, name:'Enter Meal Name' }]);
  expect(screen.queryAllByText('Temporary Use')).toHaveLength(0);
  expect(screen.getByText(/茶/)).toBeTruthy();
  show([placeholder]);
  expect(screen.queryAllByText('Temporary Use')).toHaveLength(0);
  expect(screen.queryAllByText('其他')).toHaveLength(0);
  show([]);
  expect(screen.queryByText(/茶/)).toBeNull();
});

test('the local cache fallback also excludes placeholder categories', () => {
  localStorage.setItem('Food_arrays', JSON.stringify([placeholder, tea]));
  show(null);
  expect(screen.queryAllByText('Temporary Use')).toHaveLength(0);
  expect(screen.getByText(/Tea/)).toBeTruthy();
});

test('an English-only zero price item is visible and searchable without a CHI field', () => {
  show([null, { ...placeholder, id:'free', name:'Water', CHI:undefined, subtotal:0 }]);
  expect(screen.getByText(/Water/).textContent).toContain('$0.00');
  fireEvent.change(screen.getByRole('searchbox'), { target:{ value:'water' } });
  expect(screen.getByText(/Water/)).toBeTruthy();
});

test('a placeholder elsewhere in the menu does not create an empty button', () => {
  show([tea, placeholder, table]);
  expect(screen.getByText(/Tea/)).toBeTruthy();
  expect(screen.queryAllByText('Temporary Use')).toHaveLength(0);
  fireEvent.click(screen.getByText('开台', { selector:'.scrolling-wrapper-filter div' }));
  expect(screen.getByText(/Room/)).toBeTruthy();
});

test('a row is hidden only when both names are the exact placeholders', () => {
  show([{ ...placeholder, name:'', CHI:'' }, table]);
  expect(screen.getAllByText('Temporary Use').length).toBeGreaterThan(0);
  expect(screen.getByText(/\$1\.00/)).toBeTruthy();
  expect(screen.queryByText(/Room/)).toBeNull();
});
