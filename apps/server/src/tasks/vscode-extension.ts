/**
 * The small helper T-Cap puts in VS Code, because VS Code has no way to open a terminal from outside.
 *
 * T-Cap leaves a note in its own folder that says which folder a chat belongs to. The VS Code window
 * that has this folder open takes the note and starts the chat in a terminal there. The helper reads
 * nothing else, and sends nothing anywhere.
 *
 * VS Code starts no terminal in a folder you haven't said you trust. Until you do, the note stays where
 * it is, so T-Cap knows that the chat isn't open yet.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { type Note, take } from './vscode-note.js';

export function activate(ctx: vscode.ExtensionContext): void {
  // T-Cap wrote this file when it packed the helper: the folder its notes are in.
  const { notes } = JSON.parse(fs.readFileSync(path.join(ctx.extensionPath, 'where.json'), 'utf8')) as { notes: string };
  const look = () => {
    if (!vscode.workspace.isTrusted) return;
    const here = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
    for (const n of take(notes, here)) open(n);
  };
  const open = (n: Note) => vscode.window.createTerminal({ name: n.title, cwd: n.folder, shellPath: n.file, shellArgs: n.args }).show();
  look();
  ctx.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(look));
  try {
    fs.mkdirSync(notes, { recursive: true, mode: 0o700 });
    const w = fs.watch(notes, look);
    w.on('error', () => w.close());
    ctx.subscriptions.push({ dispose: () => w.close() });
  } catch {
    /* it still looks when the window comes forward */
  }
  ctx.subscriptions.push(vscode.window.onDidChangeWindowState((s) => s.focused && look()), vscode.workspace.onDidChangeWorkspaceFolders(look));
}
