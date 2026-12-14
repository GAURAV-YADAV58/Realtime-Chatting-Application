import { NextResponse } from 'next/server';
import { SESSION_COOKIE, userFromToken } from './auth.js';
import { HttpError } from './errors.js';

export { HttpError };

export const json = (data, status = 200) => NextResponse.json(data, { status });

// The client's address as server.js determined it (never taken from a header the client controls).
export const clientIp = (req) => req.headers.get('x-client-ip') || 'unknown';

// Every API handler goes through here: a same-site check on writes, the signed-in user,
// awaited route params, and one plain-language error shape: { error: "..." }.
export function route(handler, { auth = true } = {}) {
  return async (req, ctx) => {
    try {
      if (!['GET', 'HEAD'].includes(req.method)) checkSameOrigin(req);
      let user = null;
      if (auth) {
        user = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
        if (!user) throw new HttpError(401, 'Please sign in again.');
      }
      const params = ctx?.params ? await ctx.params : {};
      return await handler({ req, user, params });
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  };
}

function checkSameOrigin(req) {
  const origin = req.headers.get('origin');
  if (!origin) return;
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  let originHost = null;
  try {
    originHost = new URL(origin).host;
  } catch {}
  if (originHost !== host) throw new HttpError(403, 'Request blocked: it came from another site.');
}

export async function readJson(req) {
  try {
    return (await req.json()) || {};
  } catch {
    throw new HttpError(400, 'The request was not valid JSON.');
  }
}

export const isMultipart = (req) => (req.headers.get('content-type') || '').startsWith('multipart/form-data');
const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;

// Uploads: an oversized body is refused from its declared length before any of it is read
// (1 MB of room for the other form fields, such as an encrypted envelope).
export async function readForm(req, maxFileBytes) {
  if (!isMultipart(req)) throw new HttpError(400, 'Send the file as a form upload.');
  if (Number(req.headers.get('content-length') || 0) > maxFileBytes + 1024 * 1024) {
    throw new HttpError(413, `Files can be at most ${mb(maxFileBytes)}.`);
  }
  try {
    return await req.formData();
  } catch {
    throw new HttpError(400, 'The upload could not be read. Please try again.');
  }
}

export async function formFile(form, maxFileBytes, name = 'file') {
  const file = form.get(name);
  if (!file || typeof file === 'string') throw new HttpError(400, 'Choose a file first.');
  if (file.size === 0) throw new HttpError(400, 'That file is empty.');
  if (file.size > maxFileBytes) throw new HttpError(413, `Files can be at most ${mb(maxFileBytes)}.`);
  return Buffer.from(await file.arrayBuffer());
}
