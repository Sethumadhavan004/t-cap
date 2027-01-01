/** "in 3 h", "Wed 09:00", "2 h ago": close times relative, far ones by day. */
export function when(iso: string) {
  const t = Date.parse(iso);
  const diff = t - Date.now();
  const abs = Math.abs(diff);
  const rel = abs < 60e3 ? 'just now' : abs < 3600e3 ? `${Math.round(abs / 60e3)} min` : abs < 6 * 3600e3 ? `${Math.round(abs / 3600e3)} h` : '';
  if (rel === 'just now') return rel;
  if (rel) return diff > 0 ? `in ${rel}` : `${rel} ago`;
  return new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', ...(abs > 6 * 86400e3 ? { day: 'numeric', month: 'short' } : {}) });
}
