/**
 * Opening a chat in VS Code's own terminal.
 *
 * VS Code opens folders from outside, but no terminals (code.visualstudio.com/docs/configure/command-line,
 * 1 January 2027). So the first time, T-Cap adds a small helper to it (vscode-extension.ts) with VS
 * Code's own command for that. After that it opens the folder, and the helper starts the chat.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from '../lib/child-env.js';
import { ownEnv } from '../lib/own-env.js';
import { started } from './terminal.js';
import { type Note, leave } from './vscode-note.js';
import { zip } from './zip.js';

const ID = { publisher: 't-cap', name: 't-cap-terminal', version: '1.0.0' };

interface Run {
  file: string;
  args: string[];
  env?: Record<string, string>;
}
export interface Code {
  /** Opens a folder, in the window that has it already or in a new one. */
  open: Run;
  /** Its command line, for adding the helper. */
  cli: Run;
  /** Where it keeps its extensions. */
  extensions: string;
}

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** VS Code on this computer, or null. */
export function findCode(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Code | null {
  const home = env.T_CAP_SYNC_HOME;
  // With a made-up home, VS Code gets one of its own too: yours stays as it is.
  const own = home ? ['--user-data-dir', path.join(home, 'vscode'), '--extensions-dir', path.join(home, '.vscode', 'extensions')] : [];
  const extensions = path.join(home ?? os.homedir(), '.vscode', 'extensions');
  const folders = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter((d) => path.isAbsolute(d));
  if (platform === 'win32') {
    const places = [...folders.map((d) => path.dirname(d)), ...[env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles].filter((d): d is string => !!d).map((d) => path.join(d, 'Microsoft VS Code'))];
    for (const d of places) {
      const [exe, shim] = [path.join(d, 'Code.exe'), path.join(d, 'bin', 'code.cmd')];
      if (!isFile(exe) || !isFile(shim)) continue;
      // code.cmd says where the command line is: in a folder that has another name after each update.
      const said = /"%~dp0\.\.\\([^"]+cli\.js)"/.exec(fs.readFileSync(shim, 'utf8'))?.[1];
      const cli = said && path.join(d, ...said.split('\\'));
      if (cli && isFile(cli)) return { open: { file: exe, args: own }, cli: { file: exe, args: [cli, ...own], env: { ELECTRON_RUN_AS_NODE: '1' } }, extensions };
    }
    return null;
  }
  const app = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
  const code = [...folders.map((d) => path.join(d, 'code')), ...(platform === 'darwin' ? [app, path.join(os.homedir(), app)] : [])].find(isFile);
  return code ? { open: { file: code, args: own }, cli: { file: code, args: own }, extensions } : null;
}

/** Is the helper in VS Code, as this T-Cap would pack it? */
export function hasHelper(c: Code): boolean {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(c.extensions, 'extensions.json'), 'utf8')) as { identifier?: { id?: string }; version?: string }[];
    return all.some((x) => x.identifier?.id?.toLowerCase() === `${ID.publisher}.${ID.name}` && x.version === ID.version);
  } catch {
    return false;
  }
}

/** The helper as the one file VS Code installs: a zip with its program and who made it. */
export function pack(program: string, notes: string): Buffer {
  const about = {
    name: ID.name,
    displayName: 'T-Cap terminal',
    description: 'Opens a chat from T-Cap in a terminal of VS Code. Added by T-Cap when you chose VS Code there.',
    version: ID.version,
    publisher: ID.publisher,
    engines: { vscode: '^1.85.0' },
    main: './extension.js',
    activationEvents: ['onStartupFinished'],
    extensionKind: ['ui'],
    // It runs nothing that is in the folder: only the chat you clicked in T-Cap.
    capabilities: { untrustedWorkspaces: { supported: true }, virtualWorkspaces: false },
  };
  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${ID.name}" Version="${ID.version}" Publisher="${ID.publisher}"/>
    <DisplayName>${about.displayName}</DisplayName>
    <Description xml:space="preserve">${about.description}</Description>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${about.engines.vscode}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets>
</PackageManifest>`;
  return zip({
    'extension.vsixmanifest': manifest,
    '[Content_Types].xml': '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>',
    'extension/package.json': JSON.stringify(about, null, 2),
    'extension/extension.js': program,
    'extension/where.json': JSON.stringify({ notes }),
  });
}

/** Adds the helper to VS Code, with VS Code's own command. */
async function addHelper(c: Code, notes: string): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const program = [path.join(here, 't-cap-vscode.cjs'), path.resolve(here, '../../dist/t-cap-vscode.cjs')].find(isFile);
  if (!program) throw new Error('T-Cap isn’t built yet: run `npm run build`, then start it again.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-cap-vscode-'));
  const file = path.join(dir, 't-cap-terminal.vsix');
  try {
    fs.writeFileSync(file, pack(fs.readFileSync(program, 'utf8'), notes));
    const said = await new Promise<string>((resolve, reject) => execFile(c.cli.file, [...c.cli.args, '--install-extension', file, '--force'], { timeout: 60_000, windowsHide: true, env: childEnv(c.cli.env) }, (e, out, err) => (e ? reject(e) : resolve(`${out}\n${err}`))));
    if (!hasHelper(c)) throw new Error(said.trim().split('\n').pop() || 'it didn’t say why');
  } catch (e) {
    throw new Error(`VS Code didn’t take T-Cap’s helper (${(e as Error).message.split('\n')[0].slice(0, 200)}). The chat opens in a terminal all the same: pick Terminal.`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Opens VS Code in the note's folder, with the chat in a terminal there. `'waits'`: VS Code is open,
 * but hasn't taken the chat yet. In a folder it doesn't know, it first asks whether you trust it.
 */
export async function openInCode(c: Code, configDir: string, n: Note, patience = 15_000): Promise<'open' | 'waits' | 'failed'> {
  const notes = path.join(configDir, 'vscode');
  if (!hasHelper(c)) await addHelper(c, notes);
  const at = leave(notes, crypto.randomBytes(8).toString('hex'), n);
  // The note can be taken while that program is still busy handing over to the window.
  let failed = false;
  void started({ file: c.open.file, args: [...c.open.args, n.folder], env: ownEnv() }).then((ok) => (failed = !ok));
  for (const end = Date.now() + patience; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    if (!fs.existsSync(at)) return 'open';
    if (!failed) continue;
    fs.rmSync(at, { force: true });
    return 'failed';
  }
  return 'waits';
}
