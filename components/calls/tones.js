// Call sounds made with WebAudio (no files): the incoming ringtone and the soft ringback the caller hears.
// startTone(kind) starts a repeating pattern and returns a function that stops it at once.
// Browsers may keep audio silent until the page has been clicked once; that is fine.

let ctx = null;

function audioContext() {
  ctx ||= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

// [start s, length s, frequencies Hz] inside one cycle.
const PATTERNS = {
  // A light three-note chime, twice, every 3 s.
  ring: {
    every: 3000,
    gain: 0.14,
    notes: [
      [0, 0.18, [659.25]],
      [0.2, 0.18, [783.99]],
      [0.4, 0.32, [987.77]],
      [0.95, 0.18, [659.25]],
      [1.15, 0.18, [783.99]],
      [1.35, 0.32, [987.77]],
    ],
  },
  // The classic two-tone ringback, quiet: 1.2 s on, then a pause.
  ringback: { every: 4000, gain: 0.05, notes: [[0, 1.2, [440, 480]]] },
};

export function startTone(kind) {
  const pattern = PATTERNS[kind];
  let c;
  let master;
  try {
    c = audioContext();
    master = c.createGain();
    master.gain.value = pattern.gain;
    master.connect(c.destination);
  } catch {
    return () => {};
  }

  const play = () => {
    try {
      const t0 = c.currentTime + 0.05;
      for (const [at, len, freqs] of pattern.notes) {
        const start = t0 + at;
        const env = c.createGain();
        env.gain.setValueAtTime(0.0001, start);
        env.gain.linearRampToValueAtTime(1, start + 0.03);
        env.gain.setValueAtTime(1, start + Math.max(0.04, len - 0.08));
        env.gain.exponentialRampToValueAtTime(0.0001, start + len);
        env.connect(master);
        for (const f of freqs) {
          const osc = c.createOscillator();
          osc.type = 'sine';
          osc.frequency.value = f;
          osc.connect(env);
          osc.start(start);
          osc.stop(start + len + 0.02);
        }
      }
    } catch {
      // The audio device went away: stay silent.
    }
  };

  play();
  const timer = setInterval(play, pattern.every);
  return () => {
    clearInterval(timer);
    try {
      master.disconnect();
    } catch {
      // Already disconnected.
    }
  };
}
