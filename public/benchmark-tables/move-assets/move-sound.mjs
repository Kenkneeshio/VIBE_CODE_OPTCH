// Original synthesized game audio. Times are milliseconds and pitches are Hz.
// Paper and air use filtered noise; the remaining instruments use oscillators.
const instruments = {
  paper: { noise: true, filter: "bandpass", q: 0.9, gain: 0.32, attack: 0.004 },
  air: { noise: true, filter: "lowpass", q: 0.6, gain: 0.22, attack: 0.018 },
  wood: { wave: "triangle", gain: 0.25, attack: 0.003 },
  drum: { wave: "sine", gain: 0.42, attack: 0.005 },
  bell: { wave: "sine", gain: 0.21, attack: 0.005 },
  reed: { wave: "triangle", gain: 0.17, attack: 0.014 },
};

function note(instrument, offset, pitch, duration, endPitch = pitch) {
  return { instrument, offset, pitch, duration, endPitch };
}

const paper = (...args) => note("paper", ...args);
const air = (...args) => note("air", ...args);
const wood = (...args) => note("wood", ...args);
const drum = (...args) => note("drum", ...args);
const bell = (...args) => note("bell", ...args);
const reed = (...args) => note("reed", ...args);

const scores = {
  ready: [wood(0, 490, 52), bell(52, 735, 135)],
  coin: [bell(0, 1670, 110, 1860), bell(23, 2410, 120), wood(106, 860, 45)],
  rps: [wood(0, 430, 52), wood(62, 430, 52), bell(123, 645, 95)],
  rock: [drum(0, 270, 145, 77), wood(5, 475, 48, 205), air(30, 1050, 80, 270)],
  paper: [paper(0, 850, 100, 2700), paper(78, 2500, 111, 750)],
  scissors: [paper(0, 3200, 42, 1600), bell(5, 1890, 49, 1490), paper(88, 2900, 43, 1400), bell(92, 1680, 55, 1270)],
  first: [reed(0, 390, 90), bell(75, 780, 160)],
  deal: [paper(0, 2750, 65, 950), paper(73, 2550, 70, 850), wood(118, 285, 42)],
  keep: [paper(0, 1250, 46), wood(33, 438, 75), bell(59, 650, 95)],
  mulligan: [paper(0, 2000, 62, 720), paper(51, 820, 68, 2400), wood(124, 420, 68)],
  draw: [paper(0, 600, 120, 2900), wood(80, 700, 46, 520)],
  shuffle: [paper(0, 2700, 46, 900), paper(38, 1300, 55), paper(80, 2550, 60, 740), paper(127, 1600, 45)],
  refresh: [air(0, 550, 170, 2400), bell(46, 495, 100), bell(108, 743, 135)],
  don: [wood(0, 425, 64, 328), bell(28, 840, 90), wood(90, 560, 76)],
  attach: [wood(0, 790, 37), reed(23, 240, 96, 535), bell(89, 800, 92)],
  play: [paper(0, 1700, 62, 580), drum(34, 262, 92, 128), wood(39, 620, 45)],
  stage: [wood(0, 370, 65, 220), drum(46, 155, 160, 84), reed(78, 277, 145)],
  event: [air(0, 550, 140, 2800), reed(31, 650, 105, 910), bell(110, 1230, 120)],
  attack: [air(0, 450, 90, 2250), drum(57, 255, 140, 74), wood(62, 680, 42, 360)],
  block: [wood(0, 300, 76, 170), bell(4, 910, 120, 744), drum(11, 240, 109, 134)],
  counter: [wood(0, 595, 50), wood(49, 890, 55), bell(84, 1190, 110, 1000)],
  damage: [drum(0, 275, 123, 66), air(3, 1700, 62, 300), wood(35, 320, 45, 134)],
  life: [drum(0, 150, 108, 90), drum(104, 157, 110, 99), reed(118, 435, 145)],
  trigger: [bell(0, 690, 105), bell(39, 1035, 120), bell(89, 1380, 150)],
  ko: [wood(0, 620, 45, 315), drum(10, 255, 165, 57), air(66, 1500, 176, 155)],
  trash: [paper(0, 2600, 80, 1250), paper(63, 1700, 104, 410), wood(113, 211, 57, 150)],
  rest: [wood(0, 515, 52), reed(28, 412, 120, 196)],
  active: [wood(0, 315, 50), reed(26, 346, 112, 690)],
  power: [drum(0, 120, 125, 180), reed(24, 310, 135, 620), bell(111, 932, 105)],
  effect: [reed(0, 495, 108, 580), bell(52, 695, 100), bell(99, 875, 120)],
  choose: [wood(0, 630, 46), bell(17, 816, 69)],
  reveal: [paper(0, 700, 118, 2700), bell(80, 898, 155), bell(105, 1347, 127)],
  search: [paper(0, 960, 48), paper(48, 1320, 45), bell(99, 686, 112)],
  return: [paper(0, 2250, 125, 570), reed(38, 720, 105, 440), wood(115, 295, 64)],
  pass: [wood(0, 410, 51), wood(54, 290, 55)],
  turn: [wood(0, 330, 80), reed(41, 494, 118), bell(129, 659, 155)],
  forfeit: [reed(0, 493, 137), reed(100, 348, 125), drum(190, 184, 175, 98)],
  victory: [bell(0, 495, 130), reed(78, 622, 144), bell(156, 742, 160), bell(246, 990, 235)],
};

