import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');

it('names every library that T-Cap is built from, with its licence', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string; license?: string; dev?: boolean; link?: boolean }> };
  const written = new Set(fs.readFileSync(path.join(ROOT, 'THIRD-PARTY-LICENSES.txt'), 'utf8').split(/\r?\n/));
  const missing = Object.entries(lock.packages)
    .filter(([where, p]) => where.includes('node_modules/') && !p.dev && !p.link)
    .map(([where, p]) => `${where.split('node_modules/').at(-1)} ${p.version} (${p.license})`)
    .filter((l) => !written.has(l));
  expect(missing, 'run: npm run licenses').toEqual([]);
});
