// @ts-expect-error Bun runtime export is intentionally absent from @types/node.
import { describe, mock, test } from "bun:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const actualLimits = await import("../../src/core/subagent-limits");
const { createPiSubagentDashboardPublisher: createRealDashboardPublisher } = await import("../../src/integration/pi-cmux-contract");
const { createPiSubagentPresenceProducer: createRealPresenceProducer } = await import("../../src/integration/pi-presence-producer");
const createdDashboardPublishers: ReturnType<typeof createRealDashboardPublisher>[] = [];
const createdPresenceProducers: ReturnType<typeof createRealPresenceProducer>[] = [];
const dashboardLifecycleCalls: string[] = [];
const presenceLifecycleCalls: string[] = [];
mock.module("../../src/integration/pi-cmux-contract", () => ({
  createPiSubagentDashboardPublisher: (options: Parameters<typeof createRealDashboardPublisher>[0]) => {
    const publisher = createRealDashboardPublisher(options);
    createdDashboardPublishers.push(publisher);
    return {
      startSession: (sessionId: string, generation: number) => {
        dashboardLifecycleCalls.push(`start:${sessionId}:${generation}`);
        publisher.startSession(sessionId, generation);
      },
      stop: () => {
        dashboardLifecycleCalls.push("stop");
        publisher.stop();
      },
      publish: (snapshot: Parameters<typeof publisher.publish>[0]) => publisher.publish(snapshot),
      publishDetached: (value: Parameters<typeof publisher.publishDetached>[0]) => publisher.publishDetached(value),
    };
  },
}));
mock.module("../../src/integration/pi-presence-producer", () => ({
  createPiSubagentPresenceProducer: (options: Parameters<typeof createRealPresenceProducer>[0]) => {
    const producer = createRealPresenceProducer(options);
    createdPresenceProducers.push(producer);
    return {
      startSession: (sessionId: string, generation: number) => {
        presenceLifecycleCalls.push(`start:${sessionId}:${generation}`);
        return producer.startSession(sessionId, generation);
      },
      stop: () => {
        presenceLifecycleCalls.push("stop");
        producer.stop();
      },
      publish: (snapshot: Parameters<typeof producer.publish>[0]) => producer.publish(snapshot),
      beginAgentRun: () => producer.beginAgentRun(),
      settle: () => producer.settle(),
    };
  },
}));
let holdLimitResolution: Promise<void> | null = null;
let markSlowResolutionEntered: (() => void) | undefined;
const resolvedMaxActiveValues: number[] = [];
mock.module("../../src/core/subagent-limits", () => ({
  ...actualLimits,
  resolveSubagentLimitsForSession: async () => {
    const maxActive = resolvedMaxActiveValues.shift() ?? 16;
    if (holdLimitResolution) {
      markSlowResolutionEntered?.();
      await holdLimitResolution;
    }
    return { ...actualLimits.resolveSubagentLimits(), maxActive };
  },
}));

const { ProcessLocalScheduler: RealProcessLocalScheduler } = await import("../../src/runtime/process-local-scheduler");
const createdSchedulers: CapturingProcessLocalScheduler[] = [];
class CapturingProcessLocalScheduler extends RealProcessLocalScheduler {
  metricsResetCalls = 0;

  constructor(...args: ConstructorParameters<typeof RealProcessLocalScheduler>) {
    super(...args);
    createdSchedulers.push(this);
  }

  override resetMetrics(): void {
    this.metricsResetCalls += 1;
    super.resetMetrics();
  }
}
mock.module("../../src/runtime/process-local-scheduler", () => ({
  ProcessLocalScheduler: CapturingProcessLocalScheduler,
}));

mock.module("@earendil-works/pi-tui", () => ({
  Box: class {
    children: unknown[] = [];
    addChild(child: unknown): void { this.children.push(child); }
    clear(): void { this.children = []; }
    invalidate(): void {}
  },
  Container: class {
    children: unknown[] = [];
    addChild(child: unknown): void { this.children.push(child); }
    clear(): void { this.children = []; }
    invalidate(): void {}
  },
  Markdown: class {}, Spacer: class {}, Text: class {},
  visibleWidth: (text: string) => text.length,
  wrapTextWithAnsi: (text: string, width: number) => [text.slice(0, width)],
  truncateToWidth: (text: string, width: number) => text.slice(0, width),
}));
mock.module("@earendil-works/pi-coding-agent", () => ({
  CONFIG_DIR_NAME: ".pi",
  getAgentDir: () => ".pi",
  getMarkdownTheme: () => ({}),
  keyHint: (_keybinding: string, description: string) => description,
  parseFrontmatter: <T>(content: string): { frontmatter: T; body: string } => {
    const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    if (!match) throw new Error("invalid frontmatter");
    return {
      frontmatter: Object.fromEntries(match[1]!.split("\n").filter(Boolean).map((line) => {
        const separator = line.indexOf(":");
        return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
      })) as T,
      body: match[2] ?? "",
    };
  },
}));
mock.module("../../src/runtime/tree-permit-authority", () => ({
  TREE_PERMIT_LEASE_ID_ENV: "PI_SUBAGENT_TEST_LEASE_ID",
  TREE_PERMIT_LEASE_TOKEN_ENV: "PI_SUBAGENT_TEST_LEASE_TOKEN",
  TREE_PERMIT_MAX_ACTIVE_ENV: "PI_SUBAGENT_TEST_MAX_ACTIVE",
  TREE_PERMIT_ROOT_ENV: "PI_SUBAGENT_TEST_ROOT",
  TREE_PERMIT_ROOT_ID_ENV: "PI_SUBAGENT_TEST_ROOT_ID",
  TREE_PERMIT_TOKEN_ENV: "PI_SUBAGENT_TEST_TOKEN",
  createSharedForegroundPermitScopeManager: () => ({
    acquire: async () => undefined,
    release: async () => true,
    cancelSettlementWatchersIfIdle: async () => undefined,
  }),
  createTreePermitAuthorityLifecycle: () => ({ startup: async () => null, get: async () => null }),
}));

