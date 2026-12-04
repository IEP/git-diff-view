import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfigList, redactConfig, stripUserinfo } from "@/shared/repoSetup";
import { Git } from "./Git";

describe("config redaction", () => {
  test("parses -z output, bare keys included", () => {
    expect(parseConfigList("core.bare\nfalse\0core.fsmonitor\0a.b\nx\ny\0")).toEqual([
      { key: "core.bare", value: "false" },
      { key: "core.fsmonitor", value: null },
      { key: "a.b", value: "x\ny" },
    ]);
  });
  test("strips URL credentials from keys and values", () => {
    expect(stripUserinfo("https://u:tok@host/x and ssh://git@h/y")).toBe("https://***@host/x and ssh://***@h/y");
    expect(stripUserinfo("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
    expect(stripUserinfo("https://u:p@ss@host/x?a=b@c")).toBe("https://***@host/x?a=b@c");
    expect(redactConfig("url.https://tok@host/.insteadof", "https://host/")).toEqual({ key: "url.https://***@host/.insteadof", value: "https://host/", hidden: false });
  });
  test("hides unknown sections and secret-looking names", () => {
    expect(redactConfig("gitlab.token", "glpat-x")).toEqual({ key: "gitlab.token", value: null, hidden: true });
    expect(redactConfig("alias.sync", "!curl -H x")).toMatchObject({ value: null, hidden: true });
    expect(redactConfig("user.signingkey", "ABC")).toMatchObject({ value: null, hidden: true });
    expect(redactConfig("hook.lint.command", "bun lint")).toMatchObject({ value: "bun lint", hidden: false });
    expect(redactConfig("diff.x.textconv", "decrypt --key k")).toMatchObject({ hidden: true });
    expect(redactConfig("core.hookspath", ".githooks")).toEqual({ key: "core.hookspath", value: ".githooks", hidden: false });
  });
});

describe("Git.setup (real repository)", () => {
  let dir: string;
  let outside: string;
  const SECRETS = ["s3cr3t-url-token", "s3cr3t-header", "s3cr3t-insteadof", "s3cr3t-foo", "s3cr3t-outside", "s3cr3t-proxy", "s3cr3t-ssh", "s3cr3t-env", "s3cr3t-at"];
  const sh = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const setup = () => Effect.runPromise(Effect.flatMap(Effect.service(Git), (g) => g.setup).pipe(Effect.provide(Git.layer(dir))));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gdv-setup-"));
    outside = await mkdtemp(join(tmpdir(), "gdv-outside-"));
    sh("init", "-q", "-b", "main");
    sh("config", "remote.origin.url", "https://me:s3cr3t-url-token@example.com/r.git");
    sh("config", "http.https://example.com/.extraheader", "Authorization: Bearer s3cr3t-header");
    sh("config", "url.https://s3cr3t-insteadof@example.com/.insteadOf", "https://example.com/");
    sh("config", "foo.token", "s3cr3t-foo");
    sh("config", "core.hooksPath", ".githooks");
    sh("config", "remote.origin.proxy", "me:s3cr3t-proxy@proxy:8080");
    sh("config", "core.sshCommand", "sshpass -p s3cr3t-ssh ssh");
    sh("config", "remote.origin.pushurl", "https://u:p@s3cr3t-at@example.com/r.git");
    await mkdir(join(dir, ".githooks"));
    await mkdir(join(dir, "scripts"));
    await writeFile(join(dir, ".githooks", "pre-commit"), "#!/bin/sh\nbun test\n");
    await chmod(join(dir, ".githooks", "pre-commit"), 0o755);
    await writeFile(join(dir, ".githooks", "commit-msg"), "#!/bin/sh\nexit 0\n"); // not executable
    await writeFile(join(dir, ".githooks", "pre-push.sample"), "#!/bin/sh\n");
    await writeFile(join(dir, ".githooks", "notes.txt"), "not a hook\n");
    await writeFile(join(dir, "scripts", "post-merge.sh"), "#!/bin/sh\nbun install\n");
    await chmod(join(dir, "scripts", "post-merge.sh"), 0o755);
    await symlink("../scripts/post-merge.sh", join(dir, ".githooks", "post-merge"));
    await writeFile(join(outside, "secret"), "s3cr3t-outside\n");
    await symlink(join(outside, "secret"), join(dir, ".githooks", "pre-rebase"));
    await writeFile(join(dir, ".git", "info", "exclude"), "*.local\n");
    // Links a pulled commit could plant in a tracked hooks dir: neither target may be read.
    await symlink("../.git/config", join(dir, ".githooks", "pre-push"));
    await writeFile(join(dir, ".gitignore"), ".env\n");
    await writeFile(join(dir, ".env"), "TOKEN=s3cr3t-env\n");
    await symlink("../.env", join(dir, ".githooks", "post-checkout"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  test("lists the hooks git would run, from core.hooksPath", async () => {
    const s = await setup();
    expect(s.hooksDir).toBe(".githooks");
    expect(s.hooks.map((h) => h.name).sort()).toEqual(["commit-msg", "post-checkout", "post-merge", "pre-commit", "pre-push", "pre-rebase"]);
    const by = Object.fromEntries(s.hooks.map((h) => [h.name, h]));
    expect(by["pre-commit"]).toMatchObject({ executable: true, symlink: null, content: "#!/bin/sh\nbun test\n" });
    expect(by["commit-msg"]!.executable).toBe(false);
    expect(by["post-merge"]).toMatchObject({ executable: true, symlink: "../scripts/post-merge.sh", content: "#!/bin/sh\nbun install\n" });
    expect(by["pre-rebase"]).toMatchObject({ content: null, symlink: join(outside, "secret") });
    expect(by["pre-push"]).toMatchObject({ content: null, symlink: "../.git/config" });
    expect(by["post-checkout"]).toMatchObject({ content: null, symlink: "../.env" });
    expect(s.exclude).toBe("*.local\n");
  });

  test("never ships a credential", async () => {
    const s = await setup();
    const json = JSON.stringify(s);
    for (const secret of SECRETS) expect(json).not.toContain(secret);
    expect(s.config.find((e) => e.key === "remote.origin.url")?.value).toBe("https://***@example.com/r.git");
    expect(s.config.find((e) => e.key === "core.hookspath")?.value).toBe(".githooks");
    expect(s.config.find((e) => e.key === "foo.token")).toMatchObject({ hidden: true, value: null });
    expect(s.config.find((e) => e.key === "remote.origin.pushurl")?.value).toBe("https://***@example.com/r.git");
    expect(s.config.find((e) => e.key === "remote.origin.proxy")).toMatchObject({ hidden: true });
  });

  test("reads hooks from .git/hooks in a linked worktree", async () => {
    sh("config", "--unset", "core.hooksPath");
    await writeFile(join(dir, ".git", "hooks", "pre-push"), "#!/bin/sh\n");
    await chmod(join(dir, ".git", "hooks", "pre-push"), 0o755);
    sh("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
    const wt = join(outside, "wt");
    sh("worktree", "add", "-q", wt);
    const s = await Effect.runPromise(Effect.flatMap(Effect.service(Git), (g) => g.setup).pipe(Effect.provide(Git.layer(wt))));
    expect(s.hooks.map((h) => h.name)).toContain("pre-push");
  });
});
