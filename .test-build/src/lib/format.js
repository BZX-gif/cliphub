"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatBytes = void 0;
exports.timeLeft = timeLeft;
exports.shortHash = shortHash;
exports.percent = percent;
var config_1 = require("./config");
Object.defineProperty(exports, "formatBytes", { enumerable: true, get: function () { return config_1.formatBytes; } });
/** "11h 42m", "9m 12s", "expired" — tuned for a 12 hour window. */
function timeLeft(iso, now = Date.now()) {
    const target = typeof iso === 'object' ? iso.getTime() : typeof iso === 'number' ? iso : new Date(iso).getTime();
    if (!Number.isFinite(target))
        return '—';
    const ms = target - now;
    if (ms <= 0)
        return 'expired';
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0)
        return `${hours}h ${String(minutes).padStart(2, '0')}m`;
    if (minutes > 0)
        return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    return `${seconds}s`;
}
function shortHash(hash, size = 10) {
    if (!hash)
        return '—';
    return `${hash.slice(0, size)}…${hash.slice(-4)}`;
}
function percent(value, total) {
    if (!total || total <= 0)
        return 0;
    return Math.max(0, Math.min(100, (value / total) * 100));
}
