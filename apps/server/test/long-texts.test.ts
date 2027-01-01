import { describe, expect, it } from 'vitest';
import { parseFrontmatter, readYaml } from '../src/lib/frontmatter.js';
import { parseSkill, skillFile, slugOf } from '../src/toolbox/formats.js';
import { sections } from '../src/toolbox/rules.js';
import { work } from './work.js';

/**
 * The server does one thing at a time. A pattern that starts anew at every letter of a long text takes
 * the square of its length, and nobody else gets an answer meanwhile. So: long texts, and little time.
 */
const N = 200_000;
const many = (s: string) => s.repeat(Math.ceil(N / s.length));
const quick = async (fn: () => unknown) => expect(await work(fn)).toBeLessThan(5000);

describe('a long and odd text doesn’t stop the server', () => {
  it('in a skill, an agent or a prompt', async () => {
    for (const odd of [many('\n'), many(' '), many('.'), many(' \n'), many('---\n'), many('{{input}} '), many('a: \n')]) {
      for (const text of [odd, `---\n${odd}`, `---\ndescription: |\n  a${odd}b\n---\n${odd}`, `a${odd}b`]) {
        await quick(() => parseFrontmatter(text));
        await quick(() => slugOf(text));
        await quick(() => parseSkill(text, 'x'));
        await quick(() => skillFile({ kind: 'skill', slug: 'x', name: 'x', description: '', text: '' } as never, text));
      }
    }
    expect(parseFrontmatter('---\n\nname: a\n\n---  \n\nText\n')).toEqual({ data: { name: 'a' }, body: 'Text' });
    expect(parseSkill('---\nname: a\ndescription: |\n  One  \n\n   two\n---\nText', 'a').description).toBe('One two');
    expect(slugOf('..My  Skill v1.0...')).toBe('my-skill-v1.0');
  });

  it('in YAML, and none of it is put in the server’s log', async () => {
    const warned: unknown[] = [];
    const listen = (w: unknown) => warned.push(w);
    process.on('warning', listen);
    for (const odd of ['{{input}} ', '"', '!a ', '&a ', '[', 'k: v\n']) await quick(() => { try { readYaml(odd.repeat(40_000 / odd.length)); } catch { /* it isn't YAML */ } });
    await new Promise((r) => setTimeout(r, 20));
    process.off('warning', listen);
    expect(warned).toEqual([]);
    expect(() => readYaml('a: 1\nb: [')).toThrow(/\(line 2\)$/);
  });

  it('in a file with rules', async () => {
    for (const odd of [many('t-cap:begin\n'), many('t-cap:begin'), many('<!--'), many('# '), many(' #'), many('\n'), `# a${many(' ')}b`]) await quick(() => sections(`# A\n${odd}`, 'x'));
    expect(sections('# A\none\n\n\ntwo\n# B\nthree <!-- open', 'x')).toEqual([
      { name: 'A', text: 'one\n\n\ntwo' },
      { name: 'B', text: 'three <!-- open' },
    ]);
    expect(sections('# Rules for C#\na\n## Tests ##\nb\n# #\nc', 'x').map((r) => r.name)).toEqual(['Rules for C#', 'Tests', '#']);
  });

});
