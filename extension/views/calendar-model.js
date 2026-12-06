// Month grid for the control centre's calendar tile. Pure: no gi://, no resource:// imports.
// Mock (docs/mock.html, .cal): weeks start on Monday there; here the start day comes from the locale
// (Shell.util_get_week_start(), 0 = Sunday ... 6 = Saturday), passed in by the view.

const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'];
// Narrow weekday letters, Sunday first (index = JS getDay()).
const EN_WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// month: 0..11
export function daysInMonth(year, month) {
    return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
}

// Day of the week (0 = Sunday) of a date in the proleptic Gregorian calendar (Sakamoto), no Date needed.
export function weekdayOf(year, month, day) {
    const t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    const y = month < 2 ? year - 1 : year;
    return (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + t[month] + day) % 7;
}

const int = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo && v <= hi ? v : dflt);

/**
 * monthGrid({year, month, today, weekStart, monthNames, weekdayLetters})
 *   month 0..11; today: day of the month to mark, or 0/null; weekStart 0..6 (0 = Sunday, 1 = Monday).
 *   monthNames: 12 names (default English); weekdayLetters: 7 letters, Sunday first (default English).
 * -> {title, weekdays:[7 letters in display order], cells:[{day|null, col, row, weekend, today}],
 *     rows, offset}
 * Weekend = Saturday and Sunday, whatever column they fall in.
 */
export function monthGrid({year, month, today = null, weekStart = 1, monthNames = null, weekdayLetters = null} = {}) {
    year = int(year, 1, 9999, 2026);
    month = int(month, 0, 11, 0);
    weekStart = int(weekStart, 0, 6, 1);
    const names = Array.isArray(monthNames) && monthNames.length === 12 ? monthNames : EN_MONTHS;
    const letters = Array.isArray(weekdayLetters) && weekdayLetters.length === 7 ? weekdayLetters : EN_WEEKDAYS;
    const n = daysInMonth(year, month);
    const first = weekdayOf(year, month, 1);
    const offset = (first - weekStart + 7) % 7;
    const weekdays = [];
    for (let i = 0; i < 7; i++)
        weekdays.push(String(letters[(weekStart + i) % 7]).slice(0, 3));
    const cells = [];
    for (let i = 0; i < offset; i++)
        cells.push({day: null, col: i, row: 0, weekend: false, today: false});
    for (let d = 1; d <= n; d++) {
        const idx = offset + d - 1;
        const dow = (first + d - 1) % 7;
        cells.push({day: d, col: idx % 7, row: Math.floor(idx / 7), weekend: dow === 0 || dow === 6, today: d === today});
    }
    return {title: `${String(names[month]).slice(0, 24)} ${year}`, weekdays, cells, rows: Math.ceil((offset + n) / 7), offset};
}
