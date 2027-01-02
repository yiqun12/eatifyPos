/** @jest-environment node */
import { newOrder, orderLabel } from './serviceOrders';
import { orderReport } from './orderReport';

const zone = 'America/Los_Angeles';
const openedAt = '2027-01-02-12-59-59-99';
const a = { ...newOrder('a', openedAt, zone), number: 1, tableNum: 'A', state: 'Closed' };
const b = { ...newOrder('b', '2027-01-02-13-00-00-00', zone), number: 1, tableNum: 'B', state: 'Open' };
const payments = [
  { id: 'pay1', posOrder: a, tableNum: 'A', timestamp: '2027-01-02-14-30-00-00', total: 7, status: 'Cash' },
  { id: 'pay2', intent_ID: 'card', tableNum: 'A', timestamp: '2027-01-02-14-31-00-00', total: 8, status: 'Card' },
];
const canceled = { id: 'cancel', posOrder: a, tableNum: 'A', status: 'Canceled', total: 99 };
const report = (pay, voids, sessions, status = '', table = '') =>
  orderReport(pay, voids, sessions, status, table, zone);

test('05:00 is the new business day, not midnight', () => {
  expect(a.day).toBe('2027-01-01');
  expect(b.day).toBe('2027-01-02');
  expect(orderLabel(a, b.day)).toBe('01/01 #001');
  expect(orderLabel(b, b.day)).toBe('#001');
  expect(orderLabel({ ...a, localNumber: 'LABC123' })).toBe('#LABC123');
});

test.each([['2026-03-08-11-59-59-99','2026-03-07'],['2026-03-08-12-00-00-00','2026-03-08'],
  ['2026-11-01-12-59-59-99','2026-10-31'],['2026-11-01-13-00-00-00','2026-11-01']])('DST %s', (utc,day) => {
  expect(newOrder('id', utc, zone).day).toBe(day);
});

test('late payment, cancellation, split and duplicated query snapshots do not reorder or inflate revenue', () => {
  const session = { ...a, intents: ['card'] };
  const { paidOrders, displayedOrders } = report(payments,[canceled],[session,b,session]);
  expect(displayedOrders.map(o => o.id)).toEqual(['b','a']);
  expect(displayedOrders[1].payments).toHaveLength(2);
  expect(displayedOrders[1].voids).toEqual([canceled]);
  expect(paidOrders.reduce((n,r) => n+r.total,0)).toBe(15);
  expect(report(payments,[canceled],[session,b],'Card').displayedOrders[0].payments).toEqual([payments[1]]);
  expect(report([],[],[a]).paidOrders).toHaveLength(0);
});

test('a reused table cannot attach historic cancellations to the next party', () => {
  const legacy = {id:'legacy',timestamp:openedAt,status:'Canceled',tableNum:'A'};
  const rows=report([], [legacy,canceled], [a,{...b,tableNum:'A'}]).displayedOrders;
  expect(rows).toHaveLength(3);
  expect(rows.find(r=>r.id==='b').voids).toHaveLength(0);
  expect(rows).toContain(legacy);
});

test('a merged table preserves previous kitchen cancellations', () => {
  const rows = report([], [canceled], [{...a,state:'Merged',mergedInto:b.id},b]).displayedOrders;
  expect(rows).toHaveLength(1);
  expect(rows[0].merged[0].id).toBe('a');
  expect(rows[0].voids).toEqual([canceled]);
});

test('chained merges retain one visible root and preserve voids', () => {
  const root = { ...b, id: 'c', tableNum: 'C' };
  const { displayedOrders } = report([], [canceled], [
    { ...a, state: 'Merged', mergedInto: b.id }, { ...b, state: 'Merged', mergedInto: root.id }, root
  ]);
  expect(displayedOrders).toHaveLength(1);
  expect(displayedOrders[0].merged.map(o => o.id)).toEqual(['a', 'b']);
  expect(displayedOrders[0].voids).toEqual([canceled]);
});

test('an order on two days keeps its first number and only counts in the payment window', () => {
  expect(report([], [], [a]).paidOrders).toHaveLength(0);
  const next = report([payments[0]], [], [a, b]);
  expect(next.paidOrders).toEqual([payments[0]]);
  expect(next.displayedOrders.map(row => orderLabel(row.ticket, b.day))).toEqual(['#001','01/01 #001']);
});

test('an interrupted opening with a partial summary cannot break the report', () => {
  const partial = { state:'Closed', closedAt:payments[0].timestamp };
  const { displayedOrders } = report([payments[0]], [canceled], [partial, { ...partial, id:a.id }]);
  expect(displayedOrders).toHaveLength(1);
  expect(displayedOrders[0].ticket).toEqual(a);
  expect(displayedOrders[0].voids).toEqual([canceled]);
});

test('numbers sort descending inside the opening day without moving legacy receipts', () => {
  const earlier = { ...a, number: 12, openedAt: '2027-01-02-12-50-00-00' };
  const later = { ...a, id: 'later', number: 11 };
  const legacy = { id: 'legacy', status: 'Cash', timestamp: '2027-01-02-12-55-00-00' };
  const { displayedOrders } = report([legacy], [], [later, b, earlier]);
  expect(displayedOrders.map(o => o.id)).toEqual(['b', 'a', 'legacy', 'later']);
});
