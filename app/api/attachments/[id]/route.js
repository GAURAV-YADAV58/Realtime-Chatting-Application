import { route, HttpError } from '@/lib/http';
import { q } from '@/lib/db';
import { requireMember } from '@/lib/chat';
import { UUID_RE } from '@/lib/validate';

// The bytes are encrypted in the browser, so they are always a plain download, never shown on this site;
// the real name and type are inside the message's encrypted payload.
export const GET = route(async ({ user, params }) => {
  if (!UUID_RE.test(params.id)) throw new HttpError(404, 'File not found.');
  const { rows } = await q('select conversation_id, data from attachments where id = $1', [params.id]);
  const file = rows[0];
  if (!file) throw new HttpError(404, 'File not found.');
  await requireMember(file.conversation_id, user.id);
  return new Response(file.data, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(file.data.length),
      'content-disposition': 'attachment; filename="encrypted.bin"',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
});
