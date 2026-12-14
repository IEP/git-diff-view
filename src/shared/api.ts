/**
 * Wire types shared by the Effect backend and the React frontend.
 * Plain types only: this file is imported by the browser bundle too.
 */

/**
 * Pseudo-revisions for uncommitted state. A ref name can never contain ":", so
 * these can't collide with a branch or tag. They travel in place of a SHA.
 */
export const WORKTREE = ":worktree";
export const INDEX = ":index";
export type PseudoRev = typeof WORKTREE | typeof INDEX;
export const isPseudoRev = (rev: string | null | undefined): rev is PseudoRev => rev === WORKTREE || rev === INDEX;
export const PSEUDO_LABEL: Record<PseudoRev, string> = { [WORKTREE]: "Working tree", [INDEX]: "Staged (index)" };

/**
 * The files on disk in the other linked worktree that has `branch` checked out
 * (`:worktree:feature/x`). The server finds the folder through git itself; a
 * request never names a path.
 */
const OTHER_WORKTREE = ":worktree:";
export const otherWorktreeRev = (branch: string): string => OTHER_WORKTREE + branch;
/** The branch of an `otherWorktreeRev`, or null for anything else. */
export const otherWorktreeBranch = (rev: string | null | undefined): string | null =>
  rev?.startsWith(OTHER_WORKTREE) && rev.length > OTHER_WORKTREE.length ? rev.slice(OTHER_WORKTREE.length) : null;
/** Uncommitted state of some checkout: it moves, and travels in place of a SHA. */
export const isUncommittedRev = (rev: string | null | undefined): boolean => isPseudoRev(rev) || otherWorktreeBranch(rev) !== null;

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "copied" | "typechange" | "unknown";

export interface RepoInfo {
  readonly root: string;
  readonly name: string;
  /** Current branch name, or null when HEAD is detached. */
  readonly currentBranch: string | null;
  readonly headSha: string | null;
  /** Files that differ from HEAD on disk: staged, unstaged and untracked (not ignored). */
  readonly uncommitted: number;
  /** The other linked worktrees with a branch checked out, for the graph's uncommitted rows. */
  readonly worktrees: ReadonlyArray<OtherWorktree>;
}

export interface OtherWorktree {
  readonly branch: string;
  /** Absolute folder, as git records it. */
  readonly path: string;
  /** The branch tip its files grew from. */
  readonly sha: string;
  /** Files that differ from `sha` on disk there, counted like `RepoInfo.uncommitted`. */
  readonly uncommitted: number;
}

export interface RefEntry {
  readonly name: string;
  readonly sha: string;
  readonly subject: string;
  /** Absolute path of the other linked worktree this branch is checked out in, if any. */
  readonly worktree?: string;
}

/** A worktree's folder name, as the pickers show it. */
export const worktreeLabel = (path: string): string => path.replace(/\/+$/, "").split("/").pop() || path;

export interface CommitEntry {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
}

export interface RefsResponse {
  readonly branches: ReadonlyArray<RefEntry>;
  readonly remoteBranches: ReadonlyArray<RefEntry>;
  readonly tags: ReadonlyArray<RefEntry>;
  readonly commits: ReadonlyArray<CommitEntry>;
}

export interface ResolvedRef {
  readonly ref: string;
  /** Full commit id, or `WORKTREE` / `INDEX` / an `otherWorktreeRev` for uncommitted state. */
  readonly sha: string;
}

export interface FileChange {
  readonly status: ChangeStatus;
  /** Path on the head side (for deletions: the deleted path). */
  readonly path: string;
  /** Path on the base side when it differs (renames / copies). */
  readonly oldPath: string | null;
  /** Rename / copy similarity score, 0–100. */
  readonly similarity: number | null;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

/**
 * Only added or only removed lines (new and deleted files included): side by side
 * would leave one half empty, so both viewers show these in one column.
 */
export const isOneSided = (file: Pick<FileChange, "additions" | "deletions">): boolean =>
  file.additions === 0 || file.deletions === 0;

export interface CompareResponse {
  readonly base: ResolvedRef;
  readonly head: ResolvedRef;
  readonly files: ReadonlyArray<FileChange>;
}

export interface FileDiffResponse {
  /** Unified diff text for this single file (`diff --git` header + hunks). */
  readonly patch: string;
  readonly oldContent: string | null;
  readonly newContent: string | null;
  readonly binary: boolean;
  /** Set when either side exceeded the size limit; contents are omitted then. */
  readonly tooLarge: boolean;
}

/** The GitHub repository behind one of the local remotes. Never carries the raw URL (it may embed credentials). */
export interface GitHubRepo {
  readonly owner: string;
  readonly name: string;
  /** Local remote name it was found under, e.g. "upstream" or "origin". */
  readonly remote: string;
}

export interface PullSummary {
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly baseRef: string;
  readonly headRef: string;
  readonly isDraft: boolean;
  /** Opened from a fork. */
  readonly isCrossRepository: boolean;
  readonly updatedAt: string;
  readonly url: string;
}

export interface PullsResponse {
  /** Null when no `upstream` / `origin` remote points at github.com. */
  readonly github: GitHubRepo | null;
  readonly pulls: ReadonlyArray<PullSummary>;
}

/**
 * A pull request resolved to two local commits. `base` is the merge-base of the
 * PR's base and head (GitHub's "Files changed" view), not the base branch tip.
 */
export interface PullResolved {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly baseRef: string;
  readonly headRef: string;
  readonly base: string;
  readonly head: string;
}

export type GraphRefKind = "head" | "branch" | "remote" | "tag";

export interface GraphRef {
  readonly kind: GraphRefKind;
  /** Short name: "main", "origin/main", "v1.0", or "HEAD" for a detached HEAD. */
  readonly name: string;
  /** For a branch: absolute path of the other linked worktree it is checked out in, if any. */
  readonly worktree?: string;
}

export interface GraphCommit {
  readonly sha: string;
  readonly shortSha: string;
  /** Parent ids, first parent first. May name commits outside the loaded window. */
  readonly parents: ReadonlyArray<string>;
  readonly refs: ReadonlyArray<GraphRef>;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
}

export interface GraphResponse {
  /** Newest first, children always before their parents. */
  readonly commits: ReadonlyArray<GraphCommit>;
  /** More history exists beyond `commits`. */
  readonly truncated: boolean;
}

export interface ApiErrorBody {
  readonly error: string;
  readonly message: string;
}

/** One changed line that matched a search of the current comparison. */
export interface SearchHit {
  /** Same as `FileChange.path`: the head-side path, or the deleted path. */
  readonly path: string;
  /** "old" for a removed line (numbered in the base file), "new" for an added one (head file). */
  readonly side: "old" | "new";
  readonly line: number;
  readonly text: string;
}

export interface SearchResponse {
  readonly base: ResolvedRef;
  readonly head: ResolvedRef;
  readonly hits: ReadonlyArray<SearchHit>;
  /** Matching lines in total; `hits` stops at the limit. */
  readonly total: number;
  /** The diff was too big to index completely, so later files may be missing. */
  readonly partial: boolean;
}
