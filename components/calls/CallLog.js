'use client';
// A call-log message in the chat (kind 'call'): a compact bubble on the caller's side with the call's icon,
// "Voice call" / "Missed voice call" / "No answer" / "Declined" / "Busy", its length, the time and "Call back".
import { durationLabel, timeShort } from '../format';
import { useCalls } from './CallProvider';
import { callSummary } from './summary';
import { ArrowInIcon, ArrowOutIcon, PhoneIcon, VideoIcon } from './icons';

export default function CallLog({ m, conv, me, highlight }) {
  const calls = useCalls();
  const s = callSummary(m, me.id);
  const Icon = s.type === 'video' ? VideoIcon : PhoneIcon;
  const Arrow = s.outgoing ? ArrowOutIcon : ArrowInIcon;
  const canCall = !!calls && conv?.type === 'direct' && !conv.blocked;

  return (
    <div className={`cp-row ${s.outgoing ? 'mine' : 'theirs'} first${highlight ? ' cp-flash' : ''}`} data-mid={m.id}>
      <div className="cp-col">
        <div className={`cl-log${s.missed ? ' missed' : ''}`}>
          <span className="cl-log-icon">
            <Icon size={18} />
          </span>
          <span className="cl-log-text">
            <span className="cl-log-label">{s.label}</span>
            <span className="cl-log-sub">
              <Arrow size={13} className={`cl-arrow${s.missed ? ' missed' : ''}`} />
              <span className="sr-only">{s.outgoing ? 'Outgoing call,' : 'Incoming call,'}</span>
              {s.duration > 0 && <span>{durationLabel(s.duration)} ·</span>}
              <time dateTime={m.createdAt}>{timeShort(m.createdAt)}</time>
            </span>
          </span>
          {canCall && (
            <button type="button" className="cl-log-back" onClick={() => calls.startCall(conv, s.type)} disabled={calls.busy}>
              Call back
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
