import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Admission } from "../admission.mjs";

test("expired and disconnected requests leave the queue and moves get the next slot", async () => {
  const gate = new Admission(2, 1, 20);
  const client = new EventEmitter();
  assert.equal(await gate.acquire(false, client), true);
  assert.equal(await gate.acquire(false, client), false); // queue deadline
  const disconnected = new EventEmitter();
  const pending = gate.acquire(false, disconnected);
  disconnected.emit("close");
  assert.equal(await pending, false);
  assert.equal(await gate.acquire(true, client), true);
  const ordinary = gate.acquire(false, client);
  const turn = gate.acquire(true, client);
  assert.equal(await gate.acquire(true, client), false); // turn queue full
  gate.release(false);
  assert.equal(await turn, true);
  gate.release(true);
  assert.equal(await ordinary, true);
  gate.release(true);
  gate.release(false);
  assert.equal(client.listenerCount("close"), 0);
});
