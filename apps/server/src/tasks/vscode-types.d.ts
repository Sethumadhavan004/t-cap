/** The few parts of VS Code's own API that the helper uses (code.visualstudio.com/api/references/vscode-api, 1 January 2027). */
declare module 'vscode' {
  interface Disposable {
    dispose(): unknown;
  }
  export interface ExtensionContext {
    readonly extensionPath: string;
    readonly subscriptions: Disposable[];
  }
  export const workspace: {
    readonly isTrusted: boolean;
    onDidGrantWorkspaceTrust(act: () => unknown): Disposable;
    readonly workspaceFolders?: readonly { uri: { scheme: string; fsPath: string } }[];
    onDidChangeWorkspaceFolders(act: () => unknown): Disposable;
  };
  export const window: {
    createTerminal(o: { name: string; cwd: string; shellPath: string; shellArgs: string[] }): { show(): void };
    onDidChangeWindowState(act: (s: { focused: boolean }) => unknown): Disposable;
  };
}
