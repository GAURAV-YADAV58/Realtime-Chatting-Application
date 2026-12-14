import { route, json } from '@/lib/http';
import { deleteSession, userFromToken, sessionIdOf, SESSION_COOKIE } from '@/lib/auth';
import { disconnectSessions } from '@/lib/realtime';

export const POST = route(
  async ({ req }) => {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    const user = await userFromToken(token);
    await deleteSession(token);
    // A socket is authenticated once, when it connects: close this device's sockets too.
    if (user) await disconnectSessions(user.id, { only: sessionIdOf(token) });
    const res = json({ ok: true });
    res.cookies.delete(SESSION_COOKIE);
    return res;
  },
  { auth: false },
);
