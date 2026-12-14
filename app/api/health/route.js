import { q } from '@/lib/db';

export async function GET() {
  await q('select 1');
  return Response.json({ ok: true });
}
