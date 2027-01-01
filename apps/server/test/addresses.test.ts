import { expect, it } from 'vitest';
import { addresses } from '../src/lib/addresses.js';
import { childEnv } from '../src/lib/child-env.js';

it('a page can have another address than the one tools on this computer use', () => {
  expect(addresses({})).toEqual({ port: 4317, host: '127.0.0.1', localUrl: 'http://127.0.0.1:4317', publicUrl: 'http://127.0.0.1:4317' });
  expect(addresses({ HOST: '0.0.0.0', PORT: '80', T_CAP_PUBLIC_URL: 'https://tcap.acme.com/' })).toMatchObject({ localUrl: 'http://127.0.0.1:80', publicUrl: 'https://tcap.acme.com' });
  expect(addresses({ HOST: '::' }).localUrl).toBe('http://127.0.0.1:4317');
  expect(addresses({ HOST: '::1' }).localUrl).toBe('http://[::1]:4317');
  expect(addresses({ HOST: '10.0.0.5', PORT: '', T_CAP_PUBLIC_URL: '' })).toMatchObject({ localUrl: 'http://10.0.0.5:4317', publicUrl: 'http://10.0.0.5:4317' });
});

it('an address that can’t work is said at the start, not at the first sign-in', () => {
  for (const wrong of ['tcap.acme.com', 'https://acme.com/tcap', 'ftp://x', 'https://', 'https://a b']) expect(() => addresses({ T_CAP_PUBLIC_URL: wrong })).toThrow(/T_CAP_PUBLIC_URL has to be the address people open/);
  for (const wrong of ['http', '70000', '-1', '43.5']) expect(() => addresses({ PORT: wrong })).toThrow(/PORT has to be a number/);
});

it('a tool calls T-Cap back past the company’s proxy, and everything else through it', () => {
  const HTTPS_PROXY = 'http://proxy.acme.com:3128';
  expect(childEnv({}, { HTTPS_PROXY })).toEqual({ HTTPS_PROXY, NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1' });
  expect(childEnv({}, { HTTPS_PROXY, no_proxy: '.acme.com, localhost' })).toMatchObject({ NO_PROXY: '.acme.com,localhost,127.0.0.1,::1', no_proxy: '.acme.com,localhost,127.0.0.1,::1' });
  expect(childEnv({}, { HTTPS_PROXY, NO_PROXY: '*' })).toEqual({ HTTPS_PROXY, NO_PROXY: '*' });
  expect(childEnv({}, { PATH: '/bin' })).toEqual({ PATH: '/bin' });
});
