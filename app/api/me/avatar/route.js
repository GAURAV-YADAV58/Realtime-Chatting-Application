import { route, json } from '@/lib/http';
import { q } from '@/lib/db';
import { publicUser, selfUser } from '@/lib/chat';
import { uploadImage, deleteImage } from '@/lib/images';
import { emitAll } from '@/lib/realtime';

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

// The old picture is deleted, not kept: a profile has one photo.
async function setAvatar(user, imageId) {
  const { rows } = await q('update users set avatar_id = $2 where id = $1 returning *', [user.id, imageId]);
  if (user.avatar_id && user.avatar_id !== imageId) await deleteImage(user.avatar_id);
  emitAll('user:updated', publicUser(rows[0]));
  return json({ user: selfUser(rows[0]) });
}

export const POST = route(async ({ req, user }) => {
  const { imageId } = await uploadImage(req, user.id, MAX_AVATAR_BYTES);
  return setAvatar(user, imageId);
});

export const DELETE = route(async ({ user }) => setAvatar(user, null));
