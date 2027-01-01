/**
 * npm run licenses: writes THIRD-PARTY-LICENSES.txt, the licences of the libraries that end up in
 * what T-Cap builds. Run it after npm install, when a library was added or updated.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Only needed to build, but a part of it is in the result: its base styles. */
const ALSO = new Set(['tailwindcss']);

const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
const texts = new Map();
const without = [];
for (const [where, p] of Object.entries(lock.packages)) {
  const name = where.split('node_modules/').at(-1);
  if (!where.includes('node_modules/') || p.link || (p.dev && !ALSO.has(name))) continue;
  const dir = path.join(ROOT, where);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).sort() : [];
  const text = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n?/g, '\n').trim()).join('\n\n');
  if (!text) without.push(`${name} ${p.version} (${p.license})`);
  else texts.set(text, [...(texts.get(text) ?? []), `${name} ${p.version} (${p.license})`]);
}
const line = '-'.repeat(80);
const parts = [...texts].map(([text, who]) => [who.sort(), text]).sort((a, b) => (a[0][0] < b[0][0] ? -1 : 1));
fs.writeFileSync(
  path.join(ROOT, 'THIRD-PARTY-LICENSES.txt'),
  [
    'The libraries T-Cap uses, and their licences. Made by: npm run licenses',
    ...parts.map(([who, text]) => `${line}\n${who.join('\n')}\n${line}\n\n${text}`),
    ...(without.length ? [`${line}\nThese name their licence, but come without its text:\n${without.sort().join('\n')}\n${line}`] : []),
  ].join('\n\n') + '\n',
);
console.log(`${parts.reduce((n, [who]) => n + who.length, 0)} libraries written${without.length ? `, ${without.length} without a text: ${without.join(', ')}` : ''}.`);
