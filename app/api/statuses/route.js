import { route, json, readJson, isMultipart, HttpError } from '@/lib/http';
import { uploadImage, deleteImage } from '@/lib/images';
import { listStatuses, createStatus, STATUS_BACKGROUNDS, MAX_STATUS_TEXT, MAX_STATUS_CAPTION, MAX_STATUS_IMAGE_BYTES } from '@/lib/status';
import * as v from '@/lib/validate';

export const GET = route(async ({ user }) => json({ groups: await listStatuses(user.id) }));

// JSON { kind: "text", body, background } or multipart: file (a picture) and an optional caption "body".
export const POST = route(async ({ req, user }) => {
  if (isMultipart(req)) {
    const { imageId, form } = await uploadImage(req, user.id, MAX_STATUS_IMAGE_BYTES);
    try {
      const caption = form.get('body');
      const body = typeof caption === 'string' && caption.trim() ? v.text(caption, 'Caption', { max: MAX_STATUS_CAPTION }) : null;
      return json({ status: await createStatus(user.id, { kind: 'image', body, imageId }) }, 201);
    } catch (err) {
      await deleteImage(imageId);
      throw err;
    }
  }
  const b = await readJson(req);
  if (b.kind !== 'text') throw new HttpError(400, 'Choose a text or a picture status.');
  const body = v.text(b.body, 'Status text', { max: MAX_STATUS_TEXT });
  if (!STATUS_BACKGROUNDS.includes(b.background)) throw new HttpError(400, 'Choose one of the background colours.');
  return json({ status: await createStatus(user.id, { kind: 'text', body, background: b.background }) }, 201);
});
