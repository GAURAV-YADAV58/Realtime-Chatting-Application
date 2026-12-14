'use client';
import { useState } from 'react';
import { initials } from './format';
import { UsersIcon } from './icons';

// A round picture: the photo when there is one, else initials on the person's colour (or a group icon).
export default function Avatar({ name, color, url, size = 44, online = false, group = false }) {
  const [failed, setFailed] = useState(null);
  const showImg = url && failed !== url;
  return (
    <span
      className={`avatar${group ? ' group' : ''}`}
      style={{ '--size': `${size}px`, background: showImg ? 'transparent' : color || (group ? '#64748b' : 'var(--accent)') }}
      aria-hidden="true"
    >
      {showImg ? (
        <img className="avatar-img" src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(url)} />
      ) : group ? (
        <UsersIcon size={Math.round(size * 0.45)} />
      ) : (
        initials(name)
      )}
      {online && <span className="avatar-dot" />}
    </span>
  );
}

// Reads an image file and gives back a JPEG Blob: a centred square of `size` px when square, else the whole picture
// scaled down so its longer side is at most `size` px. Used for profile/group photos (512 square) and status photos.
export async function resizeImage(file, { size = 512, square = true, quality = 0.9 } = {}) {
  const img = await loadImage(file);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error('That file is not a picture we can read.');
  let sx = 0, sy = 0, sw = w, sh = h, dw, dh;
  if (square) {
    const side = Math.min(w, h);
    sx = (w - side) / 2;
    sy = (h - side) / 2;
    sw = sh = side;
    dw = dh = Math.min(size, side);
  } else {
    const scale = Math.min(1, size / Math.max(w, h));
    dw = Math.round(w * scale);
    dh = Math.round(h * scale);
  }
  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // transparent PNGs become white, not black, in a JPEG
  ctx.fillRect(0, 0, dw, dh);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
  if (img.close) img.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('Could not prepare the picture.');
  return blob;
}

async function loadImage(file) {
  if (!file || !file.type?.startsWith('image/')) throw new Error('Choose a picture (PNG, JPEG, WebP or GIF).');
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Fall back to an <img> below (older Safari).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('That file is not a picture we can read.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
