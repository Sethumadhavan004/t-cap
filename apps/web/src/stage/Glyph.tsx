import type { PlaceTool } from '@t-cap/shared';

/** A simple sign for each tool, so a tile is known before its name is read. Not their logos. */
const SIGN: Record<PlaceTool, string> = {
  'claude-code': 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4',
  codex: 'm4 6 6 6-6 6M12.5 18H20',
  antigravity: 'M3.5 20C9 20 8.5 4 12 4s3 16 8.5 16',
  opencode: 'M4 3.5h16v17H4zM9.5 9h5v6h-5z',
};
export const Glyph = ({ tool, className }: { tool: PlaceTool; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden className={className}>
    <path d={SIGN[tool]} />
  </svg>
);
