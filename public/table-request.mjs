// The server emits Retry-After when admission fails before running the move.
export async function requestTable(send, notify = () => {}) {
  for (let retry = 0; ; retry++) {
    const response = await send();
    const delay = response.headers.get("Retry-After");
    if (
      response.status !== 503 ||
      delay === null ||
      !/^\d+$/.test(delay) ||
      retry >= 3
    )
      return response;
    const ms = Number(delay) * 1000;
    if (!Number.isSafeInteger(ms) || ms > 10000) return response;
    notify();
    await response.body?.cancel();
    await new Promise((resolve) =>
      setTimeout(resolve, ms + Math.floor(Math.random() * 250)),
    );
  }
}
