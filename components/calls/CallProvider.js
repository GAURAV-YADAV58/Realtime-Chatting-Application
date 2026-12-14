'use client';
// 1:1 voice and video calls (docs/CALLS.md). The server only rings and relays signalling; media goes browser to
// browser over WebRTC (DTLS-SRTP). Mounted inside the AppContext provider (components/ChatApp.js).
//
// useCalls() → { call, busy, startCall(conversation, 'voice'|'video') }
//
// One call at a time, in phases:
//   outgoing: calling → ringing → connecting → active → ended
//   incoming: incoming → connecting → active → ended
// 'ended' shows "Call ended · 2:31" / "No answer" / "Declined" / "Busy" for a moment, then the call is gone.
// Every exit path goes through teardown(): tracks stopped, peer connection closed, timers, tones and the
// notification cleared. Socket listeners live in an effect and are removed with it.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../AppContext';
import { api } from '../api';
import { durationLabel, otherMember } from '../format';
import { loadPrefs } from '../prefs';
import { startTone } from './tones';
import { countCameras, getMedia, mediaError, openCamera, stopStream } from './media';
import { RemoteAudio } from './ui';
import CallScreen from './CallScreen';
import IncomingCall from './IncomingCall';
import CallBar from './CallBar';

const CallContext = createContext(null);
export const useCalls = () => useContext(CallContext);

const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
const ACK_MS = 10000;
const ENDED_MS = 1600; // how long "Call ended · 2:31" stays
const CONNECT_MS = 30000; // answered, but no media path found
const LOST_MS = 15000; // "Reconnecting…" this long ends the call
const RING_GUARD_MS = 60000; // the server's own timeout is 45 s; this only covers a lost "call:ended"

const OFFLINE = 'You are offline. Check your connection and try again.';
const NO_ANSWER_FROM_SERVER = 'The server did not answer. Try again.';
const COULD_NOT_CONNECT = 'The call could not connect. One of you may be on a network that blocks calls.';

const plainSdp = (d) => ({ type: d.type, sdp: d.sdp });

function loadIce() {
  return api('/api/calls/ice')
    .then((d) => (Array.isArray(d?.iceServers) && d.iceServers.length ? d.iceServers : DEFAULT_ICE))
    .catch(() => DEFAULT_ICE);
}

