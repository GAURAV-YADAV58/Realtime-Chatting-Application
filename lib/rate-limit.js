// A small in-memory limiter for sign-in and sign-up. One app instance keeps its own counts;
// behind several instances, put the limit in the proxy instead.
const hits = (globalThis.__chatHits ??= new Map());

export function isLimited(key, max, windowMs) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt < now) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

export function clearLimit(key) {
  hits.delete(key);
}
