/** A model names a thing in the user's words. What it writes has to be the thing with that name. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { GearTools } from '../src/toolbox/gear-tools.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';

let home: string;
let model: GearTools;
const skill = (folder: string, name: string, description: string) => {
  fs.mkdirSync(path.join(home, '.claude/skills', folder), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/skills', folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nDo it.\n`);
};
const inCodex = () => (fs.existsSync(path.join(home, '.agents/skills')) ? fs.readdirSync(path.join(home, '.agents/skills')) : []);
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-names-')));
  fs.mkdirSync(path.join(home, '.codex'));
  model = new GearTools(new LocalToolbox(home, path.join(home, '.config/t-cap'), { PATH: '' }), async () => [], 'codex');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

it('in a script without Latin letters, only a name counts, not a description or what is left of the name', async () => {
  skill('deploy2', 'deploy2', 'レビュー and 発表 to everyone');
  for (const name of ['発表', 'レビュー2', '-', '/']) {
    const r = await model.call('put_in_tool', { name });
    expect(r.isError, name).toBe(true);
    expect(inCodex(), name).toEqual([]);
  }
  // Reading something by its description is fine.
  expect((await model.call('get_from_tool', { name: '発表' })).text).toContain('The skill “deploy2”');
});

it('and that name is found', async () => {
  skill('one', '発表', 'Slides');
  skill('two', 'レビュー', 'Reviews');
  expect((await model.call('put_in_tool', { name: 'レビュー' })).text).toMatch(/^レビュー is in Codex/);
  expect(inCodex()).toEqual(['two']);
  expect((await model.call('put_in_tool', { name: 'レビュー' })).text).toMatch(/already has/);
});
