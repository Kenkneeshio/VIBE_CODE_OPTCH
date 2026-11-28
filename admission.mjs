/**
 * Limit work per web instance. Each lane has its own bounded waiting list.
 * One active slot stays available for turns when capacity is at least two.
 */
export class Admission {
  constructor(capacity, queueLimit, waitMs = 1000) {
    if (
      !Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      !Number.isSafeInteger(queueLimit) ||
      queueLimit < 0
    )
      throw Error("Invalid request capacity or queue limit.");
    this.capacity = capacity;
    this.queueLimit = queueLimit;
    this.waitMs = waitMs;
    this.active = 0;
    this.ordinaryActive = 0;
    this.turns = new Set();
    this.ordinary = new Set();
  }

  acquire(turn, res) {
    if (res.destroyed) return false;
    if (this.active < this.capacity && (turn || this.canStartOrdinary())) {
      this.start(turn);
      return true;
    }
    const lane = turn ? this.turns : this.ordinary;
    if (lane.size >= this.queueLimit) return false;
    return new Promise((resolve) => {
      const finish = (admitted) => {
        lane.delete(admit);
        clearTimeout(timer);
        res.off("close", cancel);
        if (admitted) this.start(turn);
        resolve(admitted);
      };
      const admit = () => finish(true);
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, this.waitMs);
      lane.add(admit);
      res.once("close", cancel);
    });
  }

  canStartOrdinary() {
    return this.ordinaryActive < Math.max(1, this.capacity - 1);
  }

  start(turn) {
    this.active++;
    if (!turn) this.ordinaryActive++;
  }

  release(turn) {
    this.active--;
    if (!turn) this.ordinaryActive--;
    const next =
      this.turns.values().next().value ||
      (this.canStartOrdinary() && this.ordinary.values().next().value);
    if (next) next();
  }
}
