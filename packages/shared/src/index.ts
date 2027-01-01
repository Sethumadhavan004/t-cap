/**
 * Shared domain types for T-Cap.
 *
 * Both the server and the page compile against this file, so a change here is a change to the
 * contract between them.
 */

// ───────────────────────────── Events (the source of truth) ─────────────────────────────

/** One immutable fact. Stored as one line of data/events.jsonl. */
export interface StoredEvent<T = unknown> {
  /** Global, gap-free, monotonically increasing position in the log (like Kurrent's $all). */
  position: number;
  /** Stream name, e.g. `rule-abc123`. Groups events about one thing. */
  stream: string;
  /** Past-tense fact name, e.g. `RuleCreated`. */
  type: string;
  data: T;
  /** ISO timestamp. */
  time: string;
}

// ───────────────────────────── Providers & models ─────────────────────────────

/** The wire protocol a provider speaks. Many vendors share the `openai` dialect. */
export type ProviderDialect = 'openai' | 'anthropic' | 'gemini';

export interface ModelInfo {
  id: string;
  name?: string;
  contextWindow?: number;
}

/** A provider *preset* is a template (OpenAI, Groq, Ollama…). A provider *instance* is configured. */
export interface ProviderPreset {
  preset: string;
  name: string;
  dialect: ProviderDialect;
  baseUrl: string;
  /** Env var we read the API key from if the user didn't paste one. */
  envKey?: string;
  needsKey: boolean;
  /** The provider's own page for making a key. */
  keyUrl?: string;
  /** Its address for programs made for Claude, such as Claude Code. */
  anthropicUrl?: string;
  /** What it says to set in Claude Code: models with a million tokens, the one for small jobs, and when to compact. */
  claudeCode?: { long?: string[]; small?: string; compactAt?: number };
  color: string;
  models: ModelInfo[];
}

