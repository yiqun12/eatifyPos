/** @jest-environment node */
import { newOrder, orderLabel, readKitchen } from './serviceOrders';
import { openingPayments } from './openingRevenue';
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

describe('revenue follows the opening, without rewriting receipt times', () => {
  const from = '2027-01-01-13-00-00-00';
  const until = '2027-01-03-13-00-00-00';
  const session = { ...a, intents: ['pi_1'] };
  const late = { dateTime: payments[0].timestamp, total: 7, id: 'pi_none', posOrder: a };
  const card = { dateTime: payments[1].timestamp, total: 8, id: 'pi_1' };
  const receipts = new Map([
    ['cash', late], ['unpaid', { ...late, powerBy: 'Unpaid' }], ['card', card],
    ['new', { ...late, posOrder: b }], ['legacy', { ...late, posOrder: undefined }],
  ]);
  const window = (start, end) => openingPayments(receipts, [session, b], start, end);

  test('cross-day split, unpaid and intent-only card receipts all follow the same ticket', () => {
    const prev = window(from, b.openedAt);
    expect(prev.map(p => p.id)).toEqual(['cash', 'unpaid', 'card']);
    expect(prev.every(p => p.revenueAt === openedAt)).toBe(true);
    expect(prev[2]).toMatchObject({ dateTime: card.dateTime, intent_ID: card.id, posOrder: session });
    const result = report(prev, [], [session]);
    expect(result.displayedOrders).toHaveLength(1);
    expect(result.paidOrders.reduce((sum, p) => sum + p.total, 0)).toBe(22);
  });

  test('05:00 is inclusive for new openings and unlinked receipts keep their date', () => {
    const next = window(b.openedAt, until);
    expect(next.map(p => p.id)).toEqual(['new', 'legacy']);
    expect(next[1].revenueAt).toBe(late.dateTime);
    expect(window(from, until)).toHaveLength(5);
  });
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

describe('full card receipt after closing the same table', () => {
  const session = {
    id: 'opening', openedAt: '2026-12-31-23-59-00-00',
    intents: ['reader', 'split', 'retry'], fullCardIntents: ['reader', 'retry']
  };
  const cash = {
    posOrder: session, dateTime: session.openedAt, powerBy: 'Paid by Cash',
    status: 'succeeded', fullCheckout: true, metadata: { total: 5 }, id: 'pi_none'
  };
  const card = {
    id: 'reader', dateTime: '2027-01-01-13-02-00-00', powerBy: 'POS Machine',
    status: 'succeeded', metadata: { total: '5.00' }
  };
  const revenue = (rows, orders = [session]) =>
    openingPayments(new Map(rows.map((p, i) => ['doc' + i, p])), orders, '2026', '2027');

  test.each(['Paid by Cash', 'Unpaid'])('keeps %s and exposes the extra receipt in either arrival order', powerBy => {
    const payment = { ...cash, powerBy };
    for (const rows of [[payment, card], [card, payment]]) {
      const result = revenue(rows);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ powerBy, metadata: { total: 5 },
        additionalCards: [{ intent_ID: 'reader', dateTime: card.dateTime }] });
      expect(openingPayments(new Map([['p', card]]), [session], '2027', '2028')).toEqual([]);
    }
    expect(payment.additionalCards).toBeUndefined();
  });

  test('two full reader successes remain auditable without doubling sales', () => {
    const result = revenue([{ ...card, id: 'retry' }, card]);
    expect(result).toHaveLength(1);
    expect(result[0].additionalCards).toHaveLength(1);
  });

  test('legacy and split payments, another party and different totals are never folded into a full payment', () => {
    expect(revenue([cash, card], [{ ...session, fullCardIntents: [] }])).toHaveLength(2);
    expect(revenue([cash, { ...card, id: 'split' }])).toHaveLength(2);
    expect(revenue([{ ...cash, fullCheckout: false }, card])).toHaveLength(2);
    expect(revenue([cash, { ...card, posOrder: { ...session, id: 'other' } }])).toHaveLength(2);
    expect(revenue([cash, { ...card, metadata: { total: 6 } }])).toHaveLength(2);
    expect(revenue([cash, { ...card, status: 'pending' }])).toHaveLength(2);
    expect(revenue([{ ...cash, currency: 'cad' }, { ...card, currency: 'usd' }])).toHaveLength(2);
    expect(revenue([cash, { ...card, id: 'split' }, card])).toHaveLength(2);
  });
});

test('only compare a kitchen snapshot with its own party, keeping legacy baselines', () => {
  const prior = global.localStorage;
  const data = new Map([['shop-A-isSent', '[1]']]);
  global.localStorage = { getItem: key => data.get(key) || null };
  try {
    expect(readKitchen('shop-A')).toBe('[1]');
    data.set('shop-A-isSent-order', 'a');
    data.set('posOrder:shop-A', JSON.stringify({ id: 'a' }));
    expect(readKitchen('shop-A')).toBe('[1]');
    data.set('posOrder:shop-A', JSON.stringify({ nextId: 'b' }));
    expect(readKitchen('shop-A')).toBe('[]');
    data.set('posOrder:shop-A', JSON.stringify({ id: 'b' }));
    expect(readKitchen('shop-A')).toBe('[]');
  } finally {
    global.localStorage = prior;
  }
});
