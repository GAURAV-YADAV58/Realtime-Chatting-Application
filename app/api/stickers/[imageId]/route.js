import { route, json } from '@/lib/http';
import { q } from '@/lib/db';
import * as v from '@/lib/validate';

// Removes it from your collection only: the picture stays, because stickers already sent still show it.
export const DELETE = route(async ({ user, params }) => {
  await q('delete from user_stickers where user_id = $1 and image_id = $2', [user.id, v.uuid(params.imageId, 'Sticker')]);
  return json({ ok: true });
});
