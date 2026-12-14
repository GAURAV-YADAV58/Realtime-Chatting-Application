import { route, json, readJson, readForm, formFile, isMultipart } from '@/lib/http';
import { requireMember, listMessages, postUserMessage, MAX_FILE_BYTES } from '@/lib/chat';
import * as v from '@/lib/validate';

// Newest page, or ?before= older, ?after= newer, ?around= a window around one message.
export const GET = route(async ({ req, user, params }) => {
  const member = await requireMember(params.id, user.id);
  const sp = req.nextUrl.searchParams;
  return json(
    await listMessages(params.id, user.id, member.cleared_message_id, {
      before: v.optionalId(sp.get('before')),
      after: v.optionalId(sp.get('after')),
      around: v.optionalId(sp.get('around')),
      limit: sp.get('limit'),
    }),
  );
});

// JSON { kind: text|gif|sticker, envelope, replyToId?, forwarded? }, or multipart with kind=file, envelope
// (a JSON string), file (the bytes the browser already encrypted), replyToId?, forwarded?.
// The server stores what it cannot read; lib/e2ee.js checks the envelope names exactly the chat's members.
export const POST = route(async ({ req, user, params }) => {
  await requireMember(params.id, user.id);
  let fields;
  if (isMultipart(req)) {
    const form = await readForm(req, MAX_FILE_BYTES);
    fields = {
      kind: form.get('kind') || 'file',
      envelope: form.get('envelope'),
      file: await formFile(form, MAX_FILE_BYTES),
      replyToId: form.get('replyToId'),
      forwarded: form.get('forwarded') === 'true' || form.get('forwarded') === '1',
    };
  } else {
    const b = await readJson(req);
    fields = { kind: b.kind, envelope: b.envelope, file: null, replyToId: b.replyToId, forwarded: b.forwarded === true };
  }
  const message = await postUserMessage(user, params.id, { ...fields, replyToId: v.optionalId(fields.replyToId) ?? null });
  return json({ message }, 201);
});
