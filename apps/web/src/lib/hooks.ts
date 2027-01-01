import { useEffect, useState } from 'react';
import { QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Memory, MemoryCandidate, ProviderPreset } from '@t-cap/shared';
import { api } from './api';
import { staleKeys } from './invalidate';
import { subscribeLive } from './live';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: 1 } },
});

export const usePresets = () => useQuery({ queryKey: ['presets'], queryFn: () => api.get<(ProviderPreset & { connected: boolean })[]>('/api/providers/presets') });

/** What your tools saved in T-Cap's memory, the newest first. */
export const useMemory = () => useQuery({ queryKey: ['memory'], queryFn: () => api.get<Memory[]>('/api/memory') });
/** What Claude Code remembers by itself on this computer, and whether T-Cap has it. */
export const useClaudeMemory = () => useQuery({ queryKey: ['memory', 'claude-code'], queryFn: () => api.get<{ candidates: (MemoryCandidate & { action: string })[] }>('/api/memory/import/claude-code').then((r) => r.candidates), retry: false });

/** Hears what changes in T-Cap (one connection per browser) and asks again for what that touches. */
export function useLiveEvents() {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const pending = new Set<string>();
    let timer: number | undefined;
    const flush = () => {
      for (const k of pending) void qc.invalidateQueries({ queryKey: JSON.parse(k) });
      pending.clear();
      timer = undefined;
    };
    // One connection per browser, shared across tabs (see lib/live.ts).
    const stop = subscribeLive((m) => {
      if (m.kind === 'status') return setConnected(m.connected);
      // After a (re)connect we may have missed something.
      if (m.kind === 'resync') return void qc.invalidateQueries();
      for (const k of staleKeys(m.event.type)) pending.add(JSON.stringify(k));
      timer ??= window.setTimeout(flush, 400);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [qc]);
  return { connected };
}
