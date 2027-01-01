import moment from 'moment-timezone';
import { addDays, format } from 'date-fns';

export const OPEN_TIME = '05-00';

// Picker Dates carry calendar fields only. Interpret the wall clock in the store's zone.
export function revenueWindow(start, end, from, to, zone) {
    const edge = (date, clock) => moment.tz(
        format(date, 'yyyy-MM-dd') + ' ' + clock, 'YYYY-MM-DD HH-mm', zone
    ).utc().format('YYYY-MM-DD-HH-mm-ss-SS');
    return {
        from: edge(start, from),
        until: edge(end || addDays(start, 1), to),
    };
}

function businessDay(instant, zone) {
    const local = moment.tz(instant, zone);
    return local.hour() < 5 ? local.subtract(1, 'day') : local;
}

export function businessToday(zone, now = Date.now()) {
    const day = businessDay(now, zone);
    return new Date(day.year(), day.month(), day.date());
}

export function revenueDayKey(utcStamp, zone) {
    return businessDay(moment.utc(utcStamp, 'YYYY-MM-DD-HH-mm-ss-SS'), zone).format('M/D/YY');
}

export function watchBusinessDay(zone, update) {
    let timer;
    function check() {
        clearTimeout(timer);
        const now = Date.now();
        const today = businessToday(zone, now);
        update(today);
        const tomorrow = addDays(today, 1);
        const next = moment.tz(format(tomorrow, 'yyyy-MM-dd') + ' 05:00', 'YYYY-MM-DD HH:mm', zone);
        timer = setTimeout(check, Math.max(1, next.valueOf() - now));
    }
    check();
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', check);
    return () => {
        clearTimeout(timer);
        window.removeEventListener('focus', check);
        window.removeEventListener('pageshow', check);
        document.removeEventListener('visibilitychange', check);
    };
}

// Includes an equivalent range selected manually, but not quarterly reports.
export function isMonthRange(start, end) {
    return !!end && start.getDate() === 1 && end.getDate() === 1 &&
        (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth() === 1;
}
