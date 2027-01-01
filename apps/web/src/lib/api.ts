/** Optional bearer token (only needed when the server sets T_CAP_TOKEN). */
export const getToken = () => localStorage.getItem('tcap.token') ?? '';
export const setToken = (t: string) => {
  localStorage.setItem('tcap.token', t);
  window.dispatchEvent(new Event('tcap:token'));
};
/** The token of this browser changed, in this tab or in another one. */
export const onToken = (fn: () => void) => {
  window.addEventListener('tcap:token', fn);
  window.addEventListener('storage', (e) => e.key === 'tcap.token' && fn());
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** What else the server said, e.g. `conflict`: what is already there. */
    public body?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** No answer from T-Cap: none at all, or a proxy that says so. It may be starting again. */
export const unheard = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status >= 502);
const reach = (url: string, init: RequestInit) =>
  fetch(url, init).catch((e) => {
    throw init.signal?.aborted ? e : new ApiError(0, 'T-Cap doesn’t answer. Check that it is still running, then try again.');
  });

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await reach(url, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) window.dispatchEvent(new Event('tcap:unauthorized'));
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText, data);
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
};

/** Read Server-Sent Events until they end. `heard` is called for everything that comes, also for the sign of life every 15 seconds. */
export async function frames<T>(body: ReadableStream<Uint8Array>, onFrame: (f: T) => void, heard?: () => void) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    heard?.();
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
      if (data) onFrame(JSON.parse(data));
    }
  }
}