export interface ProviderConfig {
  id: string;
  preset: string;
  name: string;
  dialect: ProviderDialect;
  baseUrl: string;
  enabled: boolean;
  models: ModelInfo[];
  headers?: Record<string, string>;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

/** What the API returns: never includes the secret itself. */
export interface ProviderView extends ProviderConfig {
  hasKey: boolean;
  keySource: 'stored' | 'env' | 'none';
  needsKey: boolean;
}

/** `providerId/modelId` — modelId may itself contain slashes (OpenRouter). */
export type ModelRef = string;

/** The release, in one place: /api/health, the MCP client name and the package files all say this. */
export const T_CAP_VERSION = '0.4.0';

export function parseModelRef(ref: ModelRef): { providerId: string; modelId: string } {
  const i = ref.indexOf('/');
  if (i <= 0) throw new Error(`Invalid model reference "${ref}" (expected provider/model)`);
  return { providerId: ref.slice(0, i), modelId: ref.slice(i + 1) };
}

// ───────────────────────────── Conversation ─────────────────────────────

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  /** For role=tool: which call this answers. */
  toolCallId?: string;
  /** For role=tool: the tool's name. */
  name?: string;
  isError?: boolean;
  /**
   * Provider-native content for this message (e.g. Claude thinking blocks). Adapters of the same
   * dialect replay it verbatim — required for multi-step tool loops on reasoning models — while
   * other dialects fall back to the portable `content`/`toolCalls` fields. This is what makes
   * switching providers mid-conversation safe.
   */
  raw?: { dialect: string; content: unknown };
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

// ───────────────────────────── What T-Cap keeps a copy of ─────────────────────────────

export interface ToolDefinition {
  /** What the model is told it is called: [a-zA-Z0-9_-]{1,64}. */
  name: string;
  description: string;
  /** JSON Schema for arguments. */
  parameters: Record<string, unknown>;
}

interface Kept {
  id: string;
  name: string;
  description: string;
  /** The tool it was copied from. */
  source?: SourceInfo;
  createdAt: string;
  updatedAt: string;
}
export interface Skill extends Kept {
  /** Markdown. */
  instructions: string;
  /** Files that came with it (references, scripts), so it stays whole when it moves between tools. */
  files?: ItemFile[];
}
export interface Agent extends Kept {
  /** The system prompt. */
  instructions: string;
  /** The ids of the skills it goes together with. */
  skills?: string[];
}
/** `{{input}}` marks where your own words go. Each tool gets it as its own kind of slash command. */
export interface Prompt extends Kept {
  body: string;
}

/**
 * A memory: a short note that every tool can look up later ("how I like to work", "what we decided
 * about pricing").
 */
export type MemoryType = 'user' | 'feedback' | 'project' | 'reference' | 'note';
export const MEMORY_TYPES: MemoryType[] = ['user', 'feedback', 'project', 'reference', 'note'];

export interface MemorySource {
  /** Which tool it came from: 'claude-code', 'antigravity', 't-cap'… */
  harness: string;
  /** The file it was imported from, when it came from a file. */
  path?: string;
  /** sha256 of the file text when imported, to tell later whether the file changed. */
  fileHash?: string;
  /** sha256 of the note's text right after import, to tell whether it was edited here since. */
  importedHash?: string;
  importedAt?: string;
  /** Kept alongside a note you had edited when its file changed too: the newer file version. */
  conflictCopy?: boolean;
  /** A handoff T-Cap saved by itself: the tool's own id of the chat it is about. It is written again after each answer. */
  session?: string;
  /** When that answer ended. */
  stoppedAt?: string;
}

export interface Memory {
  id: string;
  title: string;
  /** One line: what this note is about. */
  description: string;
  /** Markdown. Key-shaped secrets are removed before it is stored. */
  body: string;
  type: MemoryType;
  /** The project it belongs to (a folder name); unset = applies everywhere. */
  project?: string;
  source: MemorySource;
  /** "Where I stopped": a session handoff. Each one is its own note; the newest in a project leads. */
  handoff?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A note found on disk, before it is imported. */
export interface MemoryCandidate {
  title: string;
  description: string;
  body: string;
  type: MemoryType;
  project?: string;
  source: MemorySource;
  /** What importing it would do. */
  action?: 'new' | 'update' | 'unchanged' | 'conflict';
  /** How many secrets were removed from it. */
  scrubbed?: number;
}

export interface MemoryHit {
  id: string;
  title: string;
  description: string;
  type: MemoryType;
  project?: string;
  snippet: string;
  score: number;
  updatedAt: string;
  /** A session handoff, put first when searching within its project. */
  handoff?: boolean;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  source?: SourceInfo;
  createdAt: string;
  updatedAt: string;
}

/** A project folder one of the tools knows. */
export interface KnownFolder {
  path: string;
  name: string;
}

export interface SourceInfo {
  harness: string;
  path?: string;
  importedAt: string;
}

/** What `GET /api/me` says: this T-Cap is one person's, on their own computer. */
export interface Me {
  mode: 'community';
}

// ───────────────────────────── Toolbox: what each AI tool on this computer has ─────────────────────────────

/** A file that belongs to a skill. `path` is relative to the skill's folder. */
export interface ItemFile {
  path: string;
  content: string;
  /** Set when `content` is base64, because the file isn't text. */
  base64?: true;
}

/** What can be given to a tool. A tool server is an MCP server. */
export type GearKind = 'rule' | 'skill' | 'mcp' | 'agent' | 'prompt';
export const GEAR_KINDS: GearKind[] = ['rule', 'skill', 'mcp', 'agent', 'prompt'];

/** One instruction for every AI tool: a title and some text. Written once in T-Cap, put into each tool. */
export interface Rule {
  id: string;
  name: string;
  text: string;
  /** Suggested by an AI tool. It reaches nothing until the person accepts it. */
  waiting?: { from: string; why?: string };
  source?: SourceInfo;
  createdAt: string;
  updatedAt: string;
}

/** Instructions a person wrote in a tool's own file, in the pieces they were written in. */
export interface OwnInstructions {
  /** Every tool that reads this file. */
  tools: string[];
  path: string;
  /** `refs`: other files it points at with @. `already`: these words are a rule in T-Cap. */
  sections: { name: string; text: string; refs?: string[]; already?: true }[];
}

/** One AI tool on this computer. Claude Code can appear twice when it has two profiles. */
export interface AiTool {
  id: string;
  name: string;
  /** Who makes it: gives the column its colour. */
  maker: string;
  /** ready: installed. settings: only its settings folder was found. missing: not on this computer. */
  status: 'ready' | 'settings' | 'missing';
  /** Which profile this is, when a tool has more than one, e.g. "~/.claude-2". */
  profile?: string;
  /** Where each kind is kept, e.g. "~/.claude/skills", or why this tool can't take it. */
  places: Record<GearKind, { path: string } | { no: string }>;
}

/** One thing, in one tool. */
export interface GearCell {
  /** same: like the row's version. differs: same name, other contents. */
  state: 'same' | 'differs';
  path: string;
  /** The tool reads it from a folder that belongs to another tool, so it can't be taken out here alone. */
  through?: string;
  /** It came with something (a plugin, claude.ai), so it can be copied from here but not taken out. */
  from?: string;
  /** Why it can't be copied to another tool. */
  stays?: string;
  /** Put there by T-Cap. */
  byTcap?: true;
  /** T-Cap's own connection: does this tool save by itself where you stop? Left out when it can't. */
  saves?: boolean;
}

/** One row: a thing by kind and name, and every tool that has it. */
export interface GearRow {
  key: string;
  kind: GearKind;
  slug: string;
  name: string;
  description: string;
  cells: Record<string, GearCell>;
  /** How many files come with it, besides its instructions. */
  files?: number;
  /** T-Cap's own copy. */
  library?: { id: string };
}

export interface Toolbox {
  tools: AiTool[];
  rows: GearRow[];
  /** Files that couldn't be read, in words. */
  problems: string[];
  /** Which tools T-Cap itself is plugged into (its memory, and "use T-Cap" from inside the tool). */
  connected: Record<string, GearCell>;
  /** Rules an AI tool suggested, waiting for a yes or a no. */
  waiting: (Rule & { /** What your rule with the same title says now. */ changes?: string })[];
}

/** What one move did. `id` undoes it. */
export interface GearChange {
  id: string;
  at: string;
  /** "Code review is in Antigravity" */
  text: string;
  action: 'put' | 'take' | 'undo';
  tool: string;
  items: { kind: GearKind; slug: string; name: string }[];
  /** Files and entries written or removed, as people see paths. */
  paths: string[];
  /** Things worth knowing, e.g. that another tool reads the same folder. */
  notes: string[];
}

/** What T-Cap has in the tools: what goes when it is taken out of them. */
export interface TakeOutPlan {
  /** The tools it is connected to. */
  connected: string[];
  /** The names of your rules, and the tools they are in. */
  rules: string[];
  rulesIn: string[];
  /** What was moved between tools, and what happens to each: it goes, or what was there comes back. */
  moved: { what: string; now: 'goes' | 'comes back' | 'changes back' }[];
  /** T-Cap's own folder, which stays. */
  folder: string;
}

/** One thing in full, ready to be read or carried to another tool. Secrets in tool servers are not included unless it stays on this computer. */
export interface GearItem {
  kind: GearKind;
  slug: string;
  name: string;
  description: string;
  /** Instructions, the prompt, or what the rule says. Empty for a tool server. */
  text: string;
  files?: ItemFile[];
  server?: { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string; url?: string; headers?: Record<string, string>; sse?: true };
}

// ───────────── tasks: your chats in every tool ─────────────

/** The tools T-Cap can open a chat in. */
export type PlaceTool = 'claude-code' | 'codex' | 'antigravity' | 'opencode';

/** Which window a chat opens in. `vscode`: a terminal in VS Code. `app`: the tool's own desktop app. */
export type OpenIn = 'terminal' | 'vscode' | 'app';
export const OPEN_IN: OpenIn[] = ['terminal', 'vscode', 'app'];

/** Somewhere a task can run: a tool, with an account, and sometimes another company's model. */
export interface Place {
  id: string;
  tool: PlaceTool;
  /** What you call it. */
  name: string;
  /** What tells it apart from another one: the account, or whose model answers. */
  detail?: string;
  /** Whose colour it has. */
  maker: string;
  /** You use it. What is off isn't shown on the page. */
  on: boolean;
  /** An employer's account: T-Cap asks before work leaves it. */
  work: boolean;
  /** You added it, so you can remove it. The others are found on your computer. */
  added: boolean;
  /** Why it can't be opened now, and what to do about it. */
  missing?: string;
  /** Set when another company's model answers. */
  model?: string;
  /** Its plan is used up for now: what it said about that. */
  limit?: string;
}

/**
 * How a chat stands. `question`: it asked you something. `cut`: it hadn't finished when it stopped.
 * `limit`: the plan was used up. `answered`: it said its last word, and you haven't said anything since.
 */
export type ChatEnd = 'question' | 'cut' | 'limit' | 'answered';

/** A chat that one of your tools keeps on this computer. */
export interface PastChat {
  /** `<place>:<the tool's own id>` */
  id: string;
  place: string;
  title: string;
  folder: string;
  project: string;
  /** When something was last said. */
  at: string;
  /** What you asked last, when that isn't the title. */
  asked?: string;
  /** What it said last, in a line or two: its question when it asked one. */
  said?: string;
  end?: ChatEnd;
  /** The tool's own list of steps, when it keeps one: how many are left of how many. */
  plan?: { left: number; of: number };
  /** How much the tool has in mind, in tokens, by its own count. */
  size?: number;
  /** It stopped at a limit: what the tool said about it. */
  limit?: string;
  /** Something was said in the last two minutes. */
  now?: boolean;
  /** T-Cap brought it here from this place. */
  from?: string;
  /** It was made in the tool's desktop app and can only go on there. Resume opens the app. */
  app?: boolean;
  /** The desktop app on this computer that can open it too, by name. */
  inApp?: string;
  /** Its folder was deleted or moved, so it can't go on. */
  gone?: boolean;
}

export interface TasksView {
  places: Place[];
  chats: PastChat[];
  /** What takes the least to finish, in any tool, easiest first. */
  next: NextUp[];
  folders: KnownFolder[];
  /** What couldn't be read, and why. */
  notes: string[];
  /** VS Code is here, so a chat can open in a terminal there. `helper`: T-Cap's helper is in it already. */
  vscode?: { helper: boolean };
  /** Where a chat was opened last. */
  last?: OpenIn;
  /** Your tools may look up and read each other's chats, when you ask them to. */
  share: boolean;
  /** Whose models can answer in Claude Code or OpenCode, for adding a place. */
  makers: { preset: string; name: string; connected: boolean; keyUrl?: string }[];
}

/** A chat that takes little to finish. */
export interface NextUp {
  /** The chat's id. */
  id: string;
  /** Why it is here, in a sentence. */
  why: string;
  /** Go on in this place instead: its own one can't right now. */
  to?: string;
}

/** One step of a chat: what you asked for, or a step of the tool's own list. */
export interface Checkpoint {
  text: string;
  state: 'done' | 'now' | 'open';
  /** How many files it changed on the way. */
  files?: number;
  /** Their names, for the step it is at. */
  names?: string[];
}
export interface Checkpoints {
  steps: Checkpoint[];
  /** Steps before these. */
  earlier: number;
  /** They come from the tool's own list, and not from what you asked. */
  own: boolean;
}

/** What moving a chat would mean, before anything happens. */
export interface MoveLook {
  /** How long the chat is, in tokens, by its own tool's count. */
  said: number;
  /** 'same-chat': the other account opens the chat itself. 'files': the next tool reads it. */
  how: 'same-chat' | 'files';
  /** In tokens. */
  size: number;
  /** From here on T-Cap asks whether to compact. */
  limit: number;
  big: boolean;
  /** All of it fits in what the next tool can have in mind. */
  fits: boolean;
  /** The size after compacting. */
  compact: number;
  /** It goes from a company account to somewhere that isn't. */
  leavesWork: boolean;
}

/** What happened after a click. `command`: no terminal could be opened, so here is what to type. */
export interface Opened {
  opened: boolean;
  command?: string;
  /** What to know, such as a question the tool will ask first. */
  note?: string;
}
