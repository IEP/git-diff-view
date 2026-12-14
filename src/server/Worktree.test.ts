import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { mkdtemp, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INDEX, otherWorktreeRev, WORKTREE } from "@/shared/api";
import { noIndexNameStatus, noIndexNumstat, noIndexPatch, trimPatch } from "@/shared/gitText";
import { diffRange, Git, sideOf, untrackedPatch } from "./Git";

describe("diffRange", () => {
  const c = sideOf("a".repeat(40));
  const i = sideOf(INDEX);
  const w = sideOf(WORKTREE);
  test("maps every pair to git diff arguments", () => {
    expect(diffRange(c, sideOf("b".repeat(40)))).toEqual(["a".repeat(40), "b".repeat(40)]);
    expect(diffRange(c, i)).toEqual(["--cached", "a".repeat(40)]);
    expect(diffRange(c, w)).toEqual(["a".repeat(40)]);
    expect(diffRange(i, w)).toEqual([]);
    expect(diffRange(i, c)).toEqual(["-R", "--cached", "a".repeat(40)]);
    expect(diffRange(w, c)).toEqual(["-R", "a".repeat(40)]);
    expect(diffRange(w, i)).toEqual(["-R"]);
    expect(diffRange(w, w)).toBeNull();
    expect(diffRange(i, i)).toBeNull();
  });
});

describe("git diff --no-index over staged copies", () => {
  test("paths lose the a/ or b/ staging folder; adds and deletes are one path", () => {
    expect(noIndexNameStatus("M\0a/x.txt\0R087\0a/old\0b/new\0A\0b/M\0")).toBe("M\0x.txt\0R087\0old\0new\0A\0M\0");
    expect(noIndexNumstat("1\t1\ta/x.txt\0" + "2\t0\t\0/dev/null\0b/n.txt\0" + "0\t3\t\0a/d.txt\0/dev/null\0" + "0\t0\t\0a/o\0b/p\0")).toBe(
      "1\t1\tx.txt\0" + "2\t0\tn.txt\0" + "0\t3\td.txt\0" + "0\t0\t\0o\0p\0",
    );
  });
  test("the header of an added or deleted file names both sides", () => {
    expect(noIndexPatch("diff --git b/n x b/n x\n--- /dev/null\n")).toBe("diff --git a/n x b/n x\n--- /dev/null\n");
    expect(noIndexPatch('diff --git "a/q\\"" "a/q\\""\n')).toBe('diff --git "a/q\\"" "b/q\\""\n');
    expect(noIndexPatch("diff --git a/x b/x\n")).toBe("diff --git a/x b/x\n");
    expect(noIndexPatch("diff --git a/o b/n\nrename from a/o\nrename to b/n\n")).toBe("diff --git a/o b/n\nrename from o\nrename to n\n");
  });
  test("trimPatch keeps whole files that fit", () => {
    const one = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n";
    const big = "diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -0,0 +1,3 @@\n+1\n+2\n+3\n";
    expect(trimPatch(one + big, 2)).toEqual({ patch: one, partial: true });
    expect(trimPatch(one + big, 5)).toEqual({ patch: one + big, partial: false });
  });
});

describe("untrackedPatch", () => {
  test("adds every line and flags a missing final newline", () => {
    expect(untrackedPatch("n.txt", "a\nb", "100644", "added")).toBe(
      "diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n",
    );
    expect(untrackedPatch("n.txt", "x\n", "100755", "deleted")).toBe(
      "diff --git a/n.txt b/n.txt\ndeleted file mode 100755\n--- a/n.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n",
    );
  });
});