const actualRunner = await import("../../src/runtime/runner");
let releaseOldRun: () => void = () => undefined;
let oldRunFinished: Promise<void> = Promise.resolve();
let markOldRunStarted: () => void = () => undefined;
const successfulResult = (options: { agentName: string; task: string }, text = "") => ({
  agent: options.agentName, agentSource: "user" as const, task: options.task, exitCode: 0,
  messages: text ? [{ role: "assistant", content: [{ type: "text", text }] }] : [], stderr: "",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
}) as Awaited<ReturnType<typeof actualRunner.runAgent>>;
const defaultRunAgentForTest = async (options: Parameters<typeof actualRunner.runAgent>[0]): Promise<Awaited<ReturnType<typeof actualRunner.runAgent>>> => {
  markOldRunStarted();
  await oldRunFinished;
  return successfulResult(options);
};
let runAgentForTest = defaultRunAgentForTest;
mock.module("../../src/runtime/runner", () => ({
  ...actualRunner,
  runAgent: async (options: Parameters<typeof actualRunner.runAgent>[0]) => await runAgentForTest(options),
}));
const { default: registerPiSubagent } = await import("../../index");

type Tool = { name?: string; execute?: (...args: any[]) => Promise<any>; renderResult?: (...args: any[]) => unknown };
type SessionContext = {
  cwd: string;
  mode?: "tui";
  hasUI: boolean;
  isIdle: () => boolean;
  ui: { notify: (message: string, type?: string) => void; confirm: () => Promise<false>; setStatus: (key: string, value: string | undefined) => void; setWidget?: (key: string, value: unknown) => void };
  sessionManager: { getSessionId: () => string; getSessionFile: () => undefined };
};

