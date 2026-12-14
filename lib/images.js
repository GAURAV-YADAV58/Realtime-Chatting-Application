import { q } from './db.js';
import { HttpError } from './errors.js';
import { readForm, formFile } from './http.js';

// Profile photos, group photos, status pictures and stickers (not encrypted: any signed-in user may see them).
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const STICKER_TYPES = ['image/png', 'image/webp', 'image/gif'];

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The type comes from the bytes, not from what the browser claimed, so /api/images only ever serves real pictures.
export function sniffImage(buf) {
  const head = (a, b) => buf.subarray(a, b).toString('latin1');
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG)) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && (head(0, 6) === 'GIF87a' || head(0, 6) === 'GIF89a')) return 'image/gif';
  if (buf.length >= 12 && head(0, 4) === 'RIFF' && head(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function saveImage(ownerId, data, types = IMAGE_TYPES) {
  const type = sniffImage(data);
  if (!type || !types.includes(type)) {
    throw new HttpError(400, `Choose a picture (${types.map((t) => t.slice(6).toUpperCase()).join(', ')}).`);
  }
  const { rows } = await q('insert into images (owner_id, mime_type, data) values ($1, $2, $3) returning id', [ownerId, type, data]);
  return rows[0].id;
}

// A multipart upload with one picture in the field "file": the new image id and the form (for other fields).
export async function uploadImage(req, ownerId, maxBytes, types = IMAGE_TYPES) {
  const form = await readForm(req, maxBytes);
  const imageId = await saveImage(ownerId, await formFile(form, maxBytes), types);
  return { imageId, form };
}

export async function readImage(id) {
  const { rows } = await q('select mime_type, data from images where id = $1', [id]);
  return rows[0] || null;
}

export async function deleteImage(id) {
  if (id) await q('delete from images where id = $1', [id]);
}