describe("uncommitted changes (real repository)", () => {
  let dir: string;
  let head: string;
  const sh = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const run = <A, E>(f: (git: Git["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.flatMap(Effect.service(Git), f).pipe(Effect.provide(Git.layer(dir))));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gdv-wt-"));
    sh("init", "-q", "-b", "main");
    await writeFile(join(dir, "staged.txt"), "one\n");
    await writeFile(join(dir, "unstaged.txt"), "one\n");
    await writeFile(join(dir, ".gitignore"), "secret.env\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "init");
    head = sh("rev-parse", "HEAD");
    await writeFile(join(dir, "staged.txt"), "one\ntwo\n");
    sh("add", "staged.txt");
    await writeFile(join(dir, "unstaged.txt"), "one\nthree\n");
    await writeFile(join(dir, "new.txt"), "fresh\nfile");
    await writeFile(join(dir, "secret.env"), "TOKEN=1\n");
    await mkdir(join(dir, "outside"));
    await symlink("/etc", join(dir, "etc-link"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const paths = (r: { files: ReadonlyArray<{ path: string; status: string }> }) => r.files.map((f) => `${f.status} ${f.path}`);

  test("HEAD → working tree shows staged, unstaged and untracked, never ignored", async () => {
    const r = await run((g) => g.compare("HEAD", WORKTREE));
    expect(r.head.sha).toBe(WORKTREE);
    expect(paths(r)).toEqual(["added etc-link", "added new.txt", "modified staged.txt", "modified unstaged.txt"]);
    expect(r.files.find((f) => f.path === "new.txt")).toMatchObject({ additions: 2, deletions: 0 });
  });

  test("HEAD → index shows only staged changes", async () => {
    expect(paths(await run((g) => g.compare(head, INDEX)))).toEqual(["modified staged.txt"]);
  });

  test("index → working tree shows unstaged and untracked", async () => {
    expect(paths(await run((g) => g.compare(INDEX, WORKTREE)))).toEqual([
      "added etc-link",
      "added new.txt",
      "modified unstaged.txt",
    ]);
  });

  test("working tree → HEAD is the reverse", async () => {
    const r = await run((g) => g.compare(WORKTREE, "HEAD"));
    expect(paths(r)).toEqual(["deleted etc-link", "deleted new.txt", "modified staged.txt", "modified unstaged.txt"]);
    expect(r.files.find((f) => f.path === "unstaged.txt")).toMatchObject({ additions: 0, deletions: 1 });
  });

  test("file diff reads each side from the right place", async () => {
    const staged = await run((g) => g.fileDiff(head, INDEX, "staged.txt", null));
    expect([staged.oldContent, staged.newContent]).toEqual(["one\n", "one\ntwo\n"]);
    const unstaged = await run((g) => g.fileDiff(INDEX, WORKTREE, "unstaged.txt", null));
    expect([unstaged.oldContent, unstaged.newContent]).toEqual(["one\n", "one\nthree\n"]);
    expect(unstaged.patch).toContain("+three");
  });

  test("untracked files get a synthesized patch", async () => {
    const d = await run((g) => g.fileDiff("HEAD", WORKTREE, "new.txt", null));
    expect(d.patch).toContain("@@ -0,0 +1,2 @@\n+fresh\n+file");
    expect(d.newContent).toBe("fresh\nfile");
    const link = await run((g) => g.fileDiff("HEAD", WORKTREE, "etc-link", null));
    expect(link.newContent).toBe("/etc"); // the link text, not the directory
  });

  test("refuses paths git doesn't list: .git, ignored files, traversal, through symlinks", async () => {
    for (const path of [".git/config", "secret.env", "etc-link/hosts"]) {
      const d = await run((g) => g.fileDiff("HEAD", WORKTREE, path, null));
      expect(d.newContent).toBeNull();
    }
    for (const path of ["../x", "/etc/hosts", "a/./b", "a//b"]) {
      const err = await run((g) => Effect.flip(g.fileDiff("HEAD", WORKTREE, path, null)));
      expect(err._tag).toBe("InvalidRef");
    }
  });
});

describe("uncommitted edge cases (real repository)", () => {
  let dir: string;
  const sh = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const run = <A, E>(f: (git: Git["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.flatMap(Effect.service(Git), f).pipe(Effect.provide(Git.layer(dir))));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gdv-edge-"));
    sh("init", "-q", "-b", "main");
    await writeFile(join(dir, ".gitattributes"), "*.txt text eol=crlf\n");
    await writeFile(join(dir, "crlf.txt"), "a\r\nb\r\n");
    await writeFile(join(dir, "old-name.md"), "the same body\nacross a rename\nwith enough lines\n");
    await writeFile(join(dir, "dropped.md"), "kept on disk\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "init");
    await writeFile(join(dir, "crlf.txt"), "a\r\nB\r\n");
    sh("mv", "old-name.md", "new-name.md");
    sh("rm", "-q", "--cached", "dropped.md");
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test("a staged rename is a rename both ways", async () => {
    const fwd = await run((g) => g.compare("HEAD", INDEX));
    expect(fwd.files.find((f) => f.path === "new-name.md")).toMatchObject({ status: "renamed", oldPath: "old-name.md" });
    const back = await run((g) => g.compare(INDEX, "HEAD"));
    expect(back.files.find((f) => f.path === "old-name.md")).toMatchObject({ status: "renamed", oldPath: "new-name.md" });
  });

  test("git rm --cached: deleted in the list and in the diff", async () => {
    const r = await run((g) => g.compare("HEAD", WORKTREE));
    expect(r.files.filter((f) => f.path === "dropped.md").map((f) => f.status)).toEqual(["deleted"]);
    const d = await run((g) => g.fileDiff("HEAD", WORKTREE, "dropped.md", null));
    expect(d.patch).toContain("deleted file mode");
  });

  test("eol-converted files ship hunks only", async () => {
    const d = await run((g) => g.fileDiff("HEAD", WORKTREE, "crlf.txt", null));
    expect(d.patch).toContain("+B");
    expect([d.oldContent, d.newContent, d.tooLarge]).toEqual([null, null, false]);
  });
});

describe("linked worktrees (real repository)", () => {
  let dir: string;
  const sh = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const refsIn = (repo: string) =>
    Effect.runPromise(Effect.flatMap(Effect.service(Git), (g) => g.refs).pipe(Effect.provide(Git.layer(repo))));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gdv-linked-"));
    await mkdir(join(dir, "main"));
    sh(join(dir, "main"), "init", "-q", "-b", "main");
    await writeFile(join(dir, "main", "a.txt"), "a\n");
    sh(join(dir, "main"), "add", ".");
    sh(join(dir, "main"), "commit", "-q", "-m", "init");
    sh(join(dir, "main"), "branch", "idle");
    sh(join(dir, "main"), "worktree", "add", "-q", "-b", "feature/x", join(dir, "agent-tree"));
    // The other worktree: one commit, then uncommitted edits, an untracked file, an ignored one.
    const tree = join(dir, "agent-tree");
    await writeFile(join(tree, ".gitignore"), "secret.env\n");
    await writeFile(join(tree, "a.txt"), "a\ncommitted\n");
    await writeFile(join(tree, "moved-from.md"), "a body long enough\nto be seen as\nthe same file\n");
    await mkdir(join(tree, "d"));
    await writeFile(join(tree, "d", "x.txt"), "in d\n");
    await mkdir(join(tree, "e"));
    await writeFile(join(tree, "e", "x.txt"), "in e\n");
    sh(tree, "add", ".");
    sh(tree, "commit", "-q", "-m", "feature");
    await writeFile(join(tree, "a.txt"), "a\ncommitted\nnot yet\n");
    await writeFile(join(tree, "draft.txt"), "untracked\n");
    await writeFile(join(tree, "secret.env"), "TOKEN=1\n");
    sh(tree, "mv", "moved-from.md", "moved-to.md");
    await symlink("/etc", join(tree, "etc-link"));
    // A tracked folder swapped for an absolute link to another tracked folder, unstaged.
    await rm(join(tree, "d"), { recursive: true });
    await symlink(join(tree, "e"), join(tree, "d"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const worktreeOf = (refs: { branches: ReadonlyArray<{ name: string; worktree?: string }> }) =>
    Object.fromEntries(refs.branches.map((b) => [b.name, b.worktree ? b.worktree.split("/").pop() : null]));

  test("branches checked out elsewhere carry that worktree's path; this one's and idle ones don't", async () => {
    expect(worktreeOf(await refsIn(join(dir, "main")))).toEqual({ main: null, idle: null, "feature/x": "agent-tree" });
    expect(worktreeOf(await refsIn(join(dir, "agent-tree")))).toEqual({ main: "main", idle: null, "feature/x": null });
  });

  const runIn = <A, E>(repo: string, f: (git: Git["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.flatMap(Effect.service(Git), f).pipe(Effect.provide(Git.layer(repo))));
  const other = otherWorktreeRev("feature/x");

  test("another worktree's files are a side: uncommitted, untracked and renamed, never ignored", async () => {
    const r = await runIn(join(dir, "main"), (g) => g.compare("main", other));
    expect(r.base.sha).not.toBe(other);
    expect(r.head.sha).toBe(other);
    expect(r.files.map((f) => `${f.status} ${f.path}${f.oldPath ? ` < ${f.oldPath}` : ""}`)).toEqual([
      "added .gitignore",
      "modified a.txt",
      "added d", // git's view: an untracked link, and nothing beyond it
      "added draft.txt",
      "added e/x.txt",
      "added etc-link",
      "added moved-to.md",
    ]);
    expect(r.files.find((f) => f.path === "a.txt")).toMatchObject({ additions: 2, deletions: 0 });
  });

  test("a rename in the other worktree is a rename", async () => {
    const r = await runIn(join(dir, "main"), (g) => g.compare("feature/x", other));
    expect(r.files.find((f) => f.path === "moved-to.md")).toMatchObject({ status: "renamed", oldPath: "moved-from.md" });
    const d = await runIn(join(dir, "main"), (g) => g.fileDiff("feature/x", other, "moved-to.md", "moved-from.md"));
    expect(d.patch).toContain("diff --git a/moved-from.md b/moved-to.md\nsimilarity index 100%\nrename from moved-from.md\nrename to moved-to.md\n");
    const p = await runIn(join(dir, "main"), (g) => g.patch("feature/x", other, 1000));
    expect(p.patch).toContain("rename from moved-from.md\nrename to moved-to.md\n");
  });

  test("a folder swapped for a link stages without writing through it", async () => {
    const r = await runIn(join(dir, "main"), (g) => g.compare("feature/x", other));
    expect(r.files.map((f) => f.path)).toContain("d");
    expect(await Bun.file(join(dir, "agent-tree", "e", "x.txt")).text()).toBe("in e\n");
    const back = await runIn(join(dir, "main"), (g) => g.compare(other, "feature/x"));
    expect(back.files.map((f) => f.path)).toContain("d");
    expect(await Bun.file(join(dir, "agent-tree", "e", "x.txt")).text()).toBe("in e\n");
  });

  test("its file diff carries the edits on disk", async () => {
    const d = await runIn(join(dir, "main"), (g) => g.fileDiff(other, WORKTREE, "a.txt", null));
    expect(d.oldContent).toBe("a\ncommitted\nnot yet\n");
    expect(d.newContent).toBe("a\n");
    expect(d.patch).toStartWith("diff --git a/a.txt b/a.txt\n");
    expect(d.patch).toContain("-not yet");
    const link = await runIn(join(dir, "main"), (g) => g.fileDiff("main", other, "etc-link", null));
    expect(link.newContent).toBe("/etc");
    const secret = await runIn(join(dir, "main"), (g) => g.fileDiff("main", other, "secret.env", null));
    expect([secret.newContent, secret.patch]).toEqual([null, ""]);
  });

  test("the search patch matches", async () => {
    const p = await runIn(join(dir, "main"), (g) => g.patch(WORKTREE, other, 1000));
    expect(p.partial).toBe(false);
    expect(p.patch).toContain("diff --git a/draft.txt b/draft.txt\nnew file mode 100644");
    expect(p.patch).toContain("+not yet");
    expect(p.patch).not.toContain("TOKEN");
  });

  test("only a branch checked out in another worktree resolves", async () => {
    for (const branch of ["main", "idle", "nope", "feature/*"]) {
      const err = await runIn(join(dir, "main"), (g) => Effect.flip(g.resolve(otherWorktreeRev(branch))));
      expect(err._tag).toBe("InvalidRef");
    }
    // From inside the other worktree, main's folder is the other one.
    const r = await runIn(join(dir, "agent-tree"), (g) => g.compare(otherWorktreeRev("main"), WORKTREE));
    expect(r.files.map((f) => f.path)).toContain("draft.txt");
  });

  test("repo info lists the other worktrees with their tip and uncommitted count", async () => {
    const [fromMain, fromTree] = await Promise.all([
      runIn(join(dir, "main"), (g) => g.info),
      runIn(join(dir, "agent-tree"), (g) => g.info),
    ]);
    // Counted from outside exactly as that checkout counts itself.
    expect(fromTree.uncommitted).toBeGreaterThan(0);
    // git records the realpath (macOS tmpdir is behind /private): compare folder names.
    const named = (wts: typeof fromMain.worktrees) => wts.map((wt) => ({ ...wt, path: wt.path.split("/").pop() }));
    expect(named(fromMain.worktrees)).toEqual([{ branch: "feature/x", path: "agent-tree", sha: fromTree.headSha!, uncommitted: fromTree.uncommitted }]);
    expect(named(fromTree.worktrees)).toEqual([{ branch: "main", path: "main", sha: fromMain.headSha!, uncommitted: fromMain.uncommitted }]);
  });

  test("the graph tags the same branch chips", async () => {
    const graph = await Effect.runPromise(
      Effect.flatMap(Effect.service(Git), (g) => g.graph(10)).pipe(Effect.provide(Git.layer(join(dir, "main")))),
    );
    const chips = graph.commits.flatMap((c) => c.refs).map((r) => `${r.kind} ${r.name}${r.worktree ? ` @ ${r.worktree.split("/").pop()}` : ""}`);
    expect(chips.sort()).toEqual(["branch feature/x @ agent-tree", "branch idle", "branch main", "head HEAD"]);
  });
});
