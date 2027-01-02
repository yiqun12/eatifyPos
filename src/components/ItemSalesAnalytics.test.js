import { LanguageProvider, LanguageSelector } from '../Language';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ItemSalesAnalytics from './ItemSalesAnalytics';

jest.mock('recharts', () => {
  const chart = ({ data }) => <output>{data.map(row => row.fullName).join(',')}</output>;
  const empty = () => null;
  return {
    ResponsiveContainer: ({ children }) => children,
    BarChart: ({ children, data }) => <>{chart({ data })}{children}</>,
    PieChart: ({ children }) => children, Pie: chart, Cell: empty,
    Bar: empty, XAxis: empty, YAxis: empty, CartesianGrid: empty, Legend: empty,
    Tooltip: ({ formatter, labelFormatter }) => labelFormatter
      ? <span>{formatter(11, 'Quantity').join(' ')}</span> : null
  };
});

test.each(['chart', 'pie'])('%s ranks each metric independently of the table order', view => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    name: 'Dish' + i, quantity: 11 - i, itemTotalPrice: i === 10 ? 100 : 11 - i
  }));
  render(<ItemSalesAnalytics orders={[{ receiptData: JSON.stringify(rows) }]} />);
  const [metric, order, mode] = screen.getAllByRole('combobox');
  fireEvent.change(mode, { target: { value: view } });
  for (const sort of ['quantity', 'revenue', 'name']) {
    fireEvent.change(metric, { target: { value: sort } });
    fireEvent.change(order, { target: { value: 'asc' } });
    const [quantity, revenue] = screen.getAllByRole('status');
    expect(quantity.textContent.split(',')[0]).toBe('Dish0');
    expect(quantity.textContent.split(',')).not.toContain('Dish10');
    expect(revenue.textContent.split(',')[0]).toBe('Dish10');
  }
  if (view === 'chart') {
    expect(screen.getByText('11 Quantity')).toBeTruthy();
    expect(screen.getByText('$11.00 Revenue')).toBeTruthy();
  }
});

test('two different products with the same translation stay separate in Chinese', () => {
  const rows = [
    { name: 'Tea A', CHI: '茶', quantity: 2, itemTotalPrice: 4 },
    { name: 'Tea B', CHI: '茶', quantity: 1, itemTotalPrice: 5 },
  ];
  render(<LanguageProvider><LanguageSelector />
    <ItemSalesAnalytics orders={[{ receiptData: JSON.stringify(rows) }]} />
  </LanguageProvider>);
  const picker = screen.getByLabelText('Language / 语言');
  fireEvent.change(picker, { target: { value: 'zh' } });
  expect(screen.getByText('总物品数').nextElementSibling.textContent).toBe('2');
  expect(screen.getByText('总销量').nextElementSibling.textContent).toBe('3');
  expect(screen.getAllByText('$9.00').length).toBeGreaterThan(0);
  fireEvent.change(picker, { target: { value: 'auto' } });
});
