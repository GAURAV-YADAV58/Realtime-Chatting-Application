import { route, HttpError } from '@/lib/http';
import { readImage } from '@/lib/images';
import { UUID_RE } from '@/lib/validate';

// Profile and group photos, status pictures and stickers: any signed-in user. An image never changes
// (a new photo is a new id), so the browser may keep it.
export const GET = route(async ({ params }) => {
  const img = UUID_RE.test(params.id) ? await readImage(params.id) : null;
  if (!img) throw new HttpError(404, 'Picture not found.');
  return new Response(img.data, {
    headers: {
      'content-type': img.mime_type,
      'content-length': String(img.data.length),
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
});
