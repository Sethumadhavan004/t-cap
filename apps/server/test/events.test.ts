import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EventStore } from '../src/events/store.js';

describe('EventStore', () => {
  it('appends, indexes by stream, and survives a restart (replay)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-'));
    const file = path.join(dir, 'events.jsonl');
    const a = new EventStore(file);
    a.append('agent-1', 'AgentCreated', { n: 1 });
    a.append('agent-2', 'AgentCreated', { n: 2 });
    a.append('agent-1', 'AgentUpdated', { n: 3 });
    fs.appendFileSync(file, '{"torn": '); // simulate crash mid-write
    const b = new EventStore(file);
    expect(b.size).toBe(3);
    expect(b.readStream('agent-1').map((e) => e.type)).toEqual(['AgentCreated', 'AgentUpdated']);
    expect(b.readAll(1).map((e) => e.position)).toEqual([2, 3]);
  });

  it('catch-up subscription replays then goes live', () => {
    const s = new EventStore(null);
    s.append('x', 'A', {});
    const seen: string[] = [];
    s.subscribe((e) => seen.push(e.type), 0);
    s.append('x', 'B', {});
    expect(seen).toEqual(['A', 'B']);
  });
});
