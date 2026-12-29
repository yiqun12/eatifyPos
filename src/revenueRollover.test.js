/** @jest-environment node */
import { format } from 'date-fns';
import { watchBusinessDay } from './revenueDates';

test('an open register rolls at 05:00, catches up on resume and stops on unmount', () => {
    global.window = new EventTarget();
    global.document = new EventTarget();
    jest.useFakeTimers('modern');
    const days = [];
    jest.setSystemTime(new Date('2026-12-31T12:59:59.000Z'));
    const stop = watchBusinessDay('America/Los_Angeles', day => days.push(format(day, 'yyyy-MM-dd')));
    try {
        expect(days).toEqual(['2026-12-30']);
        jest.advanceTimersByTime(1000);
        expect(days).toEqual(['2026-12-30', '2026-12-31']);
        jest.setSystemTime(new Date('2027-01-03T14:00:00.000Z'));
        window.dispatchEvent(new Event('pageshow'));
        expect(days[2]).toBe('2027-01-03');
        expect(jest.getTimerCount()).toBe(1);
        stop();
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
        jest.advanceTimersByTime(86400000);
        expect(days).toHaveLength(3);
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        stop();
        jest.useRealTimers();
        delete global.window;
        delete global.document;
    }
});
