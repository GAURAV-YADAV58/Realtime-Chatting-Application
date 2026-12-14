import { route, json } from '@/lib/http';
import { q } from '@/lib/db';
import { imageUrl } from '@/lib/chat';
import { uploadImage, STICKER_TYPES } from '@/lib/images';

const MAX_STICKER_BYTES = 2 * 1024 * 1024;
const shape = (imageId) => ({ imageId, url: imageUrl(imageId) });

// Your own sticker collection, newest first.
export const GET = route(async ({ user }) => {
  const { rows } = await q('select image_id from user_stickers where user_id = $1 order by created_at desc', [user.id]);
  return json({ stickers: rows.map((r) => shape(r.image_id)) });
});

export const POST = route(async ({ req, user }) => {
  const { imageId } = await uploadImage(req, user.id, MAX_STICKER_BYTES, STICKER_TYPES);
  await q('insert into user_stickers (user_id, image_id) values ($1, $2)', [user.id, imageId]);
  return json({ sticker: shape(imageId) }, 201);
});
