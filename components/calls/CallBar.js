'use client';
// A minimised call: a small floating bar (name, timer, mute, end) so the user can keep chatting. Tap it to return.
import Avatar from '../Avatar';
import { EndCallIcon, MicIcon, MicOffIcon } from './icons';
import { statusText, useElapsed } from './ui';

export default function CallBar({ call, actions }) {
  const secs = useElapsed(call.startedAt);
  const peer = call.peer || {};
  const name = peer.name || 'Unknown';
  const ended = call.phase === 'ended';

  return (
    <div className={`cl-bar${ended ? ' cl-ended' : ''}`} role="region" aria-label="Call in progress">
      <button type="button" className="cl-bar-main" onClick={() => actions.minimize(false)} aria-label={`Return to the call with ${name}`} title="Return to the call">
        <Avatar name={name} color={peer.avatarColor} url={peer.avatarUrl} size={34} />
        <span className="cl-bar-text">
          <strong>{name}</strong>
          <span className="cl-bar-status">{statusText(call, secs)}</span>
        </span>
      </button>
      {!ended && (
        <>
          <button
            type="button"
            className={`cl-bar-btn${call.muted ? ' on' : ''}`}
            onClick={() => actions.toggleMute()}
            aria-label={call.muted ? 'Unmute' : 'Mute'}
            aria-pressed={call.muted}
            title={call.muted ? 'Unmute' : 'Mute'}
          >
            {call.muted ? <MicOffIcon size={18} /> : <MicIcon size={18} />}
          </button>
          <button type="button" className="cl-bar-btn cl-bar-end" onClick={() => actions.hangUp()} aria-label="End call" title="End call">
            <EndCallIcon size={18} />
          </button>
        </>
      )}
    </div>
  );
}
