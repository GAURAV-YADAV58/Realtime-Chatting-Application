import { route, json, readJson, HttpError } from '@/lib/http';
import { q } from '@/lib/db';
import { imageUrl } from '@/lib/chat';
import { STICKER_TYPES } from '@/lib/images';
import * as v from '@/lib/validate';

// Save a sticker someone sent you into your own collection.
export const POST = route(async ({ req, user }) => {
  const b = await readJson(req);
  const imageId = v.uuid(b.imageId, 'Sticker');
  const { rows } = await q('select mime_type from images where id = $1', [imageId]);
  if (!rows[0] || !STICKER_TYPES.includes(rows[0].mime_type)) throw new HttpError(404, 'Sticker not found.');
  await q('insert into user_stickers (user_id, image_id) values ($1, $2) on conflict do nothing', [user.id, imageId]);
  return json({ sticker: { imageId, url: imageUrl(imageId) } });
});
