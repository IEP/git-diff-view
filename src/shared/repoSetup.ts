/**
 * What the "repo setup" view may show of `.git`: hooks git would run and the
 * repository's own config, with anything that could be a credential hidden.
 * Shared by the server (which builds the response) and its tests.
 */

/** Every hook git runs, from githooks(5). Only these names are ever read from the hooks directory. */
export const HOOK_NAMES = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "post-index-change",
] as const;

export interface HookFile {
  readonly name: string;
  /** Git skips a hook that isn't executable. */
  readonly executable: boolean;
  /** The link's target when the hook is a symlink. */
  readonly symlink: string | null;
  /** Null when binary, too large, or a symlink that leads outside the repository and hooks directory. */
  readonly content: string | null;
  readonly binary: boolean;
  readonly tooLarge: boolean;
}

export interface ConfigEntry {
  readonly key: string;
  /** Null for a bare boolean key (`[core] bare`). */
  readonly value: string | null;
  /** The value was withheld: it may hold a credential, or its section isn't known to be safe. */
  readonly hidden: boolean;
}

export interface RepoSetupResponse {
  /** Where git looks for hooks (`core.hooksPath` or `.git/hooks`), relative to the repository root when inside it. */
  readonly hooksDir: string;
  readonly hooks: ReadonlyArray<HookFile>;
  /** `git config --local`, redacted. */
  readonly config: ReadonlyArray<ConfigEntry>;
  /** `.git/info/exclude`, or null when there is none. */
  readonly exclude: string | null;
}

/** Parse `git config --list -z`: `key\nvalue\0` records, `key\0` for a bare key. */
export function parseConfigList(out: string): Array<{ key: string; value: string | null }> {
  const entries: Array<{ key: string; value: string | null }> = [];
  for (const record of out.split("\0")) {
    if (record === "") continue;
    const nl = record.indexOf("\n");
    entries.push(nl < 0 ? { key: record, value: null } : { key: record.slice(0, nl), value: record.slice(nl + 1) });
  }
  return entries;
}

/** `https://user:token@host/…` → `https://***@host/…`, anywhere in the text. */
export const stripUserinfo = (text: string): string => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/gi, "$1***@");

/**
 * Sections whose values are shown. Anything else (`alias.*`, `credential.*`,
 * `http.*`, tool sections like `gitlab.*`) shows its key only: tools keep tokens
 * under keys of their own choosing, so the default is to hide.
 */
const SHOWN_SECTIONS = new Set([
  "core", "extensions", "init", "branch", "remote", "submodule", "user", "commit", "tag", "merge", "pull",
  "push", "rebase", "diff", "fetch", "gc", "index", "pack", "status", "log", "color", "i18n", "help", "advice",
  "rerere", "maintenance", "worktree", "feature", "protocol", "url", "hook",
]);

/**
 * Variable names hidden even inside a shown section: secret-looking ones, proxies
 * (`user:pass@proxy` needs no scheme) and commands git runs (`core.sshCommand`,
 * `diff.*.textconv`, `merge.*.driver`…), which can carry a password inline.
 */
const SECRET_NAME = /pass|token|secret|auth|cred|cookie|header|private|key$|proxy|command$|askpass|uploadpack|receivepack|textconv|driver|helper|editor|pager|program$|fsmonitor/i;

/** A config entry as it may leave the machine. */
export function redactConfig(key: string, value: string | null): ConfigEntry {
  const shownKey = stripUserinfo(key);
  const dot = key.indexOf(".");
  const section = (dot < 0 ? key : key.slice(0, dot)).toLowerCase();
  const name = key.slice(key.lastIndexOf(".") + 1);
  // `hook.<name>.command` is a hook (shown like the hook scripts are).
  const hookCommand = section === "hook" && name.toLowerCase() === "command";
  if (!SHOWN_SECTIONS.has(section) || (SECRET_NAME.test(name) && !hookCommand)) return { key: shownKey, value: null, hidden: value !== null };
  return { key: shownKey, value: value === null ? null : stripUserinfo(value), hidden: false };
}
