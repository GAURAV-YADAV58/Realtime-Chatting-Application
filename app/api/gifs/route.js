import { route, json } from '@/lib/http';
import { searchGifs } from '@/lib/gifs';

// ?q= searches, no q shows trending; ?type=stickers for GIPHY stickers.
export const GET = route(async ({ req }) => {
  const sp = req.nextUrl.searchParams;
  return json(await searchGifs((sp.get('q') || '').trim().slice(0, 100), sp.get('type')));
});
