/**
 * One running probe shared by every caller, its answer reused for `ttlMs`.
 * A failed probe is not kept.
 */
export function sharedProbe(run, ttlMs = 2_000, now = Date.now) {
  let running = null;
  let last = null;
  return () => {
    if (running) return running;
    if (last && now() - last.at < ttlMs) return Promise.resolve(last.value);
    running = Promise.resolve()
      .then(run)
      .then((value) => {
        last = { at: now(), value };
        return value;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
}
