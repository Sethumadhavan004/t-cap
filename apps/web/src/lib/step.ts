import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

/**
 * Going to another page. The browser takes a picture before and after, and lets one become the other
 * (View Transitions; index.css says how fast). A browser without them, or a person who asked for
 * less motion, simply arrives.
 */
let done: (() => void) | null = null;

/** Called by the shell once the new page is on screen. */
export function arrived() {
  done?.();
  done = null;
}

export function useStep() {
  const nav = useNavigate();
  return useCallback(
    (to: string) => {
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (calm || !document.startViewTransition || document.visibilityState !== 'visible') return void nav(to);
      document.startViewTransition(
        () =>
          new Promise<void>((resolve) => {
            done = resolve;
            setTimeout(resolve, 500); // never hold the page for a slow one
            void nav(to);
          }),
      );
    },
    [nav],
  );
}
