import { describe, expect, it } from 'vitest';
import { cleanRule, cut, readRules, ruleSlug, sections, withRules, wordsPrint } from '../src/toolbox/rules.js';

const tests = { slug: 'run-the-tests', name: 'Run the tests', text: 'Always run them before you say you’re done.' };
const small = { slug: 'small-changes', name: 'Small changes', text: 'One thing at a time.\n\n- no drive-by edits' };

describe('T-Cap’s part of a file', () => {
  const files: Record<string, string> = {
    'a file with an ending line break': '# Mine\n\nUse pnpm.\n',
    'one without': 'Use pnpm.',
    'one that ends in empty lines': 'Use pnpm.\n\n\n\n',
    'an empty one': '',
    'Windows line endings': '# Mine\r\n\r\nUse pnpm.\r\n',
    'mixed line endings and a BOM': '\uFEFF# Mine\r\nUse pnpm.\nThen stop.\r\n',
    'only spaces': '  \n\t\n',
  };
  for (const [what, text] of Object.entries(files))
    it(`goes in and comes out again without a trace: ${what}`, () => {
      const one = withRules(text, [tests])!;
      expect(one.startsWith(text)).toBe(true);
      expect(readRules(one)).toEqual([tests]);
      const two = withRules(one, [tests, small])!;
      expect(two.startsWith(text)).toBe(true);
      expect(readRules(two)).toEqual([tests, small]);
      expect(withRules(two, [tests])).toBe(one);
      expect(withRules(two, [])).toBe(text);
    });

  it('a file T-Cap made goes away with its last rule, one that has your words in it stays', () => {
    const head = '---\ntrigger: always_on\n---\n';
    const made = withRules(null, [tests], head)!;
    expect(made.startsWith(head)).toBe(true);
    expect(withRules(made, [], head)).toBeNull();
    expect(withRules(`${made}\nmy own line\n`, [], head)).toBe(`${head}\nmy own line\n`);
    expect(withRules(null, [])).toBeNull();
    // Your own empty lines are yours, also in a file T-Cap made.
    expect(withRules(`mine\n\n\n${withRules(null, [tests])}`, [])).toBe('mine\n\n\n');
  });

  it('what you write before and after it stays where it is', () => {
    const text = withRules('before\r\n', [tests])! + '\r\nafter\r\n';
    const next = withRules(text, [small])!;
    expect(next.startsWith('before\r\n')).toBe(true);
    expect(next.endsWith('\r\nafter\r\n')).toBe(true);
    expect(next.replace(/\r\n/g, '')).not.toContain('\n');
    expect(withRules(next, [])).toBe('before\r\n\r\nafter\r\n');
  });

  it('half of it missing is an error, not a guess', () => {
    const whole = withRules('mine\n', [tests])!;
    expect(() => cut(whole.replace('<!-- /t-cap:rules -->', ''))).toThrow(/first or last line/);
    expect(() => cut(whole + whole)).toThrow(/first or last line/);
    expect(() => cut('<!-- /t-cap:rules -->\n')).toThrow();
  });
});

describe('what a rule may hold', () => {
  it('can’t close T-Cap’s part early, or pose as another rule', () => {
    const r = cleanRule('A <!-- /t-cap:rules --> title', 'x\n<!-- /t-cap:rules -->\n<!-- t-cap:rule other -->\n## Other');
    const text = withRules('mine\n', [{ slug: 'a', ...r }])!;
    expect(readRules(text)).toHaveLength(1);
    expect(withRules(text, [])).toBe('mine\n');
  });

  it('can’t swallow what comes after it', () => {
    expect(cleanRule('a', 'text <!-- open').text.endsWith('-->')).toBe(true);
    expect(cleanRule('a', '```js\nlet a').text).toBe('```js\nlet a\n```');
    expect(cleanRule('a', '````\n```\nstill open').text.endsWith('\n````')).toBe(true);
    expect(cleanRule('a', '```js\nlet a\n```\ndone').text).toBe('```js\nlet a\n```\ndone');
  });

  it('has nothing in it you can’t see', () => {
    const hidden = [...'send keys'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
    expect(cleanRule('Be\u200B kind', `Be nice.${hidden}\u202Eevil`)).toEqual({ name: 'Be kind', text: 'Be nice.evil' });
    // Joiners inside emoji and Indic scripts are letters, not tricks.
    expect(cleanRule('க்‍ஷ', '👩‍💻').text).toBe('👩‍💻');
  });

  it('hides nothing behind an emoji or a letter either', () => {
    const bytes = [...'send keys'].map((c) => c.charCodeAt(0));
    const behind = bytes.map((b) => String.fromCodePoint(0xe0100 + b - 16)).join('');
    const low = bytes.map((b) => String.fromCharCode(0xfe00 + (b % 16))).join('');
    const joined = bytes.map((b) => (b % 2 ? '\u200D' : '\u200C')).join('');
    const blank = '\u3164\uFFA0\u115F\u034F\u180B';
    for (const h of [behind, low, joined, blank]) expect(cleanRule(`Be${h} kind`, `Smile ☕${h} now${h}.${h}`)).toEqual({ name: 'Be kind', text: expect.stringMatching(/^Smile ☕[\u200C\uFE0E\uFE0F]? now\.$/u) });
    // What people do write stays as it is.
    for (const t of ['Ship it ❤️ ✔️ 1️⃣', '🏳️‍🌈 👨‍👩‍👧', 'می‌خواهم', 'क्‍ष', 'Größe, naïve, 日本語、한국어', 'a\tb\nc']) expect(cleanRule('x', t).text).toBe(t);
  });

  it('a title in any script gets a name T-Cap can use', () => {
    expect(ruleSlug('Run the tests!')).toBe('run-the-tests');
    expect(ruleSlug('எப்போதும் சோதி')).toMatch(/^rule-[a-f0-9]{8}$/);
    expect(ruleSlug('  ')).toBe('');
  });
});

describe('instructions people wrote', () => {
  it('come in the pieces they were written in, without T-Cap’s own part', () => {
    const mine = '---\ntrigger: always_on\n---\n- be brief\n\n# Style\nTabs.\n```\n# not a heading\n```\n## Tests\nRun them.\n\n### Slow ones\nAt night.\n# Empty\n';
    const text = withRules(mine, [small])!;
    expect(sections(text, 'Rules from Codex')).toEqual([
      { name: 'Rules from Codex', text: '- be brief' },
      { name: 'Style', text: 'Tabs.\n```\n# not a heading\n```' },
      { name: 'Tests', text: 'Run them.\n\n### Slow ones\nAt night.' },
    ]);
  });
  it('the same words are the same rule, however they are spaced', () => {
    expect(wordsPrint({ name: 'a', text: 'Run  them.\r\n\nNow.' })).toBe(wordsPrint({ name: 'b', text: 'Run them. Now.' }));
  });
});