function withinDeadline<T>(promise: Promise<T>, description: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}.`)), 1_000);
    timer.unref?.();
    void promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

describe("session-start background completion fence", () => {
  test("fences an old completion before slow limit resolution and rejects a superseded overlapping start", async () => {
    const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
    const previousDepth = process.env.PI_SUBAGENT_DEPTH;
    const previousStack = process.env.PI_SUBAGENT_STACK;
    let configDir: string | undefined;
    let sessionShutdown: ((...args: any[]) => Promise<unknown>) | undefined;
    try {
      configDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-session-fence-"));
      await fs.mkdir(path.join(configDir, "agents"), { recursive: true });
      await fs.writeFile(path.join(configDir, "agents", "worker.md"), "---\nname: worker\ndescription: Worker\n---\nWork\n");
      process.env.PI_CODING_AGENT_DIR = configDir;
      process.env.PI_SUBAGENT_DEPTH = "0";
      process.env.PI_SUBAGENT_STACK = "[]";

      const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
      let subagentTool: Tool | undefined;
      const messages: unknown[] = [];
      const observerEvents: Array<{ channel: string; payload: unknown }> = [];
      registerPiSubagent({
        registerToolRenderer: () => undefined, registerMessageRenderer: () => undefined,
        registerFlag: () => undefined,
        getFlag: (name: string) => name === "subagent-max-active" ? "1" : undefined,
        registerCommand: () => undefined,
        registerTool: (tool: Tool) => { if (tool.name === "subagent") subagentTool = tool; },
        on: (event: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(event, handler),
        events: { emit: (channel: string, payload: unknown) => { observerEvents.push({ channel, payload }); } },
        sendMessage: (message: unknown) => { messages.push(message); },
        getAllTools: () => [],
        getCommands: () => [],
      } as never);
      const sessionStart = handlers.get("session_start");
      sessionShutdown = handlers.get("session_shutdown");
      assert.ok(sessionStart);
      assert.ok(sessionShutdown);
      assert.ok(subagentTool?.execute);
      const session = (id: string, options: { hasUI?: boolean; throwOnStatusClear?: boolean } = {}): SessionContext => ({
        cwd: configDir!, hasUI: options.hasUI ?? false, isIdle: () => true,
        ui: {
          notify: () => undefined,
          confirm: async () => false,
          setStatus: (_key, value) => {
            if (options.throwOnStatusClear && value === undefined) throw new Error("disposed TUI");
          },
        },
        sessionManager: { getSessionId: () => id, getSessionFile: () => undefined },
      });

      resolvedMaxActiveValues.push(1);
      await sessionStart({}, session("old"));
      assert.equal(createdSchedulers.at(-1)?.metricsResetCalls, 1, "the host startup establishes one metrics epoch despite provisional/resolved scheduler generations");
      let finishOldRun!: () => void;
      oldRunFinished = new Promise<void>((resolve) => { finishOldRun = resolve; });
      releaseOldRun = finishOldRun;
      const oldRunStarted = new Promise<void>((resolve) => { markOldRunStarted = resolve; });
      await subagentTool.execute!("old-background", { agent: "worker", task: "old", background: true }, new AbortController().signal, undefined, session("old"));
      await oldRunStarted;

      let releaseSlowLimits!: () => void;
      resolvedMaxActiveValues.push(2);
      holdLimitResolution = new Promise<void>((resolve) => { releaseSlowLimits = resolve; });
      const slowResolutionEntered = new Promise<void>((resolve) => { markSlowResolutionEntered = resolve; });
      const replaced = sessionStart({}, session("replacement", { hasUI: true, throwOnStatusClear: true }));
      await slowResolutionEntered;
      assert.equal(createdSchedulers.at(-1)?.metricsResetCalls, 2, "the reset occurs synchronously before slow configuration resolution");

      // session_start has reached its first await, so its synchronous preamble
      // must already have withdrawn/fenced all old observer state. The direct
      // calls model deferred interactive and presence callbacks while limit
      // resolution is still blocked.
      const dashboard = createdDashboardPublishers.at(-1);
      const presence = createdPresenceProducers.at(-1);
      assert.ok(dashboard);
      assert.ok(presence);
      const observerEventCount = observerEvents.length;
      assert.equal(dashboard.publishDetached({ runId: "old-run", agent: "worker", backend: "tmux-pane", detachedAt: 1 }), false);
      assert.equal(presence.publish({ generation: 1, active: [], recent: [] }), false);
      assert.equal(observerEvents.length, observerEventCount, "stopped observers must not emit under the previous session");
      assert.ok(dashboardLifecycleCalls.includes("stop"), "replacement start stops the previous dashboard synchronously");
      assert.ok(presenceLifecycleCalls.includes("stop"), "replacement start stops the previous presence source synchronously");

      // The background finalizer is separately fenced before startup yields.
      releaseOldRun();
      await oldRunFinished;
      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(messages, [], "an old background finalizer must not steer the replacement session");

      // A later start wins while the previous config resolution remains slow.
      holdLimitResolution = null;
      resolvedMaxActiveValues.push(3);
      const latest = sessionStart({}, session("latest"));
      releaseSlowLimits();
      await Promise.all([replaced, latest]);
      assert.equal(createdSchedulers.at(-1)?.metricsResetCalls, 3, "each host session_start resets metrics exactly once, including racing starts");
      assert.equal(createdSchedulers.at(-1)?.maxActive, 3, "the slower superseded startup must not replace the latest session limits");
      assert.deepEqual(dashboardLifecycleCalls.filter((call) => call.startsWith("start:")), ["start:old:1", "start:latest:3"], "only the winning startup initializes a dashboard generation");
      assert.deepEqual(presenceLifecycleCalls.filter((call) => call.startsWith("start:")), ["start:old:1", "start:latest:3"], "only the winning startup initializes a presence generation");
      assert.deepEqual(messages, [], "a superseded startup must not revive the fenced completion");
    } finally {
      holdLimitResolution = null;
      markSlowResolutionEntered = undefined;
      resolvedMaxActiveValues.length = 0;
      releaseOldRun();
      if (sessionShutdown && configDir) await sessionShutdown({}, {
        cwd: configDir, hasUI: false, isIdle: () => true,
        ui: { notify: () => undefined, confirm: async () => false, setStatus: () => undefined },
        sessionManager: { getSessionId: () => "cleanup", getSessionFile: () => undefined },
      });
      dashboardLifecycleCalls.length = 0;
      presenceLifecycleCalls.length = 0;
      while (createdDashboardPublishers.length > 0) createdDashboardPublishers.pop()!.stop();
      while (createdPresenceProducers.length > 0) createdPresenceProducers.pop()!.stop();
      if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
      if (previousDepth === undefined) delete process.env.PI_SUBAGENT_DEPTH;
      else process.env.PI_SUBAGENT_DEPTH = previousDepth;
      if (previousStack === undefined) delete process.env.PI_SUBAGENT_STACK;
      else process.env.PI_SUBAGENT_STACK = previousStack;
      if (configDir) await fs.rm(configDir, { recursive: true, force: true });
    }
  });

  test("keeps a finalized result and status when its one steer delivery throws without logging the thrown secret", async () => {
    const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
    const previousDepth = process.env.PI_SUBAGENT_DEPTH;
    const previousStack = process.env.PI_SUBAGENT_STACK;
    let configDir: string | undefined;
    let sessionShutdown: ((...args: any[]) => Promise<unknown>) | undefined;
    const warnings: string[] = [];
    const originalWarn = console.warn;
    let resolveDelivery!: () => void;
    const deliveryAttempted = new Promise<void>((resolve) => { resolveDelivery = resolve; });
    const secret = "send-message-secret";
    let runnerAttempts = 0;
    let deliveryAttempts = 0;
    const widgetCalls: Array<{ key: string; value: unknown }> = [];

    try {
      configDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-background-delivery-"));
      await fs.mkdir(path.join(configDir, "agents"), { recursive: true });
      await fs.writeFile(path.join(configDir, "agents", "worker.md"), "---\nname: worker\ndescription: Worker\n---\nWork\n");
      process.env.PI_CODING_AGENT_DIR = configDir;
      process.env.PI_SUBAGENT_DEPTH = "0";
      process.env.PI_SUBAGENT_STACK = "[]";
      runAgentForTest = async (options) => {
        runnerAttempts += 1;
        return successfulResult(options, "verified background result");
      };
      console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };

      const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
      let subagentTool: Tool | undefined;
      const context: SessionContext = {
        cwd: configDir,
        hasUI: true,
        isIdle: () => true,
        ui: {
          notify: () => undefined,
          confirm: async () => false,
          setStatus: () => undefined,
          setWidget: (key, value) => { widgetCalls.push({ key, value }); },
        },
        sessionManager: { getSessionId: () => "delivery", getSessionFile: () => undefined },
      };
      registerPiSubagent({
        registerToolRenderer: () => undefined, registerMessageRenderer: () => undefined,
        registerFlag: () => undefined,
        getFlag: () => undefined,
        registerCommand: () => undefined,
        registerTool: (tool: Tool) => { if (tool.name === "subagent") subagentTool = tool; },
        on: (event: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(event, handler),
        events: { emit: () => undefined },
        sendMessage: () => {
          deliveryAttempts += 1;
          resolveDelivery();
          throw new Error(`${secret}:${"x".repeat(64 * 1024)}`);
        },
        getAllTools: () => [],
        getCommands: () => [],
      } as never);
      const sessionStart = handlers.get("session_start");
      sessionShutdown = handlers.get("session_shutdown");
      assert.ok(sessionStart);
      assert.ok(sessionShutdown);
      await sessionStart({}, context);
      assert.ok(subagentTool?.execute);
      assert.deepEqual(widgetCalls, [], "an empty session leaves the widget unmounted and the dock clear");

      const started = await subagentTool.execute!("delivery-job", { agent: "worker", task: "deliver", background: true }, new AbortController().signal, undefined, context);
      const jobId = started.details?.jobId;
      assert.equal(typeof jobId, "string");
      await withinDeadline(deliveryAttempted, "the single background steer attempt");
      assert.equal(runnerAttempts, 1);

      const status = await subagentTool.execute!("delivery-status", { action: "status", id: jobId }, new AbortController().signal, undefined, context);
      assert.match(status.content[0]?.text ?? "", /status: completed/);
      assert.match(status.content[0]?.text ?? "", /verified background result/);
      assert.equal(deliveryAttempts, 1, "a failed notification must not be retried");
      assert.deepEqual(warnings, [`[pi-subagent] Failed to deliver background result for job ${jobId}.`]);
      assert.ok(warnings[0]!.length < 256, "delivery warning must remain bounded");
      assert.equal(warnings[0]!.includes(secret), false, "delivery warning must not expose the thrown secret");
      await sessionShutdown!({}, context);
      sessionShutdown = undefined;
      assert.deepEqual(widgetCalls.at(-1), { key: "pi-subagent-background-inline", value: undefined }, "shutdown clears the widget and its session-local snapshots");
    } finally {
      console.warn = originalWarn;
      runAgentForTest = defaultRunAgentForTest;
      if (sessionShutdown && configDir) await sessionShutdown({}, {
        cwd: configDir, hasUI: false, isIdle: () => true,
        ui: { notify: () => undefined, confirm: async () => false, setStatus: () => undefined },
        sessionManager: { getSessionId: () => "cleanup", getSessionFile: () => undefined },
      });
      if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
      if (previousDepth === undefined) delete process.env.PI_SUBAGENT_DEPTH;
      else process.env.PI_SUBAGENT_DEPTH = previousDepth;
      if (previousStack === undefined) delete process.env.PI_SUBAGENT_STACK;
      else process.env.PI_SUBAGENT_STACK = previousStack;
      if (configDir) await fs.rm(configDir, { recursive: true, force: true });
    }
  });

  test("removes settled background success, failure, and cancellation from the registered widget without foreground-style updates", async () => {
    const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
    const previousDepth = process.env.PI_SUBAGENT_DEPTH;
    const previousStack = process.env.PI_SUBAGENT_STACK;
    const previousTerminalMode = process.env.PI_SUBAGENT_TERMINAL_MODE;
    let configDir: string | undefined;
    let sessionShutdown: ((...args: any[]) => Promise<unknown>) | undefined;
    let releaseCancelledRun!: () => void;
    const cancelledRunStarted = new Promise<void>((resolve) => { releaseCancelledRun = resolve; });
    let delivered = 0;
    let resolveAllDelivered!: () => void;
    const allDelivered = new Promise<void>((resolve) => { resolveAllDelivered = resolve; });
    let requestRenders = 0;
    let toolUpdates = 0;
    let widgetFactory: ((tui: unknown, theme: unknown) => unknown) | undefined;
    const widgetCalls: unknown[] = [];
    let resolveWidgetMounted!: () => void;
    const widgetMounted = new Promise<void>((resolve) => { resolveWidgetMounted = resolve; });
    let widget: any;
    try {
      configDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-background-widget-"));
      await fs.mkdir(path.join(configDir, "agents"), { recursive: true });
      await fs.writeFile(path.join(configDir, "agents", "worker.md"), "---\nname: worker\ndescription: Worker\n---\nWork\n");
      process.env.PI_CODING_AGENT_DIR = configDir;
      process.env.PI_SUBAGENT_DEPTH = "0";
      process.env.PI_SUBAGENT_STACK = "[]";
      process.env.PI_SUBAGENT_TERMINAL_MODE = "inline";
      runAgentForTest = async (options) => {
        options.onUpdate?.({
          content: [],
          details: options.makeDetails([{ ...successfulResult(options, `${options.task} running`), exitCode: -1 }]),
        });
        if (options.task === "failure") return { ...successfulResult(options, "failed completed text"), exitCode: 1, stopReason: "error", errorMessage: "failure" };
        if (options.task === "cancel") {
          releaseCancelledRun();
          await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
          return { ...successfulResult(options, "cancelled completed text"), exitCode: 1, stopReason: "error", errorMessage: "cancelled" };
        }
        return successfulResult(options, "successful completed text");
      };
      const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
      let subagentTool: Tool | undefined;
      const context: SessionContext = {
        cwd: configDir,
        hasUI: true,
        isIdle: () => true,
        ui: {
          notify: () => undefined,
          confirm: async () => false,
          setStatus: () => undefined,
          setWidget: (_key, value) => {
            widgetCalls.push(value);
            if (typeof value === "function") {
              widgetFactory = value as any;
              resolveWidgetMounted();
            }
          },
        },
        sessionManager: { getSessionId: () => "widget", getSessionFile: () => undefined },
      };
      registerPiSubagent({
        registerToolRenderer: () => undefined, registerMessageRenderer: () => undefined,
        registerFlag: () => undefined,
        getFlag: () => undefined,
        registerCommand: () => undefined,
        registerTool: (tool: Tool) => { if (tool.name === "subagent") subagentTool = tool; },
        on: (event: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(event, handler),
        events: { emit: () => undefined },
        sendMessage: () => { delivered += 1; if (delivered === 3) resolveAllDelivered(); },
        getAllTools: () => [],
        getCommands: () => [],
      } as never);
      const sessionStart = handlers.get("session_start");
      sessionShutdown = handlers.get("session_shutdown");
      assert.ok(sessionStart);
      assert.ok(sessionShutdown);
      assert.ok(subagentTool?.execute);
      await sessionStart({}, context);
      assert.equal(widgetFactory, undefined, "an empty session does not reserve a widget spacer");

      await subagentTool.execute!("success", { agent: "worker", task: "success", background: true }, new AbortController().signal, () => { toolUpdates += 1; }, context);
      await withinDeadline(widgetMounted, "a running background update mounts the widget");
      assert.ok(widgetFactory);
      const mountedWidgetFactory = widgetFactory as unknown as (tui: unknown, theme: unknown) => unknown;
      widget = mountedWidgetFactory({ requestRender: () => { requestRenders += 1; } }, {
        fg: (_color: string, text: string) => text, bold: (text: string) => text, bg: (_color: string, text: string) => text,
      });
      await subagentTool.execute!("failure", { agent: "worker", task: "failure", background: true }, new AbortController().signal, () => { toolUpdates += 1; }, context);
      const cancelled = await subagentTool.execute!("cancel", { agent: "worker", task: "cancel", background: true }, new AbortController().signal, () => { toolUpdates += 1; }, context);
      await withinDeadline(cancelledRunStarted, "cancelled background runner startup");
      await subagentTool.execute!("cancel-action", { action: "cancel", id: cancelled.details?.jobId }, new AbortController().signal, undefined, context);
      await withinDeadline(allDelivered, "all terminal background steers");
      assert.equal(toolUpdates, 0, "background completion never invokes the already-returned tool update callback");
      assert.ok(requestRenders >= 3, "raw terminal details refresh the widget for success, failure, and cancellation before job history compaction");
      assert.deepEqual(widget.render(160), [], "settled jobs leave the persistent widget with no dock rows");
      assert.deepEqual(widget.children, [], "terminal cards remain in their result histories, not the running widget");
      assert.equal(widgetCalls.at(-1), undefined, "terminal state removes the registered widget so Pi does not retain its dock slot");
      await assert.doesNotReject(sessionShutdown!({}, context), "display cleanup failure must not alter session shutdown");
      sessionShutdown = undefined;
    } finally {
      runAgentForTest = defaultRunAgentForTest;
      if (sessionShutdown && configDir) await sessionShutdown({}, {
        cwd: configDir, hasUI: false, isIdle: () => true,
        ui: { notify: () => undefined, confirm: async () => false, setStatus: () => undefined },
        sessionManager: { getSessionId: () => "cleanup", getSessionFile: () => undefined },
      });
      if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
      if (previousDepth === undefined) delete process.env.PI_SUBAGENT_DEPTH;
      else process.env.PI_SUBAGENT_DEPTH = previousDepth;
      if (previousStack === undefined) delete process.env.PI_SUBAGENT_STACK;
      else process.env.PI_SUBAGENT_STACK = previousStack;
      if (previousTerminalMode === undefined) delete process.env.PI_SUBAGENT_TERMINAL_MODE;
      else process.env.PI_SUBAGENT_TERMINAL_MODE = previousTerminalMode;
      if (configDir) await fs.rm(configDir, { recursive: true, force: true });
    }
  });

  test("fences late foreground partial and final UI callbacks after replacement and shutdown", async () => {
    const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
    const previousDepth = process.env.PI_SUBAGENT_DEPTH;
    const previousStack = process.env.PI_SUBAGENT_STACK;
    const previousTerminalMode = process.env.PI_SUBAGENT_TERMINAL_MODE;
    let configDir: string | undefined;
    let sessionShutdown: ((...args: any[]) => Promise<unknown>) | undefined;
    try {
      configDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-foreground-session-fence-"));
      await fs.mkdir(path.join(configDir, "agents"), { recursive: true });
      await fs.writeFile(path.join(configDir, "agents", "worker.md"), "---\nname: worker\ndescription: Worker\n---\nWork\n");
      process.env.PI_CODING_AGENT_DIR = configDir;
      process.env.PI_SUBAGENT_DEPTH = "0";
      process.env.PI_SUBAGENT_STACK = "[]";
      process.env.PI_SUBAGENT_TERMINAL_MODE = "inline";

      let beginReplacement!: () => void;
      let releaseReplacementPartial!: () => void;
      let releaseReplacementFinal!: () => void;
      let beginShutdown!: () => void;
      let releaseShutdownPartial!: () => void;
      let releaseShutdownFinal!: () => void;
      const replacementStarted = new Promise<void>((resolve) => { beginReplacement = resolve; });
      const replacementPartial = new Promise<void>((resolve) => { releaseReplacementPartial = resolve; });
      const replacementFinal = new Promise<void>((resolve) => { releaseReplacementFinal = resolve; });
      const shutdownStarted = new Promise<void>((resolve) => { beginShutdown = resolve; });
      const shutdownPartial = new Promise<void>((resolve) => { releaseShutdownPartial = resolve; });
      const shutdownFinal = new Promise<void>((resolve) => { releaseShutdownFinal = resolve; });
      runAgentForTest = async (options) => {
        const partial = () => options.onUpdate?.({
          content: [{ type: "text", text: "late partial" }],
          details: options.makeDetails([successfulResult(options, "late partial")]),
        });
        if (options.task === "replacement") {
          beginReplacement();
          await replacementPartial;
          partial();
          await replacementFinal;
          return successfulResult(options, "late final");
        }
        beginShutdown();
        await shutdownPartial;
        partial();
        await shutdownFinal;
        return successfulResult(options, "late final");
      };

      const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
      let subagentTool: Tool | undefined;
      let toolRenderers: Pick<Tool, "renderResult"> | undefined;
      let updateCount = 0;
      const session = (id: string): SessionContext => ({
        cwd: configDir!, hasUI: false, isIdle: () => true,
        ui: { notify: () => undefined, confirm: async () => false, setStatus: () => undefined },
        sessionManager: { getSessionId: () => id, getSessionFile: () => undefined },
      });
      registerPiSubagent({
        registerToolRenderer: (resolve: (name: string, next: () => undefined) => Pick<Tool, "renderResult"> | undefined) => {
          toolRenderers = resolve("subagent", () => undefined);
        },
        registerMessageRenderer: () => undefined,
        registerFlag: () => undefined,
        getFlag: () => undefined,
        registerCommand: () => undefined,
        registerTool: (tool: Tool) => { if (tool.name === "subagent") subagentTool = tool; },
        on: (event: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(event, handler),
        events: { emit: () => undefined },
        sendMessage: () => undefined,
        getAllTools: () => [],
        getCommands: () => [],
      } as never);
      const sessionStart = handlers.get("session_start");
      sessionShutdown = handlers.get("session_shutdown");
      assert.ok(sessionStart);
      assert.ok(sessionShutdown);
      assert.ok(subagentTool?.execute);
      await sessionStart({}, session("old"));

      const replacement = subagentTool.execute!("foreground-replacement", { agent: "worker", task: "replacement" }, new AbortController().signal, () => { updateCount += 1; }, session("old"));
      await withinDeadline(replacementStarted, "the replacement foreground runner to start");
      await sessionStart({}, session("new"));
      releaseReplacementPartial();
      await Promise.resolve();
      assert.equal(updateCount, 0, "a late partial cannot update the replacement session");
      releaseReplacementFinal();
      const replacementResult = await replacement;
      assert.equal(replacementResult.isError, undefined, "session fencing preserves the foreground result contract");
      const staleReplacementSnapshot = toolRenderers!.renderResult!({ content: [{ type: "text", text: "host error" }] }, { expanded: false }, { fg: (_color: string, text: string) => text, bold: (text: string) => text }, { toolCallId: "foreground-replacement" }) as any;
      assert.equal(staleReplacementSnapshot.children, undefined, "a late final cannot repopulate the replacement registry");

      const shutdown = subagentTool.execute!("foreground-shutdown", { agent: "worker", task: "shutdown" }, new AbortController().signal, () => { updateCount += 1; }, session("new"));
      await withinDeadline(shutdownStarted, "the shutdown foreground runner to start");
      await sessionShutdown({}, session("new"));
      sessionShutdown = undefined;
      releaseShutdownPartial();
      await Promise.resolve();
      assert.equal(updateCount, 0, "a late partial cannot update a shut down session");
      releaseShutdownFinal();
      const shutdownResult = await shutdown;
      assert.equal(shutdownResult.isError, undefined, "shutdown fencing preserves the finalized foreground result");
      assert.equal(updateCount, 0, "late final captures never revive the registered tool callback");
      const staleShutdownSnapshot = toolRenderers!.renderResult!({ content: [{ type: "text", text: "host error" }] }, { expanded: false }, { fg: (_color: string, text: string) => text, bold: (text: string) => text }, { toolCallId: "foreground-shutdown" }) as any;
      assert.equal(staleShutdownSnapshot.children, undefined, "a late final cannot repopulate the shut down registry");
    } finally {
      runAgentForTest = defaultRunAgentForTest;
      if (sessionShutdown && configDir) await sessionShutdown({}, {
        cwd: configDir, hasUI: false, isIdle: () => true,
        ui: { notify: () => undefined, confirm: async () => false, setStatus: () => undefined },
        sessionManager: { getSessionId: () => "cleanup", getSessionFile: () => undefined },
      });
      if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
      if (previousDepth === undefined) delete process.env.PI_SUBAGENT_DEPTH;
      else process.env.PI_SUBAGENT_DEPTH = previousDepth;
      if (previousStack === undefined) delete process.env.PI_SUBAGENT_STACK;
      else process.env.PI_SUBAGENT_STACK = previousStack;
      if (previousTerminalMode === undefined) delete process.env.PI_SUBAGENT_TERMINAL_MODE;
      else process.env.PI_SUBAGENT_TERMINAL_MODE = previousTerminalMode;
      if (configDir) await fs.rm(configDir, { recursive: true, force: true });
    }
  });

  test("requires exact-ID cancellation to settle before the released slot starts a fresh job", async () => {
    const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
    const previousDepth = process.env.PI_SUBAGENT_DEPTH;
    const previousStack = process.env.PI_SUBAGENT_STACK;
    const previousMaxBackgroundJobs = process.env.PI_SUBAGENT_MAX_BACKGROUND_JOBS;
    let configDir: string | undefined;
    let sessionShutdown: ((...args: any[]) => Promise<unknown>) | undefined;
    let resolveCancelledRunStarted!: () => void;
    let allowCancelledRunToSettle!: () => void;
    let resolveCancelledDelivery!: () => void;
    let resolveFreshRunStarted!: () => void;
    const cancelledRunStarted = new Promise<void>((resolve) => { resolveCancelledRunStarted = resolve; });
    const cancelledRunCanSettle = new Promise<void>((resolve) => { allowCancelledRunToSettle = resolve; });
    const cancelledDelivery = new Promise<void>((resolve) => { resolveCancelledDelivery = resolve; });
    const freshRunStarted = new Promise<void>((resolve) => { resolveFreshRunStarted = resolve; });
    const runnerTasks: string[] = [];
    const notifications: Array<[string, string | undefined]> = [];
    const deliveries: Array<{ content: string; options: unknown }> = [];
    let footer: string | undefined;

    try {
      configDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-background-cancel-"));
      await fs.mkdir(path.join(configDir, "agents"), { recursive: true });
      await fs.writeFile(path.join(configDir, "agents", "worker.md"), "---\nname: worker\ndescription: Worker\n---\nWork\n");
      process.env.PI_CODING_AGENT_DIR = configDir;
      process.env.PI_SUBAGENT_DEPTH = "0";
      process.env.PI_SUBAGENT_STACK = "[]";
      process.env.PI_SUBAGENT_MAX_BACKGROUND_JOBS = "1";
      runAgentForTest = async (options) => {
        runnerTasks.push(options.task);
        if (options.task === "cancel-me") {
          resolveCancelledRunStarted();
          await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
          await cancelledRunCanSettle;
          return { ...successfulResult(options), exitCode: 1, stderr: "cancelled" };
        }
        assert.equal(options.task, "fresh");
        resolveFreshRunStarted();
        return successfulResult(options, "fresh result");
      };

      const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
      let subagentTool: Tool | undefined;
      const context: SessionContext = {
        cwd: configDir,
        mode: "tui",
        hasUI: true,
        isIdle: () => true,
        ui: {
          notify: (message, type) => { notifications.push([message, type]); },
          confirm: async () => false,
          setStatus: (key, value) => { if (key === "pi-subagent-runs") footer = value; },
        },
        sessionManager: { getSessionId: () => "cancel", getSessionFile: () => undefined },
      };
      registerPiSubagent({
        registerToolRenderer: () => undefined, registerMessageRenderer: () => undefined,
        registerFlag: () => undefined,
        getFlag: () => undefined,
        registerCommand: () => undefined,
        registerTool: (tool: Tool) => { if (tool.name === "subagent") subagentTool = tool; },
        on: (event: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(event, handler),
        events: { emit: () => undefined },
        sendMessage: (message: { content: string; details?: { status?: string } }, options: unknown) => {
          if (message.details?.status === "cancelled") {
            deliveries.push({ content: message.content, options });
            resolveCancelledDelivery();
          }
        },
        getAllTools: () => [],
        getCommands: () => [],
      } as never);
      const sessionStart = handlers.get("session_start");
      sessionShutdown = handlers.get("session_shutdown");
      assert.ok(sessionStart);
      assert.ok(sessionShutdown);
      await sessionStart({}, context);
      assert.ok(subagentTool?.execute);

      const started = await subagentTool.execute!("cancel-job", { agent: "worker", task: "cancel-me", background: true }, new AbortController().signal, undefined, context);
      const jobId = started.details?.jobId;
      assert.equal(typeof jobId, "string");
      await withinDeadline(cancelledRunStarted, "the cancellable runner to start");
      const cancellation = await subagentTool.execute!("cancel-exact", { action: "cancel", id: jobId }, new AbortController().signal, undefined, context);
      assert.match(cancellation.content[0]?.text ?? "", new RegExp(`Requested cancellation for background subagent job ${jobId}\\.`));
      assert.equal(cancellation.details?.event, "cancellation-requested");
      assert.equal(cancellation.details?.job.status, "cancelling");
      assert.equal(footer, "subagents: –1 cancelling");
      assert.deepEqual(notifications, []);
      assert.deepEqual(deliveries, []);

      await assert.rejects(
        () => subagentTool!.execute!("fresh-too-early", { agent: "worker", task: "fresh", background: true }, new AbortController().signal, undefined, context),
        /1 background job\(s\) are already running or cancelling/,
      );
      allowCancelledRunToSettle();
      await withinDeadline(cancelledDelivery, "the cancelled job to settle");
      assert.equal(footer, "subagents: –1 cancelled");
      assert.deepEqual(notifications, [[`Background subagent job ${jobId} · – cancelled`, "info"]]);
      assert.deepEqual(deliveries, [{ content: `Background subagent job ${jobId} cancelled.`, options: { triggerTurn: true, deliverAs: "steer" } }]);
      assert.equal(cancellation.details?.job.status, "cancelling", "the original ACK remains a request snapshot");
      const terminal = await subagentTool.execute!("cancel-status", { action: "status", id: jobId }, new AbortController().signal, undefined, context);
      assert.match(terminal.content[0]?.text ?? "", /status: cancelled/);
      const repeated = await subagentTool.execute!("cancel-again", { action: "cancel", id: jobId }, new AbortController().signal, undefined, context);
      assert.equal(repeated.details?.event, "already-terminal");
      assert.equal(notifications.length, 1);
      assert.equal(deliveries.length, 1);

      const fresh = await subagentTool.execute!("fresh-after-settlement", { agent: "worker", task: "fresh", background: true }, new AbortController().signal, undefined, context);
      assert.equal(fresh.isError, undefined);
      await withinDeadline(freshRunStarted, "the fresh runner to start");
      assert.deepEqual(runnerTasks, ["cancel-me", "fresh"]);
    } finally {
      allowCancelledRunToSettle();
      runAgentForTest = defaultRunAgentForTest;
      if (sessionShutdown && configDir) await sessionShutdown({}, {
        cwd: configDir, hasUI: false, isIdle: () => true,
        ui: { notify: () => undefined, confirm: async () => false, setStatus: () => undefined },
        sessionManager: { getSessionId: () => "cleanup", getSessionFile: () => undefined },
      });
      if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
      if (previousDepth === undefined) delete process.env.PI_SUBAGENT_DEPTH;
      else process.env.PI_SUBAGENT_DEPTH = previousDepth;
      if (previousStack === undefined) delete process.env.PI_SUBAGENT_STACK;
      else process.env.PI_SUBAGENT_STACK = previousStack;
      if (previousMaxBackgroundJobs === undefined) delete process.env.PI_SUBAGENT_MAX_BACKGROUND_JOBS;
      else process.env.PI_SUBAGENT_MAX_BACKGROUND_JOBS = previousMaxBackgroundJobs;
      if (configDir) await fs.rm(configDir, { recursive: true, force: true });
    }
  });
});
