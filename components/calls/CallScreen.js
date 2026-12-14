'use client';
// The call screen for outgoing and connected calls (incoming ringing is IncomingCall.js, minimised is CallBar.js).
// Voice: a big avatar with a gentle pulse, the name and the timer. Video: the other side full-bleed, my camera in a
// small mirrored picture-in-picture that can be dragged and snaps to a corner; the name, timer and controls fade
// after a few quiet seconds. Esc minimises; it never ends the call.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Avatar from '../Avatar';
import { LockIcon } from '../icons';
import { firstName } from '../format';
import { CameraOffIcon, EndCallIcon, MicIcon, MicOffIcon, MinimizeIcon, ScreenShareIcon, SwitchCameraIcon, VideoIcon } from './icons';
import { StreamVideo, statusText, useElapsed } from './ui';

const IDLE_MS = 3500;

export default function CallScreen({ call, me, actions }) {
  const secs = useElapsed(call.startedAt);
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef(null);
  const win = useRef(null);

  const video = call.type === 'video';
  const active = call.phase === 'active';
  const ended = call.phase === 'ended';
  const peer = call.peer || {};
  const name = peer.name || 'Unknown';
  const status = statusText(call, secs);

  const remoteTrack = call.remote?.getVideoTracks()[0];
  const remoteLive = video && active && !!remoteTrack && remoteTrack.readyState === 'live' && !remoteTrack.muted && !call.peerMedia?.cameraOff;
  const selfStream = call.sharing ? call.shareStream : call.local;
  const selfOn = !!selfStream?.getVideoTracks().length && (call.sharing || !call.cameraOff);
  const selfMirrored = !call.sharing && call.facing !== 'environment';
  // Before the other side answers, my own camera fills the screen (like WhatsApp).
  const selfFull = video && !active && !ended && selfOn;
  const showPip = video && !selfFull && !ended && !!call.local;
  const canFade = remoteLive && !call.reconnecting;
  const canShare =
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && !!window.matchMedia?.('(pointer: fine)').matches;

  // Esc minimises; captured first so a dialog behind the call does not close as well.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      actions.minimize(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [actions]);

  useEffect(() => {
    win.current?.focus();
  }, []);

  function wake() {
    setIdle(false);
    clearTimeout(idleTimer.current);
    if (canFade) idleTimer.current = setTimeout(() => setIdle(true), IDLE_MS);
  }
  useEffect(() => {
    wake();
    return () => clearTimeout(idleTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canFade]);

  return (
    <div
      className={`cl-screen${video ? ' cl-is-video' : ''}${idle && canFade ? ' cl-idle' : ''}${ended ? ' cl-ended' : ''}`}
      onPointerMove={wake}
      onPointerDown={wake}
      onKeyDown={wake}
    >
      <div className="cl-window" ref={win} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`${video ? 'Video' : 'Voice'} call with ${name}`}>
        {video && call.remote && (
          <StreamVideo stream={call.remote} className={`cl-remote${call.peerMedia?.sharing ? ' cl-fit' : ''}`} gone={!remoteLive} />
        )}
        {selfFull && <StreamVideo stream={selfStream} className="cl-self-full" mirrored={selfMirrored} />}
        {(remoteLive || selfFull) && <div className="cl-shade" aria-hidden="true" />}

        <header className="cl-top">
          <button type="button" className="cl-icon" onClick={() => actions.minimize(true)} aria-label="Minimise call" title="Minimise (Esc)">
            <MinimizeIcon />
          </button>
          <div className="cl-top-mid">
            {remoteLive && (
              <>
                <strong className="cl-top-name">{name}</strong>
                <span className="cl-top-status">
                  {status}
                  {call.peerMedia?.muted && (
                    <>
                      {' · '}
                      <MicOffIcon size={12} /> muted
                    </>
                  )}
                </span>
              </>
            )}
            <span className="cl-e2ee">
              <LockIcon size={12} /> End-to-end encrypted
            </span>
          </div>
          <span className="cl-icon-space" aria-hidden="true" />
        </header>

        {remoteLive ? (
          <div className="cl-fill" />
        ) : (
          <div className="cl-center">
            <span className={`cl-avatar${ended ? '' : ' cl-pulse'}`}>
              <Avatar name={name} color={peer.avatarColor} url={peer.avatarUrl} size={128} />
            </span>
            <h2 className="cl-name">{name}</h2>
            <p className="cl-status" aria-live={active ? 'off' : 'polite'}>
              {status}
            </p>
            {active && call.peerMedia?.muted && (
              <p className="cl-note">
                <MicOffIcon size={14} /> {firstName(peer)} is muted
              </p>
            )}
            {active && video && call.peerMedia?.cameraOff && <p className="cl-note">Camera off</p>}
          </div>
        )}

        {showPip && <Pip stream={selfStream} mirrored={selfMirrored} off={!selfOn} me={me} />}

        <div className="cl-controls" role="toolbar" aria-label="Call controls">
          <Ctl on={call.muted} label={call.muted ? 'Unmute' : 'Mute'} onClick={() => actions.toggleMute()} disabled={ended}>
            {call.muted ? <MicOffIcon size={22} /> : <MicIcon size={22} />}
          </Ctl>
          {video && (
            <Ctl
              on={call.cameraOff || call.noCamera}
              label={call.noCamera ? 'No camera' : call.cameraOff ? 'Turn camera on' : 'Turn camera off'}
              onClick={() => actions.toggleCamera()}
              disabled={ended || call.noCamera}
            >
              {call.cameraOff || call.noCamera ? <CameraOffIcon size={22} /> : <VideoIcon size={22} />}
            </Ctl>
          )}
          {video && call.canSwitch && (
            <Ctl label="Switch camera" onClick={() => actions.switchCamera()} disabled={ended || call.sharing || call.cameraOff}>
              <SwitchCameraIcon size={22} />
            </Ctl>
          )}
          {video && canShare && !call.noCamera && (
            <Ctl on={call.sharing} label={call.sharing ? 'Stop sharing' : 'Share screen'} onClick={() => actions.toggleShare()} disabled={!active}>
              <ScreenShareIcon size={22} />
            </Ctl>
          )}
          <button
            type="button"
            className="cl-ctl cl-end"
            onClick={() => actions.hangUp()}
            disabled={ended}
            aria-label={active ? 'End call' : 'Cancel call'}
            title={active ? 'End call' : 'Cancel call'}
          >
            <EndCallIcon size={24} />
          </button>
        </div>
      </div>
    </div>
  );
}

