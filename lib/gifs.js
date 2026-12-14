import { HttpError } from './errors.js';

// GIF and sticker search through GIPHY. The browser never talks to GIPHY itself: search goes through
// /api/gifs and every picture through /api/gifs/media, so GIPHY never learns who is looking at what.
const API = 'https://api.giphy.com/v1';
const MEDIA_RE = /^https:\/\/media\d*\.giphy\.com\//;
const MEDIA_HOST_RE = /^media\d*\.giphy\.com$/;

const proxied = (url) => `/api/gifs/media?u=${encodeURIComponent(url)}`;

function shapeGif(g) {
  const big = g?.images?.fixed_height;
  const small = g?.images?.fixed_height_small || big;
  if (!big?.url || !small?.url || !MEDIA_RE.test(big.url) || !MEDIA_RE.test(small.url)) return null;
  return {
    id: String(g.id),
    title: String(g.title || ''),
    url: proxied(big.url),
    previewUrl: proxied(small.url),
    width: Number(big.width) || 0,
    height: Number(big.height) || 0,
  };
}

// Trending when there is no search text. Without GIPHY_API_KEY the picker simply shows GIFs as off.
export async function searchGifs(query, type) {
  const key = process.env.GIPHY_API_KEY;
  if (!key) return { enabled: false, results: [] };
  const kind = type === 'stickers' ? 'stickers' : 'gifs';
  const params = new URLSearchParams({ api_key: key, limit: '24', rating: 'pg-13' });
  if (query) params.set('q', query);
  let data;
  try {
    const res = await fetch(`${API}/${kind}/${query ? 'search' : 'trending'}?${params}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`GIPHY ${res.status}`);
    data = (await res.json()).data;
  } catch (err) {
    console.error('gifs', err.message);
    throw new HttpError(502, 'GIFs could not be loaded right now. Please try again.');
  }
  return { enabled: true, results: (Array.isArray(data) ? data : []).map(shapeGif).filter(Boolean) };
}

// Only GIPHY's media servers are fetched (never an address the client makes up), and redirects are refused.
export function checkMediaUrl(u) {
  let url = null;
  try {
    url = typeof u === 'string' && MEDIA_RE.test(u) ? new URL(u) : null;
  } catch {}
  if (!url || url.protocol !== 'https:' || !MEDIA_HOST_RE.test(url.hostname) || url.username || url.password || url.port) {
    throw new HttpError(400, 'That is not a GIPHY picture.');
  }
  return url.href;
}

export async function gifMedia(u) {
  const href = checkMediaUrl(u);
  let res;
  try {
    res = await fetch(href, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch {
    throw new HttpError(502, 'This GIF could not be loaded.');
  }
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !/^(image|video)\//.test(type)) throw new HttpError(502, 'This GIF could not be loaded.');
  const headers = {
    'content-type': type,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=604800, immutable',
  };
  // fetch() unpacks a compressed body, so the upstream length is only right when nothing was compressed.
  const length = res.headers.get('content-length');
  if (length && !res.headers.get('content-encoding')) headers['content-length'] = length;
  return new Response(res.body, { headers });
}
