import { groupAndSumItems, lineTotal } from './cartLine';

const coffee = {
  id: 'coffee', count: 'original', quantity: 2, subtotal: '5.50',
  attributeSelected: { Size: 'Large', Extras: ['Ice'] },
  attributesArr: {
    Size: { variations: [{ type: 'Large', price: '1.25' }] },
    Extras: { variations: [{ type: 'Ice', price: 0 }] }
  }
};

test.each([null, '', ' ', undefined, false])('reconstruct a missing line total (%p)', value => {
  expect(lineTotal({ ...coffee, itemTotalPrice: value })).toBe(13.50);
});

test.each([0, '0', '0.00', 10, '10.00'])('keep an agreed price (%p)', value => {
  expect(lineTotal({ ...coffee, itemTotalPrice: value })).toBe(Number(value));
});

test.each([[5.5, '5.50'], ['5.50', 5.5], ['5.50', '5.50'], [null, 5.5]])(
  'merge amounts %p and %p numerically without changing the source carts', (first, second) => {
    const row = { ...coffee, quantity: 1, attributeSelected: {} };
    const rows = [{ ...row, count: 'new', itemTotalPrice: first }, { ...row, itemTotalPrice: second }];
    expect(groupAndSumItems(rows)).toEqual([{ ...row, quantity: 2, itemTotalPrice: 11 }]);
    expect(rows[0].count).toBe('new');
    expect(rows[1].quantity).toBe(1);
  }
);
