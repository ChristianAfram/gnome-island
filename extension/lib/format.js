// Text formatting for the island. Pure: no gi://, no resource:// imports.

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const pad2 = n => String(n).padStart(2, '0');

/**
 * Clock text. `time` is a Date, epoch ms, or {hour, minute}. format: '12h' -> '3:42', '24h' -> '15:42'.
 * Follows org.gnome.desktop.interface clock-format values ('12h' | '24h').
 */
export function formatClock(time, format = '12h') {
    let hour, minute;
    if (time instanceof Date) {
        hour = time.getHours();
        minute = time.getMinutes();
    } else if (isNum(time)) {
        const d = new Date(time);
        hour = d.getHours();
        minute = d.getMinutes();
    } else if (time && isNum(time.hour) && isNum(time.minute)) {
        hour = time.hour;
        minute = time.minute;
    } else {
        return '';
    }
    hour = ((Math.trunc(hour) % 24) + 24) % 24;
    minute = ((Math.trunc(minute) % 60) + 60) % 60;
    if (format === '24h')
        return `${pad2(hour)}:${pad2(minute)}`;
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    return `${h12}:${pad2(minute)}`;
}

/**
 * Duration text: '0:05', '12:34', '1:02:03'. Negative or invalid -> '0:00'.
 * ceil: round partial seconds up (countdowns show 0:01 until truly done).
 */
export function formatDuration(ms, {ceil = false} = {}) {
    if (!isNum(ms) || ms <= 0)
        return '0:00';
    const total = ceil ? Math.ceil(ms / 1000) : Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0)
        return `${h}:${pad2(m)}:${pad2(s)}`;
    return `${m}:${pad2(s)}`;
}

const UNITS = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];

// Byte sizes in decimal units like GNOME (g_format_size): '512 B', '12.3 MB'.
export function formatBytes(bytes) {
    if (!isNum(bytes) || bytes < 0)
        return '0 B';
    if (bytes < 1000)
        return `${Math.round(bytes)} B`;
    let v = bytes;
    let i = 0;
    while (v >= 1000 && i < UNITS.length - 1) {
        v /= 1000;
        i++;
    }
    // Rounding can produce 1000.0 kB; move up a unit then.
    if (Number(v.toFixed(1)) >= 1000 && i < UNITS.length - 1) {
        v /= 1000;
        i++;
    }
    return `${v.toFixed(1)} ${UNITS[i]}`;
}

export function formatRate(bytesPerSecond) {
    return `${formatBytes(bytesPerSecond)}/s`;
}

// Percent text from 0..100 ('42%'); pass {fraction: true} for 0..1 input.
export function formatPercent(value, {fraction = false} = {}) {
    if (!isNum(value))
        return '';
    const p = fraction ? value * 100 : value;
    return `${Math.round(Math.min(100, Math.max(0, p)))}%`;
}
