/**
 * How long the processor worked on this, in milliseconds. For "doesn't stop the server" checks: on a
 * busy computer the clock also counts the waiting for a turn, and says that quick code is slow.
 */
export async function work(fn: () => unknown): Promise<number> {
  const before = process.cpuUsage();
  await fn();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000;
}