function createEngine(live, setCall) {
  let call = null; // what the screens show (mirrors React state, readable at once)
  let r = null; // the current call's resources
  let closeTimer = null;

  const put = (next) => {
    call = next;
    setCall(next);
  };
  const patch = (p) => call && put({ ...call, ...p });
  // An await may outlive its call: after one, only carry on while the same call is still running.
  const alive = (mine) => !!mine && r === mine && mine.live;

  function emit(event, payload) {
    return new Promise((resolve) => {
      const s = live.current.socket;
      if (!s?.connected) return resolve({ ok: false, error: OFFLINE });
      s.timeout(ACK_MS).emit(event, payload, (err, res) =>
        resolve(err || !res ? { ok: false, error: NO_ANSWER_FROM_SERVER } : res),
      );
    });
  }

  function signal(data) {
    const s = live.current.socket;
    if (call?.id && s?.connected) s.emit('call:signal', { callId: call.id, data }, () => {});
  }

  function timer(name, ms, fn) {
    if (!r) return;
    clearTimeout(r.timers.get(name));
    r.timers.set(name, setTimeout(fn, ms));
  }
  function untimer(name) {
    if (!r) return;
    clearTimeout(r.timers.get(name));
    r.timers.delete(name);
  }
  function stopTone() {
    if (!r) return;
    r.tone?.();
    r.tone = null;
  }
  function closeNote() {
    if (!r) return;
    try {
      r.note?.close();
    } catch {
      // Already gone.
    }
    r.note = null;
  }

  // ---------- Life cycle ----------

  function begin(fields) {
    clearTimeout(closeTimer);
    teardown();
    r = {
      live: true,
      ice: Promise.resolve(DEFAULT_ICE),
      pc: null,
      local: null,
      remote: null,
      camTrack: null,
      screenTrack: null,
      videoSender: null,
      queue: [], // signals that came before the peer connection existed
      candidates: [], // remote ICE candidates that came before the remote description
      early: [], // events for my outgoing call that came before its callId
      chain: Promise.resolve(), // signals are applied one after another
      tone: null,
      note: null,
      timers: new Map(),
      restarted: false,
    };
    put({
      id: null,
      startedAt: 0,
      reconnecting: false,
      muted: false,
      cameraOff: false,
      noCamera: false,
      sharing: false,
      shareStream: null,
      canSwitch: false,
      facing: 'user',
      minimized: false,
      answered: false,
      peerMedia: {},
      local: null,
      remote: null,
      endedText: '',
      tick: 0,
      ...fields,
    });
  }

  function teardown() {
    const x = r;
    if (!x) return;
    x.live = false;
    x.tone?.();
    x.tone = null;
    x.timers.forEach((t) => clearTimeout(t));
    x.timers.clear();
    try {
      x.note?.close();
    } catch {
      // Already gone.
    }
    x.note = null;
    if (x.pc) {
      const pc = x.pc;
      pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // Already closed.
      }
      x.pc = null;
    }
    stopStream(x.local);
    x.camTrack?.stop();
    x.screenTrack?.stop();
    x.local = x.remote = x.camTrack = x.screenTrack = x.videoSender = null;
  }

  function close() {
    clearTimeout(closeTimer);
    teardown();
    r = null;
    put(null);
  }

  function finish(text) {
    if (!call) return;
    teardown();
    put({ ...call, phase: 'ended', endedText: text, reconnecting: false, local: null, remote: null, shareStream: null });
    clearTimeout(closeTimer);
    closeTimer = setTimeout(close, ENDED_MS);
  }

  // Something went wrong: say so in plain words, tell the server, close.
  function fail(message) {
    if (call?.id && call.phase !== 'ended') emit('call:end', { callId: call.id });
    live.current.showError(message);
    close();
  }

  function endedText(reason, duration) {
    const secs = duration || (call.startedAt ? Math.round((Date.now() - call.startedAt) / 1000) : 0);
    if (reason === 'busy') return 'Busy';
    if (reason === 'declined') return call.outgoing ? 'Declined' : 'Call ended';
    if (reason === 'missed') return call.outgoing ? 'No answer' : 'Missed call';
    if (reason === 'cancelled') return 'Missed call';
    return secs ? `Call ended · ${durationLabel(secs)}` : 'Call ended';
  }

  // The user (or an error) ends the call. `error` is shown as a toast; `text` replaces the ended line.
  function hangUp(error, text) {
    if (!call || call.phase === 'ended') return;
    if (call.phase === 'incoming') return decline();
    if (call.id) emit('call:end', { callId: call.id });
    if (typeof error === 'string') live.current.showError(error);
    // Cancelling my own call before anyone answered just closes it.
    if (call.outgoing && !call.startedAt && !error && !text) return close();
    finish(text || endedText('ended', 0));
  }

  // ---------- Media ----------

  function takeLocal(stream) {
    r.local = stream;
    r.camTrack = stream.getVideoTracks()[0] || null;
    const noCamera = call.type === 'video' && !r.camTrack;
    patch({ local: stream, noCamera, facing: r.camTrack?.getSettings?.().facingMode || 'user' });
    if (noCamera) live.current.showToast('No camera is available, so the other person will only hear you.');
    if (r.camTrack) {
      const mine = r;
      countCameras().then((n) => alive(mine) && patch({ canSwitch: n > 1 }));
    }
  }

  // My microphone / camera state, sent to the other side so it can show "muted" or my avatar.
  function sendMedia() {
    if (!call || call.phase !== 'active') return;
    signal({
      media: {
        muted: call.muted,
        cameraOff: call.type === 'video' && !call.sharing && (call.cameraOff || call.noCamera),
        sharing: call.sharing,
      },
    });
  }

  function toggleMute() {
    if (!r?.local || !call || call.phase === 'ended') return;
    const muted = !call.muted;
    r.local.getAudioTracks().forEach((t) => (t.enabled = !muted));
    patch({ muted });
    sendMedia();
  }

  function toggleCamera() {
    if (!r?.camTrack || !call || call.phase === 'ended') return;
    const cameraOff = !call.cameraOff;
    r.camTrack.enabled = !cameraOff;
    patch({ cameraOff });
    sendMedia();
  }

  async function switchCamera() {
    const mine = r;
    if (!mine?.camTrack || !call || call.sharing || mine.switching) return;
    mine.switching = true;
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      if (cams.length < 2 || !alive(mine)) return;
      const old = mine.camTrack;
      const current = old.getSettings().deviceId;
      const next = cams[(cams.findIndex((d) => d.deviceId === current) + 1) % cams.length];
      old.stop(); // many phones cannot open two cameras at once
      let track = await openCamera(next.deviceId).catch(() => null);
      if (!track) {
        track = await openCamera(current).catch(() => null);
        if (alive(mine)) live.current.showError('The other camera could not be opened.');
      }
      if (!alive(mine)) return track?.stop();
      if (!track) {
        mine.camTrack = null;
        await mine.videoSender?.replaceTrack(null).catch(() => {});
        if (alive(mine)) patch({ noCamera: true, canSwitch: false });
        return sendMedia();
      }
      track.enabled = !call.cameraOff;
      mine.camTrack = track;
      mine.local = new MediaStream([...mine.local.getAudioTracks(), track]);
      await mine.videoSender?.replaceTrack(track).catch(() => {});
      if (alive(mine)) patch({ local: mine.local, facing: track.getSettings().facingMode || 'user' });
    } catch {
      if (alive(mine)) live.current.showError('The camera could not be switched.');
    } finally {
      mine.switching = false;
    }
  }

  async function toggleShare() {
    if (call?.sharing) return stopShare();
    const mine = r;
    if (!mine?.videoSender || !call || call.phase !== 'active' || mine.picking) return;
    mine.picking = true;
    let screen;
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch (err) {
      mine.picking = false;
      // Closing the browser's picker is not an error.
      if (alive(mine) && err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
        live.current.showError('Screen sharing could not start.');
      }
      return;
    }
    mine.picking = false;
    const track = screen.getVideoTracks()[0];
    if (!alive(mine) || !track) return stopStream(screen);
    try {
      track.contentHint = 'detail';
    } catch {
      // Not supported: fine.
    }
    try {
      await mine.videoSender.replaceTrack(track);
    } catch {
      stopStream(screen);
      if (alive(mine)) live.current.showError('Screen sharing could not start.');
      return;
    }
    if (!alive(mine)) return stopStream(screen);
    mine.screenTrack = track;
    track.onended = () => stopShare(); // the browser's own "Stop sharing" button
    patch({ sharing: true, shareStream: screen });
    sendMedia();
  }

  async function stopShare() {
    const mine = r;
    const track = mine?.screenTrack;
    if (!track) return;
    mine.screenTrack = null;
    track.onended = null;
    track.stop();
    if (!alive(mine)) return;
    await mine.videoSender?.replaceTrack(mine.camTrack).catch(() => {});
    if (!alive(mine)) return;
    patch({ sharing: false, shareStream: null });
    sendMedia();
  }

  // ---------- Peer connection ----------

  async function createPc() {
    const mine = r;
    const iceServers = await mine.ice;
    if (!alive(mine)) return null;
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers });
    } catch {
      fail('Calls are not supported in this browser.');
      return null;
    }
    mine.pc = pc;
    for (const track of mine.local.getTracks()) {
      const sender = pc.addTrack(track, mine.local);
      if (track.kind === 'video') mine.videoSender = sender;
    }
    // A video caller without a camera still wants to see the other side.
    if (call.type === 'video' && call.outgoing && !mine.camTrack) pc.addTransceiver('video', { direction: 'recvonly' });

    pc.onicecandidate = (e) => {
      if (e.candidate && alive(mine)) signal({ candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      if (!alive(mine)) return;
      const others = (mine.remote?.getTracks() || []).filter((t) => t.id !== e.track.id);
      mine.remote = new MediaStream([...others, e.track]);
      // A remote camera that stops sending (muted) shows the avatar again.
      e.track.onmute = e.track.onunmute = e.track.onended = () => alive(mine) && patch({ tick: Date.now() });
      patch({ remote: mine.remote });
    };
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => onState(mine, pc);
    return pc;
  }

  function onState(mine, pc) {
    if (!alive(mine) || mine.pc !== pc) return;
    const ice = pc.iceConnectionState;
    const state = pc.connectionState || (ice === 'completed' ? 'connected' : ice);
    if (state === 'connected') {
      untimer('connect');
      untimer('lost');
      mine.restarted = false;
      if (call.phase !== 'active') {
        patch({ phase: 'active', startedAt: Date.now(), reconnecting: false });
        sendMedia();
      } else if (call.reconnecting) patch({ reconnecting: false });
    } else if (state === 'disconnected' || state === 'failed') {
      if (call.phase !== 'active') {
        if (state === 'failed') hangUp(COULD_NOT_CONNECT);
        return;
      }
      if (!call.reconnecting) patch({ reconnecting: true });
      // The caller made the offer, so the caller restarts ICE (once); the callee answers the new offer.
      if (state === 'failed' && call.outgoing && !mine.restarted) {
        mine.restarted = true;
        restartIce(mine, pc);
      }
      if (!mine.timers.has('lost')) timer('lost', LOST_MS, () => alive(mine) && hangUp('The connection was lost, so the call ended.'));
    }
  }

  async function restartIce(mine, pc) {
    try {
      const offer = await pc.createOffer({ iceRestart: true });
      if (!alive(mine)) return;
      await pc.setLocalDescription(offer);
      signal({ sdp: plainSdp(pc.localDescription) });
    } catch {
      // The "lost" timer ends the call.
    }
  }

  function run(mine, pc, data) {
    mine.chain = mine.chain
      .then(() => applySignal(mine, pc, data))
      .catch(() => {
        if (data.sdp && alive(mine)) hangUp(COULD_NOT_CONNECT);
      });
  }

  function flushQueue(mine, pc) {
    for (const d of mine.queue.splice(0)) run(mine, pc, d);
  }

  async function applySignal(mine, pc, data) {
    if (!alive(mine) || mine.pc !== pc) return;
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp);
      if (data.sdp.type === 'offer') {
        const answer = await pc.createAnswer();
        if (!alive(mine)) return;
        await pc.setLocalDescription(answer);
        signal({ sdp: plainSdp(pc.localDescription) });
      }
      for (const c of mine.candidates.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    } else if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
      else mine.candidates.push(data.candidate);
    }
  }

  // ---------- Actions ----------

  async function startCall(conv, type = 'voice') {
    const { me, people, socket, showError } = live.current;
    if (call && call.phase !== 'ended') return;
    if (!conv || conv.type !== 'direct' || conv.blocked) return;
    if (!socket?.connected) return showError(OFFLINE);
    const other = otherMember(conv, me.id);
    const peer = { ...other, ...people.find((p) => p.id === other?.id) };
    const kind = type === 'video' ? 'video' : 'voice';
    begin({ conversationId: conv.id, type: kind, peer, outgoing: true, phase: 'calling' });
    const mine = r;
    mine.ice = loadIce();

    // Ask for the microphone (and camera) before ringing anyone.
    let stream;
    try {
      stream = await getMedia(kind);
    } catch (err) {
      if (alive(mine)) fail(mediaError(err, kind));
      return;
    }
    if (!alive(mine)) return stopStream(stream);
    takeLocal(stream);

    const res = await emit('call:start', { conversationId: conv.id, type: kind });
    if (!alive(mine)) {
      if (res?.ok && res.callId) emit('call:end', { callId: res.callId });
      return;
    }
    if (!res?.ok) return res?.busy ? finish('Busy') : fail(res?.error || 'The call could not be started.');
    patch({ id: res.callId });
    timer('ring', RING_GUARD_MS, () => alive(mine) && (call.phase === 'calling' || call.phase === 'ringing') && hangUp(null, 'No answer'));
    for (const [name, payload] of mine.early.splice(0)) if (payload?.callId === res.callId) handlers[name](payload);
  }

  async function accept() {
    if (call?.phase !== 'incoming') return;
    const mine = r;
    const { id, type } = call;
    stopTone();
    closeNote();
    untimer('ring');
    patch({ phase: 'connecting', answered: true });
    let stream;
    try {
      stream = await getMedia(type);
    } catch (err) {
      if (alive(mine)) fail(mediaError(err, type));
      return;
    }
    if (!alive(mine)) return stopStream(stream);
    takeLocal(stream);
    // The connection exists before the answer, so the caller's offer (sent after call:accepted) finds it ready.
    const pc = await createPc();
    if (!pc || !alive(mine)) return;
    const res = await emit('call:accept', { callId: id });
    if (!alive(mine)) return;
    if (!res?.ok) return fail(res?.error || 'This call has already ended.');
    flushQueue(mine, pc);
    timer('connect', CONNECT_MS, () => alive(mine) && call.phase !== 'active' && hangUp(COULD_NOT_CONNECT));
  }

  function decline() {
    if (call?.phase !== 'incoming') return;
    emit('call:reject', { callId: call.id });
    close();
  }

  function minimize(on) {
    if (call) patch({ minimized: !!on });
  }

  // ---------- Server events ----------

  // My outgoing call has no callId until call:start answers; anything for it before then waits.
  function bufferEarly(name, p) {
    if (call?.outgoing && !call.id && call.phase !== 'ended' && r) {
      r.early.push([name, p]);
      return true;
    }
    return false;
  }

  function onIncoming(p) {
    // Already in a call (the server answers busy), or this call already rings here.
    if (!p?.callId || (call && call.phase !== 'ended')) return;
    const { people, conversations } = live.current;
    const from = { ...people.find((x) => x.id === p.from?.id), ...p.from };
    begin({ id: p.callId, conversationId: p.conversationId, type: p.type === 'video' ? 'video' : 'voice', peer: from, outgoing: false, phase: 'incoming' });
    const mine = r;
    mine.ice = loadIce();
    const prefs = loadPrefs();
    if (prefs.sound) mine.tone = startTone('ring');
    const locked = conversations?.find((c) => c.id === p.conversationId)?.locked;
    mine.note = notifyIncoming(locked ? null : from, call.type, prefs);
    timer('ring', RING_GUARD_MS, () => alive(mine) && call.phase === 'incoming' && close());
  }

  function onRinging(p) {
    if (bufferEarly('call:ringing', p)) return;
    if (!call || call.id !== p?.callId || call.phase !== 'calling') return;
    patch({ phase: 'ringing' });
    stopTone();
    r.tone = startTone('ringback');
  }

  async function onAccepted(p) {
    if (bufferEarly('call:accepted', p)) return;
    if (!call || call.id !== p?.callId || !call.outgoing || (call.phase !== 'calling' && call.phase !== 'ringing')) return;
    const mine = r;
    stopTone();
    untimer('ring');
    patch({ phase: 'connecting' });
    timer('connect', CONNECT_MS, () => alive(mine) && call.phase !== 'active' && hangUp(COULD_NOT_CONNECT));
    const pc = await createPc();
    if (!pc || !alive(mine)) return;
    flushQueue(mine, pc);
    try {
      const offer = await pc.createOffer();
      if (!alive(mine)) return;
      await pc.setLocalDescription(offer);
      signal({ sdp: plainSdp(pc.localDescription) });
    } catch {
      if (alive(mine)) hangUp(COULD_NOT_CONNECT);
    }
  }

  function onSignal(p) {
    if (bufferEarly('call:signal', p)) return;
    const data = p?.data;
    if (!call || call.id !== p?.callId || !data || call.phase === 'ended' || !r) return;
    if (data.media) {
      patch({ peerMedia: { muted: !!data.media.muted, cameraOff: !!data.media.cameraOff, sharing: !!data.media.sharing } });
      return;
    }
    if (!r.pc) return void r.queue.push(data);
    run(r, r.pc, data);
  }

  function onEnded(p) {
    if (bufferEarly('call:ended', p)) return;
    if (!call || call.id !== p?.callId || call.phase === 'ended') return;
    if (p.reason === 'answered-elsewhere') return close(); // I picked it up on another device
    finish(endedText(p.reason, Number(p.duration) || 0));
  }

  // The server ends a call whose socket drops; say so here too.
  function onDisconnect() {
    if (!call || call.phase === 'ended') return;
    if (call.phase === 'incoming') return close();
    if (call.id || call.phase !== 'calling') live.current.showError('You went offline, so the call ended.');
    finish(endedText('ended', 0));
  }

  const handlers = {
    'call:incoming': onIncoming,
    'call:ringing': onRinging,
    'call:accepted': onAccepted,
    'call:signal': onSignal,
    'call:ended': onEnded,
    disconnect: onDisconnect,
  };

  // Unmount (sign out, page change): end a live call; nothing is set on an unmounted component.
  function dispose() {
    if (call && call.id && call.phase !== 'ended' && call.phase !== 'incoming') live.current.socket?.emit('call:end', { callId: call.id }, () => {});
    clearTimeout(closeTimer);
    teardown();
    r = null;
    call = null;
  }

  return { startCall, accept, decline, hangUp, toggleMute, toggleCamera, switchCamera, toggleShare, minimize, dispose, handlers };
}