function Ctl({ on, label, children, ...rest }) {
  return (
    <button type="button" className={`cl-ctl${on ? ' on' : ''}`} aria-label={label} title={label} aria-pressed={on === undefined ? undefined : !!on} {...rest}>
      {children}
    </button>
  );
}

// My picture-in-picture: drag it anywhere, it snaps to the nearest corner when let go.
function Pip({ stream, mirrored, off, me }) {
  const el = useRef(null);
  const drag = useRef(null);
  const from = useRef(null);
  const [corner, setCorner] = useState('br');

  // After a corner change: start from where it was let go and glide into the corner.
  useLayoutEffect(() => {
    const node = el.current;
    const prev = from.current;
    if (!node || !prev) return;
    from.current = null;
    node.style.transform = '';
    const now = node.getBoundingClientRect();
    node.style.transition = 'none';
    node.style.transform = `translate(${prev.left - now.left}px, ${prev.top - now.top}px)`;
    node.getBoundingClientRect(); // apply it before animating back
    node.style.transition = '';
    node.style.transform = '';
  }, [corner]);

  const down = (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    el.current.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
    el.current.style.transition = 'none';
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    el.current.style.transform = `translate(${e.clientX - d.x}px, ${e.clientY - d.y}px)`;
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    const node = el.current;
    const box = node.getBoundingClientRect();
    const area = node.parentElement.getBoundingClientRect();
    const v = box.top + box.height / 2 < area.top + area.height / 2 ? 't' : 'b';
    const h = box.left + box.width / 2 < area.left + area.width / 2 ? 'l' : 'r';
    const next = v + h;
    if (next === corner) {
      node.style.transition = '';
      node.style.transform = '';
      return;
    }
    from.current = { left: box.left, top: box.top };
    setCorner(next);
  };

  return (
    <div
      ref={el}
      className={`cl-pip cl-${corner}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      title="Your video (drag to move)"
    >
      {off ? (
        <span className="cl-pip-off">
          <Avatar name={me?.name} color={me?.avatarColor} url={me?.avatarUrl} size={44} />
          <CameraOffIcon size={16} />
        </span>
      ) : (
        <StreamVideo stream={stream} className="cl-pip-video" mirrored={mirrored} />
      )}
    </div>
  );
}