export const SOUND_FAMILIES = Object.freeze(Object.keys(scores));
const MAX_SIMULTANEOUS_CUES = 6;
const HISTORY_SIZE = 128;

function browserContext() {
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  return Context ? new Context({ latencyHint: "interactive" }) : null;
}

// A repeatable noise source keeps the paper sounds consistent across seats.
function makeNoise(context) {
  const length = Math.ceil(context.sampleRate * 0.4);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let seed = 19723;
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    samples[i] = seed / 2147483648 - 1;
  }
  return buffer;
}

function createVoice(context, master, noise, entry, now) {
  const instrument = instruments[entry.instrument];
  const start = now + entry.offset / 1000;
  const end = start + entry.duration / 1000;
  const envelope = context.createGain();
  let source, filter, frequency;
  if (instrument.noise) {
    source = context.createBufferSource();
    source.buffer = noise;
    filter = context.createBiquadFilter();
    filter.type = instrument.filter;
    filter.Q.value = instrument.q;
    frequency = filter.frequency;
    source.connect(filter).connect(envelope);
  } else {
    source = context.createOscillator();
    source.type = instrument.wave;
    frequency = source.frequency;
    source.connect(envelope);
  }
  frequency.setValueAtTime(entry.pitch, start);
  frequency.exponentialRampToValueAtTime(entry.endPitch, end);
  envelope.gain.setValueAtTime(0.0001, start);
  envelope.gain.exponentialRampToValueAtTime(instrument.gain, start + instrument.attack);
  envelope.gain.exponentialRampToValueAtTime(0.0001, end);
  envelope.connect(master);
  source.start(start);
  source.stop(end + 0.003);
  return {
    source,
    disconnect() {
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
    },
  };
}

function boundedVolume(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
}

/** Unlock on a user gesture. Human, replay and AI actions can then use play(). */
export function createMoveSound({ muted = false, volume = 0.55, contextFactory = browserContext } = {}) {
  let context, master, noise, disposed = false;
  let level = boundedVolume(volume, 0.55);
  let silent = Boolean(muted);
  const recent = new Set();
  const cues = new Set();

  function stop(cue) {
    cues.delete(cue);
    for (const voice of cue) {
      voice.source.onended = null;
      voice.source.stop(context.currentTime);
      voice.disconnect();
    }
    cue.clear();
  }

  function updateGain() {
    if (!master) return;
    const target = silent ? 0 : level;
    master.gain.setTargetAtTime(target, context.currentTime, 0.006);
  }

  return {
    get volume() { return level; },
    get muted() { return silent; },
    setVolume(value) {
      level = boundedVolume(value, level);
      if (level === 0) for (const cue of cues) stop(cue);
      updateGain();
    },
    setMuted(value) {
      silent = Boolean(value);
      if (silent) for (const cue of cues) stop(cue);
      updateGain();
    },
    async unlock() {
      if (disposed) return false;
      try {
        if (!context) {
          context = contextFactory();
          if (!context) return false;
          master = context.createGain();
          master.gain.value = silent ? 0 : level;
          master.connect(context.destination);
          noise = makeNoise(context);
        }
        if (context.state !== "running") await context.resume();
        return context.state === "running";
      } catch {
        return false;
      }
    },
    play(family, eventId) {
      if (disposed || silent || level === 0 || context?.state !== "running") return false;
      if (!Object.hasOwn(scores, family)) return false;
      if (eventId !== undefined && eventId !== null) {
        const key = family + "\0" + eventId;
        if (recent.has(key)) return false;
        recent.add(key);
        if (recent.size > HISTORY_SIZE) recent.delete(recent.values().next().value);
      }
      if (cues.size >= MAX_SIMULTANEOUS_CUES) stop(cues.values().next().value);
      const cue = new Set();
      const now = context.currentTime;
      cues.add(cue);
      for (const entry of scores[family]) {
        const voice = createVoice(context, master, noise, entry, now);
        cue.add(voice);
        voice.source.onended = () => {
          voice.disconnect();
          cue.delete(voice);
          if (cue.size === 0) cues.delete(cue);
        };
      }
      return true;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const cue of cues) stop(cue);
      recent.clear();
      master?.disconnect();
      if (context && context.state !== "closed") await context.close();
    },
  };
}
