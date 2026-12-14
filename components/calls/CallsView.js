'use client';
// The sidebar's Calls view: my recent calls from GET /api/calls, newest first. A row opens its chat; the button
// on the right calls back with the same type. It reloads when a new call-log message arrives.
import { useEffect, useState } from 'react';
import Avatar from '../Avatar';
import { useApp } from '../AppContext';
import { api } from '../api';
import { dayLabel, durationLabel, timeShort } from '../format';
import { useCalls } from './CallProvider';
import { callSummary } from './summary';
import { ArrowInIcon, ArrowOutIcon, PhoneIcon, VideoIcon } from './icons';

// "Today 10:42", "Yesterday 18:05", "12 Dec, 09:30".
function whenLabel(d) {
  const date = new Date(d);
  const day = dayLabel(date);
  if (day === 'Today' || day === 'Yesterday') return `${day} ${timeShort(date)}`;
  const opts = { day: 'numeric', month: 'short', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' };
  return `${date.toLocaleDateString([], opts)}, ${timeShort(date)}`;
}

export default function CallsView({ onOpen }) {
  const { me, socket, conversations } = useApp();
  const calls = useCalls();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let gone = false;
    api('/api/calls')
      .then((d) => {
        if (gone) return;
        setList(Array.isArray(d?.calls) ? d.calls : []);
        setError('');
      })
      .catch((err) => {
        if (gone) return;
        setList((l) => l || []);
        setError(err.message || 'Calls could not be loaded.');
      });
    return () => {
      gone = true;
    };
  }, [reload]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMessage = (m) => m?.kind === 'call' && setReload((n) => n + 1);
    socket.on('message:new', onMessage);
    return () => socket.off('message:new', onMessage);
  }, [socket]);

  if (!list) return <p className="sb-hint">Loading calls…</p>;
  if (error && !list.length) {
    return (
      <div className="empty-note sb-empty">
        <strong>Calls could not be loaded</strong>
        <span>{error}</span>
        <button type="button" className="btn primary small" onClick={() => setReload((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  }
  if (!list.length) {
    return (
      <div className="empty-note sb-empty">
        <strong>No calls yet</strong>
        <span>Start a voice or video call from any one-to-one chat.</span>
      </div>
    );
  }

  return (
    <ul className="sb-list">
      {list.map(({ message: m, conversationId, other }) => {
        const s = callSummary(m, me.id);
        const name = other?.name || 'Unknown';
        const conv = conversations.find((c) => c.id === conversationId);
        const Type = s.type === 'video' ? VideoIcon : PhoneIcon;
        const Arrow = s.outgoing ? ArrowOutIcon : ArrowInIcon;
        return (
          <li key={m.id} className="cl-hist-item">
            <button type="button" className="sb-row cl-hist-row" onClick={() => onOpen(conversationId)}>
              <Avatar name={name} color={other?.avatarColor} url={other?.avatarUrl} size={46} />
              <span className="row-text">
                <span className={`row-title${s.missed ? ' cl-missed-text' : ''}`}>{name}</span>
                <span className="row-sub cl-hist-sub">
                  <Arrow size={15} className={`cl-arrow${s.missed ? ' missed' : ''}`} />
                  <Type size={14} />
                  <span className="cl-hist-when">
                    <span className="sr-only">{s.label}, </span>
                    {whenLabel(m.createdAt)}
                    {s.duration > 0 ? ` · ${durationLabel(s.duration)}` : ''}
                  </span>
                </span>
              </span>
            </button>
            {conv && conv.type === 'direct' && !conv.blocked && calls && (
              <button
                type="button"
                className="icon-btn accent cl-hist-call"
                onClick={() => calls.startCall(conv, s.type)}
                disabled={calls.busy}
                aria-label={`${s.type === 'video' ? 'Video' : 'Voice'} call ${name}`}
                title="Call back"
              >
                <Type size={18} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
