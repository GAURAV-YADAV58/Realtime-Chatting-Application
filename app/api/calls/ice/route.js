import { route, json } from '@/lib/http';
import { iceServers } from '@/lib/calls';

// The STUN / TURN servers the browser uses to connect a call (from CALL_ICE_SERVERS, else a public STUN server).
export const GET = route(async () => json({ iceServers: iceServers() }));
