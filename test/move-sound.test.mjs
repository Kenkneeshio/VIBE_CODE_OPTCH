import assert from "node:assert/strict";
import test from "node:test";
import { createMoveSound, SOUND_FAMILIES } from "../public/benchmark-tables/move-assets/move-sound.mjs";

function audioParam() {
  const events = [];
  return {
    events, value: 1,
    setValueAtTime(value, time) { events.push(["set", value, time]); },
    exponentialRampToValueAtTime(value, time) { events.push(["ramp", value, time]); },
    setTargetAtTime(value, time, constant) { events.push(["target", value, time, constant]); },
  };
}

function audioNode(properties = {}) {
  return {
    ...properties,
    connect(node) { this.output = node; return node; },
    disconnect() { this.output = null; },
  };
}

function testContext() {
  const sources = [];
  function source(kind) {
    const node = audioNode({
      kind, frequency: audioParam(),
      start(time) { this.started = time; },
      stop(time) { this.stopped = time; },
    });
    sources.push(node);
    return node;
  }
  return {
    sources,
    destination: audioNode(), sampleRate: 44100, currentTime: 1, state: "suspended",
    createOscillator() { return source("oscillator"); },
    createBufferSource() { return source("noise"); },
    createBiquadFilter() { return audioNode({ Q: audioParam(), frequency: audioParam() }); },
    createGain() { return audioNode({ gain: audioParam() }); },
    createBuffer(_channels, size) { return { getChannelData: () => new Float32Array(size) }; },
    async resume() { this.state = "running"; },
    async close() { this.state = "closed"; },
  };
}

test("all move families schedule distinct, audible, short original scores", async () => {
  const context = testContext();
  const sound = createMoveSound({ contextFactory: () => context });
  await sound.unlock();
  const signatures = new Set();
  for (const family of ["rps", "rock", "paper", "scissors"]) assert.ok(SOUND_FAMILIES.includes(family));
  for (const family of SOUND_FAMILIES) {
    const first = context.sources.length;
    assert.equal(sound.play(family), true, family);
    const voices = context.sources.slice(first);
    assert.ok(voices.length > 0, family);
    const signature = voices.map(voice => {
      const filter = voice.kind === "noise" ? voice.output : null;
      const envelope = filter ? filter.output : voice.output;
      assert.ok(envelope.gain.events.some(e => e[1] >= 0.1), family);
      assert.ok(voice.started >= context.currentTime, family);
      assert.ok(voice.stopped > voice.started, family);
      assert.ok(voice.stopped - context.currentTime < 0.55, family);
      return [voice.kind, voice.type, filter?.type,
        (filter || voice).frequency.events, voice.started, voice.stopped];
    });
    signatures.add(JSON.stringify(signature));
    voices.forEach(voice => voice.onended());
    assert.ok(voices.every(voice => !voice.output));
  }
  assert.equal(signatures.size, SOUND_FAMILIES.length);
  assert.equal(sound.play("unregistered-type"), false);
});

test("browser gesture unlock, user settings and interrupted audio never queue stale moves", async () => {
  let created = 0;
  const context = testContext();
  const sound = createMoveSound({ volume: 2, contextFactory() { created++; return context; } });
  assert.equal(sound.volume, 1);
  assert.equal(sound.play("draw", "move-1"), false);
  assert.equal(created, 0);
  assert.equal(await sound.unlock(), true);
  assert.equal(context.sources.length, 0);
  assert.equal(sound.play("draw", "move-2"), true);
  assert.equal(sound.play("draw", "move-2"), false);
  assert.equal(sound.play("trigger", "move-2"), true);
  sound.setMuted(true);
  assert.ok(context.sources.every(s => !s.output));
  assert.equal(sound.play("reveal", 0), false);
  sound.setVolume(-3);
  sound.setMuted(false);
  assert.equal(sound.play("ready"), false);
  sound.setVolume(0.25);
  const boundary = context.sources.length;
  context.state = "interrupted";
  assert.equal(sound.play("attack"), false);
  assert.equal(await sound.unlock(), true);
  assert.equal(context.sources.length, boundary);
  assert.equal(sound.play("block"), true);
  assert.equal(created, 1);
  await sound.dispose();
  assert.equal(context.state, "closed");
  assert.equal(await sound.unlock(), false);
  assert.equal(sound.play("effect"), false);
});

test("rapid AI moves bound active voices, and unavailable Web Audio leaves gameplay usable", async () => {
  const context = testContext();
  const sound = createMoveSound({ contextFactory: () => context });
  await sound.unlock();
  for (let move = 0; move < 140; move++) assert.equal(sound.play("victory", move), true);
  assert.ok(context.sources.filter(node => node.output).length <= 24);
  assert.equal(sound.play("victory", 139), false);
  await sound.dispose();
  assert.ok(context.sources.every(node => !node.output));
  const unavailable = createMoveSound({ contextFactory: () => null });
  assert.equal(await unavailable.unlock(), false);
  assert.equal(unavailable.play("turn"), false);
  await unavailable.dispose();
});
