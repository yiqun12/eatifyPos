/** @jest-environment node */
import { isMonthRange, businessToday, revenueDayKey, revenueWindow, OPEN_TIME } from './revenueDates';
import { format } from 'date-fns';

const LA = 'America/Los_Angeles';
const day = (year, month, date) => new Date(year, month - 1, date);

test.each([
    ['2026-12-29T12:59:59.990Z', '2026-12-28'],
    ['2026-12-29T13:00:00.000Z', '2026-12-29'],
    ['2027-01-01T12:59:00.000Z', '2026-12-31'],
    ['2027-01-01T13:00:00.000Z', '2027-01-01'],
    ['2026-03-08T11:59:00.000Z', '2026-03-07'],
    ['2026-11-01T12:59:00.000Z', '2026-10-31'],
])('business date of %s', (instant, expected) => {
    expect(format(businessToday(LA, Date.parse(instant)), 'yyyy-MM-dd')).toEqual(expected);
});

test.each([
    [day(2026, 12, 29), '2026-12-29-13-00-00-00', '2026-12-30-13-00-00-00'],
    [day(2026, 3, 7), '2026-03-07-13-00-00-00', '2026-03-08-12-00-00-00'],
    [day(2026, 10, 31), '2026-10-31-12-00-00-00', '2026-11-01-13-00-00-00'],
    [day(2024, 2, 29), '2024-02-29-13-00-00-00', '2024-03-01-13-00-00-00'],
])('uses the next calendar cutoff for %s', (start, from, until) => {
    expect(revenueWindow(start, null, OPEN_TIME, OPEN_TIME, LA)).toEqual({ from, until });
});

test('custom end dates have an exclusive end time in store time', () => {
    expect(revenueWindow(day(2026, 12, 29), day(2026, 12, 29), '07-30', '20-30', 'America/New_York'))
        .toEqual({ from: '2026-12-29-12-30-00-00', until: '2026-12-30-01-30-00-00' });
});

test('the chart and daily window use the same cutoff', () => {
    expect(revenueDayKey('2026-12-28-12-59-59-99', LA)).toBe('12/27/26');
    expect(revenueDayKey('2026-12-28-13-00-00-00', LA)).toBe('12/28/26');
    expect(revenueDayKey('2026-03-08-11-59-59-99', LA)).toBe('3/7/26');
    expect(revenueDayKey('2026-11-01-12-59-59-99', LA)).toBe('10/31/26');
});

test.each([
    [1, '2026-02-01-13-00-00-00', 130, 150],
    [3, '2026-04-01-12-00-00-00', 150, 180],
])('the first %i month(s) include opening-day sales and exclude the next period', (months, until, oldTotal, expected) => {
    const start = day(2026, 1, 1);
    const end = day(2026, months + 1, 1);
    const window = revenueWindow(start, end, OPEN_TIME, OPEN_TIME, LA);
    expect(window).toEqual({ from: '2026-01-01-13-00-00-00', until });
    const receipts = [
        ['2026-01-01-16-00-00-00', 50],
        ['2026-01-15-20-00-00-00', 100],
        ['2026-02-01-16-00-00-00', 30],
        ['2026-04-01-15-00-00-00', 20],
    ];
    const total = ({from, until}) => receipts
        .filter(([stamp]) => stamp >= from && stamp < until)
        .reduce((sum, [, amount]) => sum + amount, 0);
    expect(total(revenueWindow(start, end, '10-00', '10-00', LA))).toBe(oldTotal);
    expect(total(window)).toBe(expected);
});

test.each([
    [day(2024, 2, 1), day(2024, 3, 1), true],
    [day(2026, 12, 1), day(2027, 1, 1), true],
    [day(2026, 1, 1), null, false],
    [day(2026, 1, 1), day(2026, 4, 1), false],
    [day(2026, 12, 1), day(2026, 12, 2), false],
    [day(2026, 12, 2), day(2027, 1, 1), false],
])('recognizes full month ranges from %s to %s', (start, end, expected) => {
    expect(isMonthRange(start, end)).toBe(expected);
});
