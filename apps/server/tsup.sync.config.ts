import { defineConfig } from 'tsup';

const alone = { platform: 'node', clean: false, splitting: false, sourcemap: false } as const;

/**
 * Programs that are ONE file with no dependencies, because something else starts them: your AI tools
 * (t-cap-sync), a terminal (t-cap-open) and VS Code (t-cap-vscode). Built separately from the server:
 * the server bundle splits shared code into chunks, which a standalone file can't have.
 */
export default defineConfig([
  {
    ...alone,
    entry: { 't-cap-sync': 'src/client/t-cap-sync.ts', 't-cap-open': 'src/tasks/open-task.ts' },
    outExtension: () => ({ js: '.mjs' }),
    format: ['esm'],
    target: 'node20',
    noExternal: [/.*/],
    // The YAML and TOML readers are CommonJS and ask for Node's own modules with require(), which an
    // ES module doesn't have: without this the file stops at its first line.
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as __tcapRequire } from 'node:module';\nconst require = __tcapRequire(import.meta.url);" },
  },
  {
    ...alone,
    entry: { 't-cap-vscode': 'src/tasks/vscode-extension.ts' },
    outExtension: () => ({ js: '.cjs' }),
    format: ['cjs'],
    target: 'node18',
    external: ['vscode'],
  },
]);
