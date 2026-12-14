import { cookies } from 'next/headers';
import { SESSION_COOKIE, userFromToken } from './auth.js';

// The signed-in user for a server component, or null.
export async function currentUser() {
  return userFromToken((await cookies()).get(SESSION_COOKIE)?.value);
}
