import { route } from '@/lib/http';
import { gifMedia } from '@/lib/gifs';

export const GET = route(async ({ req }) => gifMedia(req.nextUrl.searchParams.get('u')));
