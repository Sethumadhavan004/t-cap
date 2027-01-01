import { describe, expect, it } from 'vitest';
import { editJson, editList, parseJsonc } from '../src/toolbox/jsonc.js';

const HAND = `{
  // The model I like
  "model": "anthropic/claude", /* for now */
  "mcp": {
    // Neon, for work
    "neon": { "type": "remote", "url": "https://mcp.neon.tech" }, // not on Fridays
    "files": {
      "type": "local",
      "command": ["npx", "-y", "files"] // slow
    }
  },
  "instructions": ["CONTRIBUTING.md"]
}
`;

describe('one change in a JSON file people write', () => {
  it('reads comments, a comma too many, and what is only plain JSON', () => {
    expect(parseJsonc(HAND)).toMatchObject({ model: 'anthropic/claude', instructions: ['CONTRIBUTING.md'] });
    expect(parseJsonc('{"a": [1, 2,], // x\n}')).toEqual({ a: [1, 2] });
    expect(parseJsonc('')).toEqual({});
    expect(parseJsonc('\uFEFF{"a":"// not a comment"}')).toEqual({ a: '// not a comment' });
    for (const bad of ['{', '{"a"}', '{"a": 1 "b": 2}', '{"a": 01}', "{'a': 1}", '{} x', '{"a": /* 1 }', '[1 2]', '{"a": tru}', '{,}']) expect(() => parseJsonc(bad), bad).toThrow(/line 1/);
  });

  it('adds an entry after the last one, with its comment left where it was', () => {
    const next = editJson(HAND, ['mcp', 'docs'], { type: 'remote', url: 'https://d' });
    expect(next).toBe(
      HAND.replace(
        `      "command": ["npx", "-y", "files"] // slow
    }
`,
        `      "command": ["npx", "-y", "files"] // slow
    },
    "docs": {
      "type": "remote",
      "url": "https://d"
    }
`,
      ),
    );
    expect(editJson(next, ['mcp', 'docs'], undefined)).toBe(HAND);
  });

  it('a comment behind the last entry stays with that entry', () => {
    expect(editJson('{\n  "a": 1 // one\n}\n', ['b'], 2)).toBe('{\n  "a": 1, // one\n  "b": 2\n}\n');
    expect(editJson('{\n  "a": 1, // one\n}\n', ['b'], 2)).toBe('{\n  "a": 1, // one\n  "b": 2,\n}\n');
  });

  it('takes out the first, the middle and the last, and their own comments go with them', () => {
    expect(editJson(HAND, ['mcp', 'neon'], undefined)).toBe(HAND.replace('    "neon": { "type": "remote", "url": "https://mcp.neon.tech" }, // not on Fridays\n', ''));
    const three = '{\n  "a": 1,\n  "b": 2, // two\n  "c": 3\n}\n';
    expect(editJson(three, ['b'], undefined)).toBe('{\n  "a": 1,\n  "c": 3\n}\n');
    expect(editJson(three, ['c'], undefined)).toBe('{\n  "a": 1,\n  "b": 2 // two\n}\n');
    expect(editJson('{"a": 1, "b": 2, "c": 3}', ['a'], undefined)).toBe('{"b": 2, "c": 3}');
    expect(editJson('{"a": 1, "b": 2, "c": 3}', ['c'], undefined)).toBe('{"a": 1, "b": 2}');
    expect(editJson('{ "a": 1 }', ['nope'], undefined)).toBe('{ "a": 1 }');
  });

  it('changes a value in place, and makes the groups that are missing', () => {
    expect(editJson(HAND, ['model'], 'x')).toBe(HAND.replace('"anthropic/claude"', '"x"'));
    expect(editJson('{}', ['mcp', 'a'], { b: 1 })).toBe('{\n  "mcp": {\n    "a": {\n      "b": 1\n    }\n  }\n}');
    expect(editJson('{\n  // nothing yet\n}\n', ['a'], 1)).toBe('{\n  "a": 1\n  // nothing yet\n}\n');
    expect(editJson('', ['a'], 1)).toBe('{\n  "a": 1\n}\n');
    expect(editJson('{"a":1}', ['b'], 2)).toBe('{"a":1, "b": 2}');
  });

  it('keeps tabs and Windows line endings', () => {
    const win = '{\r\n\t"a": {\r\n\t\t"x": 1\r\n\t}\r\n}\r\n';
    const next = editJson(win, ['a', 'y'], { z: [1] });
    expect(next).toBe('{\r\n\t"a": {\r\n\t\t"x": 1,\r\n\t\t"y": {\r\n\t\t\t"z": [\r\n\t\t\t\t1\r\n\t\t\t]\r\n\t\t}\r\n\t}\r\n}\r\n');
    expect(editJson(next, ['a', 'y'], undefined)).toBe(win);
  });

  it('lists: one entry on, one entry off', () => {
    const on = editList(HAND, ['instructions'], '~/r.md', true);
    expect(on).toBe(HAND.replace('["CONTRIBUTING.md"]', '["CONTRIBUTING.md", "~/r.md"]'));
    expect(editList(on, ['instructions'], '~/r.md', true)).toBe(on);
    expect(editList(on, ['instructions'], '~/r.md', false)).toBe(HAND);
    const tall = '{\n  "instructions": [\n    "a", // first\n    "b"\n  ]\n}\n';
    expect(editList(tall, ['instructions'], 'c', true)).toBe('{\n  "instructions": [\n    "a", // first\n    "b",\n    "c"\n  ]\n}\n');
    expect(editList(tall, ['instructions'], 'b', false)).toBe('{\n  "instructions": [\n    "a" // first\n  ]\n}\n');
    expect(editList('{\n  "x": 1\n}\n', ['instructions'], 'c', true)).toBe('{\n  "x": 1,\n  "instructions": [\n    "c"\n  ]\n}\n');
    expect(editList('{\n  "x": 1,\n  "instructions": [\n    "c"\n  ]\n}\n', ['instructions'], 'c', false)).toBe('{\n  "x": 1\n}\n');
    expect(() => editList('{"instructions": "a"}', ['instructions'], 'c', true)).toThrow(/isn’t a list/);
  });

  it('a very long text in it is no trouble, and one that isn’t closed is said', () => {
    const long = 'x\\n"'.repeat(1) + 'y'.repeat(20_000_000);
    const text = `{ // mine\n  "history": ${JSON.stringify(long)},\n  "a": 1\n}\n`;
    expect(editJson(text, ['b'], 2)).toBe(text.replace('"a": 1\n', '"a": 1,\n  "b": 2\n'));
    for (const bad of ['{ // x\n "a: 1 }', '{ // x\n "a\\": 1 }', '{ // x\n "a\nb": 1 }', '{ // x\n "\\q": 1 }']) expect(() => parseJsonc(bad)).toThrow(/A word in quotes was expected on line 2/);
  });
  it('refuses what it can’t do safely, and isn’t fooled by odd names', () => {
    expect(() => editJson('[1]', ['a'], 1)).toThrow(/group/);
    expect(() => editJson('{"mcp": "x"}', ['mcp', 'a'], 1)).toThrow(/mcp/);
    // The same name twice: the last one counts, and taking it out would bring the first one back.
    expect(() => editJson('{"a": 1, "a": 2}', ['a'], undefined)).toThrow(/safely/);
    expect(({} as any).polluted).toBeUndefined();
    parseJsonc('{"__proto__": {"polluted": 1}, }');
    expect(({} as any).polluted).toBeUndefined();
  });

  it('whatever is added and taken out again, in any kind of layout, the rest never changes', () => {
    // A small made-up generator with a fixed seed: the same files on every run.
    let seed = 7;
    const r = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const pick = <T,>(...x: T[]) => x[r(x.length)];
    const make = (depth: number, nl: string, ind: string): string => {
      if (depth > 2 || !r(3)) return pick('1', '"a, b"', 'true', '"// x"', '-1.5e3', 'null', '"}"');
      const tall = r(2);
      const pad = tall ? nl + ind.repeat(depth + 1) : pick('', ' ');
      const say = () => (tall ? pick('', '', ' // note, with { things', ' /* ] */') : pick('', '', ' /* , */ '));
      const n = r(4);
      const arr = depth > 0 && !r(3);
      const parts = Array.from({ length: n }, (_, i) => {
        const last = i === n - 1;
        const c = say();
        return `${pad}${arr ? '' : `"k${i}"${pick('', ' ')}:${pick('', ' ')}`}${make(depth + 1, nl, ind)}${last ? (tall && !r(3) ? ',' : '') : ','}${c}`;
      });
      return `${arr ? '[' : '{'}${parts.join('')}${n && tall ? nl + ind.repeat(depth) : ''}${arr ? ']' : '}'}`;
    };
    for (let i = 0; i < 400; i++) {
      let text = make(0, pick('\n', '\r\n'), pick('  ', '    ', '\t'));
      if (text[0] !== '{') continue;
      const was = parseJsonc(text) as Record<string, unknown>;
      const on = editJson(text, ['new', 'one'], { v: i });
      expect(parseJsonc(on), text).toEqual({ ...was, new: { one: { v: i } } });
      expect(parseJsonc(editJson(on, ['new'], undefined)), on).toEqual(was);
      for (const k of Object.keys(was)) {
        text = editJson(text, [k], undefined);
        delete was[k];
        expect(parseJsonc(text)).toEqual(was);
      }
    }
  });
});
