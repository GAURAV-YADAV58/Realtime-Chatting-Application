// Reading a call-log message (kind 'call', body = JSON {type, status, duration}, senderId = the caller).
// Shared by the chat bubble, the chat-list preview and the Calls view, so they always say the same thing.
import { durationLabel } from '../format';

const STATUSES = ['ended', 'missed', 'declined', 'busy'];

export function parseCall(m) {
  let b = {};
  try {
    b = JSON.parse(m?.body || '{}') || {};
  } catch {
    b = {};
  }
  return {
    type: b.type === 'video' ? 'video' : 'voice',
    status: STATUSES.includes(b.status) ? b.status : 'ended',
    duration: Math.max(0, Math.round(Number(b.duration) || 0)),
  };
}

// { type, status, duration, outgoing (I called), missed (red: they called and I did not answer), label }
export function callSummary(m, meId) {
  const { type, status, duration } = parseCall(m);
  const outgoing = m?.senderId === meId;
  // A call that found me busy on another call is a missed call for me (the caller sees "Busy").
  const missed = !outgoing && (status === 'missed' || status === 'busy');
  let label;
  if (status === 'ended') label = type === 'video' ? 'Video call' : 'Voice call';
  else if (missed) label = `Missed ${type} call`;
  else if (status === 'missed') label = 'No answer';
  else if (status === 'declined') label = 'Declined';
  else label = 'Busy';
  return { type, status, duration: status === 'ended' ? duration : 0, outgoing, missed, label };
}

// The chat-list line: "Missed voice call", "Video call · 2:31", "Declined video call", "You: Busy".
export function callPreview(m, meId) {
  const s = callSummary(m, meId);
  const Kind = s.type === 'video' ? 'Video' : 'Voice';
  let text;
  if (s.status === 'ended') text = s.duration ? `${Kind} call · ${durationLabel(s.duration)}` : `${Kind} call`;
  else if (s.missed) text = `Missed ${s.type} call`;
  else if (s.status === 'missed') text = `${Kind} call · No answer`;
  else if (s.status === 'declined') text = `Declined ${s.type} call`;
  else text = 'Busy';
  return s.outgoing ? `You: ${text}` : text;
}
