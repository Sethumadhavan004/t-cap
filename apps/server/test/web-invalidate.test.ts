import { describe, expect, it } from 'vitest';
// The web app's live-refresh table is plain TypeScript; tested here because this is where vitest runs.
import { staleKeys } from '../../web/src/lib/invalidate';

describe('live refresh: what the page asks for again after an event', () => {
  it('asks for what the event touched', () => {
    for (const t of ['ToolboxChanged', 'RuleCreated', 'RuleUpdated', 'RuleDeleted', 'SkillCreated', 'SkillDeleted', 'AgentUpdated', 'PromptUpdated', 'McpServerCreated']) expect(staleKeys(t), t).toEqual([['toolbox']]);
    for (const t of ['MemoryCreated', 'MemoryUpdated', 'MemoryDeleted']) expect(staleKeys(t), t).toEqual([['memory']]);
    // A company's key is there now, or gone: the places that use it change too.
    expect(staleKeys('ProviderCreated')).toEqual([['presets'], ['tasks']]);
  });
  it('asks for nothing after an event it doesn’t know, like one from an older T-Cap', () => {
    for (const t of ['Nope', 'RunCompleted', 'PostCreated', 'RulesRead']) expect(staleKeys(t), t).toEqual([]);
  });
});
