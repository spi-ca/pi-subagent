import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ExecutionTree } from "../../src/ui/execution-tree";
import type { TreePermitLease } from "../../src/runtime/tree-permit-authority";
import {
  SubagentUxRegistry,
  formatSubagentUxCompactStatus,
  formatSubagentUxDetail,
  formatSubagentUxFooter,
  formatSubagentUxList,
  parseSubagentsCommand,
  subagentUxTerminalNotification,
} from "../../src/core/subagent-ux";

test("read-only nested snapshots join exact parents, bound depth and reject replacement links", async () => {
  if (process.platform === "win32") return;
  const authorityDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ux-tree-")));
  await fs.chmod(authorityDir, 0o700);
  try {
    const lease = (id: string, owner: string) => ({ id, authority: { authorityDir, inheritedLease: { id: owner } } }) as TreePermitLease;
    const root = new ExecutionTree(false);
    const registry = new SubagentUxRegistry();
    const group = registry.start({ agent: "parallel", kind: "background" });
    const parents = Array.from({ length: 20 }, (_, n) => {
      const row = root.start(group.id, "Scout");
      row.starting(lease(`child-${n}`, "root")); row.working(); return row;
    });
    await Promise.all([0, 1].map(async n => {
      let owner = `child-${n}`;
      for (let depth = 2; depth <= 5; depth++) {
        const view = new ExecutionTree(true);
        const child = view.start("private-local-id", "\u001b[31mWorker\u202e한");
        const id = `${owner}-${depth}`;
        child.starting(lease(id, owner)); child.working();
        if (depth === 5) child.set(n ? "failed" : "blocked report");
        await view.flush(); owner = id;
      }
    }));
    const text = await root.render([group]);
    assert.match(text, /Scout · working.*\n  ↳ Worker한/);
    assert.match(text, /Scout #2 · working.*\n  ↳ Worker한/);
    assert.match(text, /        ↳ ! Worker한 · blocked report/);
    assert.match(text, /        ↳ ! Worker한 · failed/);
    assert.doesNotMatch(text, /private-local-id|child-|\u202e|\x1b/);
    assert.equal(root.summary(), "20 active");
    parents[0].set("cancelled"); parents[0].set("working");
    assert.match(await root.render([group]), /Scout · cancelled.*\n  ↳ Worker한 · unknown/);
    const dir = path.join(authorityDir, "views");
    await fs.rename(dir, path.join(authorityDir, "old"));
    await fs.symlink("old", dir);
    assert.doesNotMatch(await root.render([group]), /Worker/);
  } finally { await fs.rm(authorityDir, { recursive: true, force: true }); }
});

test("native attention is parent-bound and never changes the scheduler outcome", async () => {
  const view = new ExecutionTree(false);
  const group = new SubagentUxRegistry().start({ agent: "Scout", kind: "foreground" });
  const child = view.start(group.id, "Scout", { stageIndex: 1, taskIndex: 3 });
  child.working("t2");
  const rows = new Map([["t2", { parent: "t1", state: "blocked" }]]);
  assert.match(await view.render([group], { root: "t1", rows }), /! Scout · waiting .*t2 · stage 2 · task 4/);
  assert.match(await view.render([group], { root: "t3", rows }), /Scout · unknown/);
  assert.match(await view.render([{ ...group, status: "cancelling" }]), /Scout · cancelling/);
  child.set("completed");
  assert.match(await view.render([group], { root: "t1", rows }), /Scout · completed/);
});

describe("SubagentUxRegistry", () => {
  test("keeps only sanitized immutable presentation snapshots", () => {
    let now = 10;
    const registry = new SubagentUxRegistry({ now: () => now, createId: () => "job-1" });
    const job = registry.start({
      agent: "\x1b[31mwor\u202eker\x1b[0m\n",
      kind: "background",
      task: "do not expose this",
      path: "/secret/path",
      secret: "do not expose this either",
    });

    assert.deepEqual(job, {
      id: "job-1",
      agent: "worker",
      kind: "background",
      status: "running",
      generation: 0,
      startedAt: 10,
      updatedAt: 10,
    });
    assert.ok(Object.isFrozen(job));
    assert.equal(JSON.stringify(job).includes("secret"), false);
    assert.equal(JSON.stringify(job).includes("task"), false);
    assert.equal(JSON.stringify(job).includes("path"), false);

    now = 12;
    const completed = registry.complete("job-1")!;
    assert.equal(completed.status, "completed");
    assert.equal(completed.completedAt, 12);
    assert.deepEqual(registry.snapshot().active, []);
    assert.equal(registry.snapshot().recent[0]?.id, "job-1");
  });

  test("validates generation-fenced determinate progress and completes it on terminal state", () => {
    let now = 0;
    const registry = new SubagentUxRegistry({ now: () => ++now, createId: () => "progress" });
    const job = registry.start({ agent: "worker", kind: "foreground", progressTotal: 3 });
    assert.deepEqual(job.progress, { completed: 0, total: 3 });
    assert.equal(registry.updateProgress(job.id, 2, 3)?.progress?.completed, 2);
    assert.equal(registry.updateProgress(job.id, 4, 3), undefined);
    assert.equal(registry.updateProgress(job.id, 1, 0), undefined);
    assert.equal(registry.updateProgress(job.id, 1, 3, registry.captureGeneration() + 1), undefined);
    assert.deepEqual(registry.complete(job.id)?.progress, { completed: 3, total: 3 });
    assert.throws(() => registry.start({ id: "invalid-progress", agent: "worker", kind: "foreground", progressTotal: 0 }), /progressTotal/);
  });

  test("updates preview and progress atomically while preserving heartbeat freshness", () => {
    let now = 10;
    const registry = new SubagentUxRegistry({ now: () => now, createId: () => "atomic" });
    const job = registry.start({ agent: "worker", kind: "foreground" });
    const observed: Array<ReturnType<typeof registry.snapshot>> = [];
    registry.subscribe((value) => observed.push(value));

    now = 11;
    const first = registry.updatePartial(job.id, {
      preview: "\x1b[31mworking\x1b[0m",
      progress: { completed: 1, total: 3 },
    })!;
    assert.equal(first.updatedAt, 11);
    assert.deepEqual(first.progress, { completed: 1, total: 3 });
    assert.equal(first.preview, "working");
    assert.equal(observed.length, 1, "one partial produces one immutable observer snapshot");
    assert.ok(Object.isFrozen(observed[0]));
    assert.equal(observed[0]!.active[0]!.updatedAt, 11);

    now = 12;
    const heartbeat = registry.updatePartial(job.id, {
      preview: "working",
      progress: { completed: 1, total: 3 },
    })!;
    assert.equal(heartbeat.updatedAt, 12, "repeated valid values remain a fresh heartbeat");
    assert.equal(observed.length, 2);

    assert.equal(registry.updatePartial(job.id, { progress: { completed: 4, total: 3 } }), undefined);
    assert.equal(registry.updatePartial("missing", { preview: "working" }), undefined);
    assert.equal(registry.updatePartial(job.id, { preview: "\n\t" })?.updatedAt, 12);
    assert.equal(registry.updatePartial(job.id, {})?.updatedAt, 12);
    assert.equal(registry.updatePartial(job.id, null as never), undefined);
    assert.equal(registry.updatePartial(job.id, { preview: "working" }, registry.captureGeneration() + 1), undefined);
    assert.equal(observed.length, 2, "invalid, missing, and stale partials do not emit");
  });

  test("uses exact full IDs and makes cancellation idempotent", () => {
    let now = 1;
    const ids = ["full-id-one", "full-id-two"];
    const registry = new SubagentUxRegistry({ now: () => ++now, createId: () => ids.shift()! });
    let cancelled = 0;
    registry.start({ agent: "one", kind: "foreground", cancel: () => { cancelled += 1; } });
    registry.start({ agent: "two", kind: "background" });

    assert.deepEqual(registry.cancel("full-id"), { found: false, changed: false });
    const first = registry.cancel("full-id-one");
    assert.equal(first.found, true);
    assert.equal(first.changed, true);
    assert.equal(first.snapshot?.status, "cancelling");
    assert.equal(cancelled, 1);
    const repeated = registry.cancel("full-id-one");
    assert.equal(repeated.found, true);
    assert.equal(repeated.changed, false);
    assert.equal(repeated.snapshot?.status, "cancelling");
    assert.equal(cancelled, 1);

    assert.equal(registry.cancelled("full-id-one")?.status, "cancelled");
    assert.equal(registry.cancel("full-id-one").changed, false);
  });

  test("orders attention-first while retaining authoritative snapshot status", () => {
    let now = 0;
    let id = 0;
    const registry = new SubagentUxRegistry({ now: () => ++now, createId: () => `job-${++id}` });
    const running = registry.start({ agent: "running", kind: "foreground" });
    const cancelling = registry.start({ agent: "cancelling", kind: "foreground" });
    registry.cancel(cancelling.id);
    const completed = registry.start({ agent: "completed", kind: "background" });
    registry.complete(completed.id);
    const failed = registry.start({ agent: "failed", kind: "background" });
    registry.fail(failed.id);
    const cancelled = registry.start({ agent: "cancelled", kind: "background" });
    registry.cancelled(cancelled.id);

    assert.deepEqual(registry.list().map((job) => [job.id, job.status]), [
      [failed.id, "failed"],
      [cancelling.id, "cancelling"],
      [running.id, "running"],
      [completed.id, "completed"],
      [cancelled.id, "cancelled"],
    ]);
    const list = formatSubagentUxList([cancelled, completed, running, cancelling, failed].map((job) => registry.get(job.id)!));
    assert.ok(list.indexOf("- failed") < list.indexOf("- cancelling"));
    assert.ok(list.indexOf("- cancelling") < list.indexOf("- running"));
    assert.ok(list.indexOf("- running") < list.indexOf("- completed"));
    assert.match(list, /- cancelled · – cancelled/);
    assert.doesNotMatch(list, /omitted/);
    for (const job of [cancelled, completed, running, cancelling, failed]) assert.ok(list.includes(`id: ${job.id} ·`));
    assert.match(list, /id: job-/, "explicit diagnostic lists expose exact command targets");
  });

  test("bounds recent history, emits immutable observer state, and fences a reset generation", () => {
    let now = 0;
    let id = 0;
    const registry = new SubagentUxRegistry({ recentLimit: 1, now: () => ++now, createId: () => `job-${++id}` });
    const observed: number[] = [];
    const unsubscribe = registry.subscribe((snapshot) => {
      assert.ok(Object.isFrozen(snapshot));
      assert.ok(Object.isFrozen(snapshot.active));
      observed.push(snapshot.generation);
    });

    const first = registry.start({ agent: "first", kind: "foreground" });
    const token = registry.captureGeneration();
    const second = registry.start({ agent: "second", kind: "background" });
    registry.fail(second.id);
    registry.complete(first.id);
    assert.deepEqual(registry.snapshot().recent.map((job) => job.id), ["job-1"]);

    assert.equal(registry.reset(), 1);
    assert.equal(registry.complete(second.id, token), undefined);
    assert.deepEqual(registry.list(), []);
    unsubscribe();
    registry.start({ agent: "third", kind: "foreground" });
    assert.equal(observed.length, 5);
  });
});

describe("subagents command and status formatting", () => {
  test("parses only complete supported commands", () => {
    assert.deepEqual(parseSubagentsCommand(""), { kind: "list" });
    assert.deepEqual(parseSubagentsCommand("  list  "), { kind: "list" });
    assert.deepEqual(parseSubagentsCommand("tree"), { kind: "tree" });
    assert.deepEqual(parseSubagentsCommand("doctor"), { kind: "doctor" });
    assert.deepEqual(parseSubagentsCommand("cancel full-id"), { kind: "cancel", id: "full-id" });
    for (const kind of ["details", "focus", "keep", "promote"] as const) assert.deepEqual(parseSubagentsCommand(`${kind} full-id`), { kind, id: "full-id" });
    for (const invalid of ["status", "list now", "doctor now", "cancel", "cancel full id", "cancel full-id now", "Cancel full-id", "cancel bad\u202eid", "cancel bad\u061cid", "cancel bad\u200fid"]) {
      assert.equal(parseSubagentsCommand(invalid), null, invalid);
    }
  });

  test("formats list, detail, and compact output without terminal controls in labels", () => {
    const job = new SubagentUxRegistry({ now: () => 5, createId: () => "job-1" })
      .start({ agent: "\x1b]8;;https://example.test\x07agent\x1b]8;;\x07\r\n", kind: "foreground" });
    const registry = new SubagentUxRegistry({ now: () => 6, createId: () => "preview" });
    const previewJob = registry.start({ agent: "preview", kind: "background" });
    registry.updatePreview(previewJob.id, "\x1b[31mworking\u202e now\nsecret-free\x1b[0m");
    const previewDetail = formatSubagentUxDetail(registry.get(previewJob.id)!);
    assert.match(previewDetail, /preview: working now secret-free/);
    assert.doesNotMatch(previewDetail, /\x1b|\u202e/);
    const compact = formatSubagentUxCompactStatus(job);
    const list = formatSubagentUxList([job]);
    const detail = formatSubagentUxDetail(job);

    for (const text of [compact, list, detail]) assert.doesNotMatch(text, /\x1b|\r|[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    assert.match(compact, /agent · ● running · foreground/);
    assert.match(list, /^- /);
    assert.match(detail, /^agent · ● running/m);
    assert.match(detail, /id: job-1/);
    assert.equal(formatSubagentUxList([]), "No subagents.");
    assert.equal(
      formatSubagentUxFooter({ generation: 0, active: [job], recent: [] }, 3),
      "subagents: ●1 running · ◷3 queued",
    );
    assert.equal(formatSubagentUxFooter({ generation: 0, active: [], recent: [] }), undefined);
    assert.equal(formatSubagentUxFooter({ generation: 0, active: [], recent: [] }, 2), "subagents: ◷2 queued");
    for (const status of ["running", "cancelling", "completed", "failed", "cancelled"] as const) {
      const footer = formatSubagentUxFooter({ generation: 0, active: [], recent: [{ ...job, status }] })!;
      assert.ok(footer.endsWith(`1 ${status}`));
      assert.doesNotMatch(footer, /0 (running|queued|cancelling|completed|failed|cancelled)/);
    }
    const many = Array.from({ length: 70 }, (_, i) => ({ ...job, id: `long-exact-id-${i}` }));
    const listing = formatSubagentUxList(many);
    assert.equal(listing.split("\n").length, 70);
    for (const item of many) assert.ok(listing.includes(`id: ${item.id} ·`));
    assert.throws(() => formatSubagentUxFooter({ generation: 0, active: [], recent: [] }, -1), /schedulerQueued/);
    assert.equal(subagentUxTerminalNotification("failed"), "warning");
    for (const status of ["running", "cancelling", "completed", "cancelled"] as const) {
      assert.equal(subagentUxTerminalNotification(status), null);
    }
  });
});
