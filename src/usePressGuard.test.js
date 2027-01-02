import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { usePressGuard } from './usePressGuard';

test('a synthetic click after reordering cannot act on the replacement row', () => {
  const select = jest.fn();
  function List({ rows }) {
    const guard = usePressGuard();
    return rows.map(row => (
      <div key={row} {...guard}>
        <button onClick={() => select(row)}>{row}</button>
      </div>
    ));
  }
  const { rerender } = render(<List rows={['A', 'B']} />);
  fireEvent.pointerDown(screen.getByText('A'));
  rerender(<List rows={['B']} />);
  fireEvent.click(screen.getByText('B'), { detail: 1 });
  expect(select).not.toHaveBeenCalled();
  fireEvent.pointerDown(screen.getByText('B'));
  fireEvent.click(screen.getByText('B'), { detail: 1 });
  fireEvent.click(screen.getByText('B'), { detail: 0 });
  expect(select.mock.calls).toEqual([['B'], ['B']]);
});
