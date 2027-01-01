/** Where the server listens, what people type to reach it, and what the tools it starts use. */
export function addresses(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT || 4317);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT has to be a number up to 65535, and it is “${env.PORT}”.`);
  const host = env.HOST || '127.0.0.1';
  const all = host === '0.0.0.0' || host === '::';
  /**
   * Tools that run on the server call T-Cap back. They stay on this computer for that: the public address
   * may lead through a proxy that wants a certificate they don't know, or not lead back here at all.
   */
  const localUrl = `http://${all ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host}:${port}`;
  const given = env.T_CAP_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (given && !/^https?:\/\/[^/?#\s]+$/i.test(given)) throw new Error(`T_CAP_PUBLIC_URL has to be the address people open, like https://tcap.example.com, with nothing after it. It is “${given}”.`);
  return { port, host, localUrl, publicUrl: given || localUrl };
}
