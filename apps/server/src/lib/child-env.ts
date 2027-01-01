/**
 * The environment T-Cap gives the programs it starts: harness CLIs (Claude Code, Codex, Gemini
 * CLI) and stdio MCP servers.
 *
 * Why not just `process.env`: the server's environment holds T_CAP_TOKEN (the break-glass admin
 * key), T_CAP_SECRET_KEY (which decrypts every stored secret) and every provider API key. A
 * harness CLI runs shell commands chosen by a model, and an MCP server is often a package
 * fetched from npm; either one could read and leak all of it. So a child gets only what a
 * program needs to start and find its own config, plus the variables T-Cap sets for it.
 *
 * Operators who need more (a proxy, a CA bundle under another name, a tool's own login
 * variable) can list extra names in T_CAP_CHILD_ENV, comma-separated.
 */
const BASE = [
  // finding programs and the user's own config/login files
  'PATH', 'PATHEXT', 'HOME', 'USER', 'USERNAME', 'LOGNAME', 'SHELL',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
  // temp dirs, locale, terminal
  'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'COLORTERM', 'NO_COLOR',
  // networking that corporate machines depend on
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_USE_ENV_PROXY',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE',
];
const PREFIXES = ['LC_', 'XDG_'];

/** Never passed on, even if an operator lists them: T-Cap's own keys stay inside T-Cap. */
const NEVER = /^T_CAP_/i;

export function childEnv(extra: Record<string, string | undefined> = {}, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const wanted = new Set([...BASE, ...(source.T_CAP_CHILD_ENV ?? '').split(',').map((s) => s.trim()).filter(Boolean)].map((k) => k.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    const up = k.toUpperCase();
    if ((wanted.has(up) || PREFIXES.some((p) => up.startsWith(p))) && !NEVER.test(k)) out[k] = v;
  }
  // A company's proxy is for the way out. T-Cap itself is on this computer, and tools call it back.
  if (['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].some((k) => out[k])) {
    for (const k of ['NO_PROXY', 'no_proxy']) {
      const has = (out[k] ?? out[k === 'NO_PROXY' ? 'no_proxy' : 'NO_PROXY'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!has.includes('*')) out[k] = [...new Set([...has, 'localhost', '127.0.0.1', '::1'])].join(',');
    }
  }
  // What T-Cap sets on purpose (a route's API key, the gateway token) goes in last and wins;
  // `undefined` means "make sure this is not set".
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}
