import { route, json } from '@/lib/http';
import { requireMember, setGroupAvatar } from '@/lib/chat';
import { uploadImage, deleteImage } from '@/lib/images';

const MAX_GROUP_PHOTO_BYTES = 5 * 1024 * 1024;

export const POST = route(async ({ req, user, params }) => {
  await requireMember(params.id, user.id);
  const { imageId } = await uploadImage(req, user.id, MAX_GROUP_PHOTO_BYTES);
  try {
    return json({ conversation: await setGroupAvatar(user, params.id, imageId) });
  } catch (err) {
    // Not allowed to change it after all: do not keep the uploaded picture.
    await deleteImage(imageId);
    throw err;
  }
});

export const DELETE = route(async ({ user, params }) => json({ conversation: await setGroupAvatar(user, params.id, null) }));
