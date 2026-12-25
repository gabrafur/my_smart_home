// One public validation at a time. Only sufficiently provisioned x64 WSL2
// development machines can use more than one isolated child in a suite.
import os from "node:os";

export function capacity({
  system = os.platform(), architecture = os.arch(), kernel = os.release(),
  cpus = os.availableParallelism(), free = os.freemem(), load = os.loadavg()[0],
  serial = process.env.VALIDATION_SERIAL === "1",
} = {}) {
  if (serial || system !== "linux" || architecture !== "x64" || !/microsoft.*WSL2/i.test(kernel)
      || !(cpus >= 8 && free >= 8 * 2 ** 30 && load < cpus / 2)) return 1;
  return Math.min(4, Math.floor(cpus / 3), Math.floor(free / (3 * 2 ** 30)));
}

// Stop assigning work on failure and drain all in-flight children before
// returning. The public validation lock must outlive every child.
export async function runPool(files, limit, run) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4) throw new Error('invalid worker count');
  const queue = [...files];
  let failure;
  async function worker() {
    while (!failure && queue.length) {
      const file = queue.shift();
      try { await run(file); }
      catch (error) { failure ??= new Error(`${file}: ${error?.message ?? error}`); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
  if (failure) throw failure;
}