// A desktop notification for a ringing call while the tab is hidden (when the user turned notifications on).
// A locked chat never shows who is calling (peer = null).
function notifyIncoming(peer, type, prefs) {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return null;
  if (!prefs.notifications || typeof Notification === 'undefined' || Notification.permission !== 'granted') return null;
  try {
    const n = new Notification(peer?.name || 'Chat', {
      body: type === 'video' ? 'Incoming video call' : 'Incoming voice call',
      tag: 'chat-call',
      requireInteraction: true,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return n;
  } catch {
    return null; // e.g. Android Chrome only shows notifications from a service worker
  }
}

export default function CallProvider({ children }) {
  const app = useApp();
  const [call, setCall] = useState(null);
  const live = useRef(app);
  live.current = app;
  const [engine] = useState(() => createEngine(live, setCall));

  const socket = app?.socket;
  useEffect(() => {
    if (!socket) return undefined;
    const pairs = Object.entries(engine.handlers);
    pairs.forEach(([event, fn]) => socket.on(event, fn));
    return () => pairs.forEach(([event, fn]) => socket.off(event, fn));
  }, [socket, engine]);

  useEffect(() => engine.dispose, [engine]);

  const value = useMemo(() => ({ call, busy: !!call && call.phase !== 'ended', startCall: engine.startCall }), [call, engine]);
  const incoming = call && !call.outgoing && !call.answered;

  return (
    <CallContext.Provider value={value}>
      {children}
      {call &&
        (incoming ? (
          <IncomingCall call={call} actions={engine} />
        ) : call.minimized ? (
          <CallBar call={call} actions={engine} />
        ) : (
          <CallScreen call={call} me={app.me} actions={engine} />
        ))}
      {call?.remote && <RemoteAudio stream={call.remote} />}
    </CallContext.Provider>
  );
}
