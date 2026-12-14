'use client';
// A ringing call: full screen on phones, a card in the top corner on wider screens.
// After a missed or cancelled ring it shows "Missed call" for a moment, then goes away.
import Avatar from '../Avatar';
import { LockIcon } from '../icons';
import { EndCallIcon, PhoneIcon, VideoIcon } from './icons';

export default function IncomingCall({ call, actions }) {
  const peer = call.peer || {};
  const name = peer.name || 'Unknown';
  const video = call.type === 'video';
  const ended = call.phase === 'ended';
  const TypeIcon = video ? VideoIcon : PhoneIcon;

  return (
    <div className={`cl-incoming${ended ? ' cl-ended' : ''}`} role="alertdialog" aria-labelledby="cl-in-name" aria-describedby="cl-in-sub">
      <div className="cl-in-who">
        <span className={`cl-avatar cl-in-avatar${ended ? '' : ' cl-pulse'}`}>
          <Avatar name={name} color={peer.avatarColor} url={peer.avatarUrl} size={56} />
        </span>
        <span className="cl-in-text">
          <strong id="cl-in-name" className="cl-in-name">
            {name}
          </strong>
          <span id="cl-in-sub" className="cl-in-sub">
            <TypeIcon size={15} /> {ended ? call.endedText : `Incoming ${video ? 'video' : 'voice'} call`}
          </span>
          <span className="cl-e2ee cl-in-e2ee">
            <LockIcon size={12} /> End-to-end encrypted
          </span>
        </span>
      </div>
      {!ended && (
        <div className="cl-in-actions">
          <span className="cl-in-action">
            <button type="button" className="cl-round cl-decline" onClick={() => actions.decline()} aria-label="Decline" title="Decline">
              <EndCallIcon size={26} />
            </button>
            <span aria-hidden="true">Decline</span>
          </span>
          <span className="cl-in-action">
            <button
              type="button"
              className="cl-round cl-accept"
              onClick={() => actions.accept()}
              aria-label={`Accept ${video ? 'video' : 'voice'} call`}
              title="Accept"
            >
              <TypeIcon size={26} />
            </button>
            <span aria-hidden="true">Accept</span>
          </span>
        </div>
      )}
    </div>
  );
}
