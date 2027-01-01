import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api';
import { during, forgetTools, record, redoLast, undoLast } from '../src/lib/undo';

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('undo', () => {
  it('waits for a change that is still on its way, so Ctrl+Z never takes back the one before it', async () => {
    const said: string[] = [];
    const change = (label: string, ms = 0) =>
      during(async () => {
        await later(ms); // the file is written, the page hasn't heard yet
        record({ label, undo: () => void said.push(`undo ${label}`), redo: () => void said.push(`redo ${label}`) });
      });
    await change('first');
    const second = change('second', 30);
    expect((await undoLast())?.label).toBe('second');
    await second;
    expect((await undoLast())?.label).toBe('first');
    expect(said).toEqual(['undo second', 'undo first']);
    expect(await undoLast()).toBeUndefined();
  });

  it('pressed twice quickly, the second waits for the first', async () => {
    const said: string[] = [];
    const slow = (label: string, ms: number) => record({ label, undo: async () => (await later(ms), void said.push(label)), redo: () => {} });
    slow('one', 0);
    slow('two', 30);
    await Promise.all([undoLast(), undoLast()]);
    expect(said).toEqual(['two', 'one']);
  });

  it('T-Cap out of the tools: Ctrl+Z goes on with what is left, not with moves that are gone', async () => {
    record({ label: 'an agent', undo: () => {}, redo: () => {} });
    record({ label: 'a skill', tools: true, undo: () => {}, redo: () => {} });
    record({ label: 'a rule', tools: true, undo: () => {}, redo: () => {} });
    await undoLast();
    forgetTools();
    expect(await redoLast()).toBeUndefined();
    expect((await undoLast())?.label).toBe('an agent');
    expect(await undoLast()).toBeUndefined();
  });

  it('stays the last change when T-Cap doesn’t answer, so the next Ctrl+Z tries it again', async () => {
    let away = true;
    const said: string[] = [];
    const change = (label: string, fail: () => unknown) => record({ label, undo: async () => (away ? fail() : void said.push(label)), redo: () => (away ? fail() : void said.push(`${label} again`)) });
    change('older', () => {});
    change('told already', async () => 'later');
    change('no answer', () => Promise.reject(new ApiError(0, 'T-Cap doesn’t answer')));
    await expect(undoLast()).rejects.toThrow('doesn’t answer');
    away = false;
    expect((await undoLast())?.label).toBe('no answer');
    away = true;
    await expect(redoLast()).rejects.toThrow('doesn’t answer');
    expect(await undoLast()).toBeUndefined();
    away = false;
    expect((await redoLast())?.label).toBe('no answer');
    for (const label of ['no answer', 'told already', 'older']) expect((await undoLast())?.label).toBe(label);
    expect(said).toEqual(['no answer', 'no answer again', 'no answer', 'told already', 'older']);
    // Refused by T-Cap itself: that won't change, so it doesn't stand in the way of the one before.
    record({ label: 'first', undo: () => {}, redo: () => {} });
    record({ label: 'gone', undo: () => Promise.reject(new ApiError(404, 'It isn’t there any more')), redo: () => {} });
    await expect(undoLast()).rejects.toThrow('any more');
    expect((await undoLast())?.label).toBe('first');
  });

  it('one that was refused is not called undone, and can’t be redone', async () => {
    record({ label: 'refused', undo: async () => false, redo: () => {} });
    expect(await undoLast()).toBeUndefined();
    record({ label: 'fine', undo: () => {}, redo: () => {} });
    await undoLast();
    expect((await redoLast())?.label).toBe('fine');
    expect(await redoLast()).toBeUndefined();
  });
});
