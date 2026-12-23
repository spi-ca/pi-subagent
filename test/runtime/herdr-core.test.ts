import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { closeHerdrCoreTerminal, readCoreScreen, inspectHerdrCoreTerminal, resolveHerdrCoreSource } from "../../src/runtime/herdr-core.mjs";
import {
	beginInteractiveShutdownForSession, buildBrokerEnvironment, buildInteractivePaneWrapperScript, buildPrivateChildEnvironmentScript,
	getInteractiveShutdownGenerationForTest, listActiveInteractiveRunIds, publishInteractiveLaunchGate,
	resetInteractiveShutdownForSession, runAgent, unregisterCommittedInteractiveRun,
} from "../../src/runtime/runner";
import { herdrInteractivePaneBackend, resolveInteractiveTerminalMode } from "../../src/runtime/interactive-pane";
import type { TreePermitLease } from "../../src/runtime/tree-permit-authority";
import {
	classifyParentProcessIdentity, getCurrentProcessStartedAt, hasAllocationIntentSourceBinding, parseAllocationRecordV2,
	parseCommittedLaunchRecordV2, parseLaunchGateV2, parseLaunchIntentV2, parseRunState, prepareRunArtifactPaths,
	readBrokerJson, readJsonFile, resolveRunArtifactPaths, writePrivateExecutableFile, writePrivateFile,
} from "../../src/runtime/run-protocol";

const CORE_ID = "07".repeat(16);
const supported = process.platform === "linux" || process.platform === "darwin";
const linux = process.platform === "linux";
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const runtime = fs.realpathSync(process.execPath);
const broker = path.resolve("src/runtime/pane-launch-broker.mjs");

async function fakeCore(labels: Record<string, string> = {}, siblings = 0) {
	const root = fs.realpathSync(await fs.promises.mkdtemp(path.join(os.tmpdir(), "psc-")));
	const socketPath = path.join(root, "hc.sock");
	const env = { HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: socketPath };
	let coreId = CORE_ID;
	let sourcePid = process.pid;
	let resultMode: "normal" | "lose-run" | "alias-get" | "hold-list" = "normal";
	let target: Record<string, unknown> | null = null;
	let staged: ChildProcess | null = null;
	const requests: Array<{ method: string; params: Record<string, any> }> = [];
	const connections = new Set<net.Socket>();
	const server = net.createServer((socket) => {
		connections.add(socket);
		socket.once("close", () => connections.delete(socket));
		socket.on("error", () => {});
		let buffer = "";
		socket.setEncoding("utf8");
		socket.on("data", (chunk) => {
			buffer += chunk;
			const at = buffer.indexOf("\n");
			if (at < 0) return;
			const { jsonrpc, id, method, params } = JSON.parse(buffer.slice(0, at));
			buffer = buffer.slice(at + 1);
			assert.equal(jsonrpc, "2.0");
			requests.push({ method, params });
			const reply = (result: unknown) => socket.write(JSON.stringify({ jsonrpc, id, result }) + "\n");
			if (method === "hello") return reply({ generation: 1, framed: false, core: { id: coreId }, methods: ["terminal.get", "terminal.run", "terminal.list"] });
			if (method === "terminal.read") {
				assert.deepEqual(params, { terminal: "t3", lines: 0 });
				return reply({ text: "nested screen", how: "screen", complete: true });
			}
			if (method === "terminal.list") {
				if (!params.labels && target) return reply({ terminals: [target, { ...target, address: "t3", parent: "t2", pid: process.pid }] });
				if (resultMode === "hold-list") return;
				if (resultMode === "lose-run") return socket.end();
				assert.deepEqual(params, { labels: { "herdr.space": "workspace" } });
				return reply({ terminals: [{ labels }, { labels: { "herdr.tab": "Scout" } },
					...Array.from({ length: siblings }, (_, n) => ({ parent: "t1", labels: { "herdr.tab": `Other ${n}` } }))] });
			}
			if (method === "terminal.get") {
				if (params.terminal === "t1") return reply({ address: "t1", pid: sourcePid, state: "live", created_ms: 10, labels });
				if (params.terminal === "t2" && resultMode === "alias-get") return reply({ address: "t3", pid: process.pid, state: "live", created_ms: 10 });
				if (params.terminal === "t2" && target) return reply(target);
				return socket.write(JSON.stringify({ jsonrpc, id, error: { code: -32000, message: "not found", data: { kind: "not_found" } } }) + "\n");
			}
			assert.equal(method, "terminal.run", "Core never dispatches alias-addressed mutations or legacy calls");
			if (resultMode === "lose-run") return socket.end();
			const [command, ...argv] = params.argv;
			staged = spawn(command, argv, { cwd: params.cwd, stdio: "ignore", env: {
				...params.env, HC_TERMINAL_ID: "t2", HC_TERMINAL_SOCKET: socketPath, HC_SCOPE: "test-core-scope",
				HERDR_ENV: "1", CORE_DAEMON_PRIVATE: "never cross the clean gate", BASH_ENV: path.join(root, "startup.sh"),
			} });
			staged.once("spawn", () => {
				target = { address: "t2", pid: staged!.pid, state: "live", created_ms: 20,
					parent: params.parent, argv: params.argv, cwd: params.cwd, rm: params.rm, keep: params.keep,
					labels: params.labels, status: { state: "blocked", msg: "private" },
					notify: !params.no_notify, die_with_parent: !params.outlive_parent };
				reply(target);
			});
			staged.once("exit", () => { target = null; staged = null; });
		});
	});
	await new Promise<void>((resolve, reject) => server.listen(socketPath, resolve).once("error", reject));
	await fs.promises.chmod(socketPath, 0o600);
	return { root, env, requests, setMode: (value: typeof resultMode) => { resultMode = value; },
		setCoreId: (value: string) => { coreId = value; }, setSourcePid: (value: number) => { sourcePid = value; },
		async dispose() {
			if (staged) { const exit = new Promise((resolve) => staged!.once("exit", resolve)); staged.kill("SIGKILL"); await exit; }
			for (const socket of connections) socket.destroy();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await fs.promises.rm(root, { recursive: true, force: true });
		},
	};
}

async function eventually(check: () => unknown | Promise<unknown>) {
	for (let attempt = 0; attempt < 100; attempt++) {
		const result = await check();
		if (result) return result;
		await pause(20);
	}
	assert.fail("condition not reached");
}

async function stage(core: Awaited<ReturnType<typeof fakeCore>>, runId: string, interruptList = false, nested = false) {
	const paths = await prepareRunArtifactPaths({ rootDir: path.join(core.root, "runs"), runId });
	const source = await resolveHerdrCoreSource(core.env);
	assert.ok(source);
	const intent = {
		version: 2, runId, terminalMode: "herdr-core", parentSessionId: "session", parentPid: process.pid,
		tabLabel: `pi-subagent:${runId}:scout`, ...(nested ? { parentRunId: "parent-run" } : {}),
		parentStartedAt: getCurrentProcessStartedAt(), workingDirectory: core.root, source,
		childSessionFile: paths.childSessionPath, createdAt: 1, brokerNonce: "a".repeat(43),
		runtimePath: runtime, runtimeInterpreterPath: runtime, backendPath: runtime, brokerEntrypoint: broker,
	};
	const json = (value: unknown) => JSON.stringify(value) + "\n";
	await writePrivateFile(paths.launchIntentPath, json(intent));
	const launched = path.join(core.root, "launched");
	await fs.promises.writeFile(path.join(core.root, "startup.sh"), `touch '${core.root}/unsafe-startup'\n`);
	const parentEnv = { ...core.env, HC_SCOPE: "parent-only", HC_SOCKET: "/parent-only.sock" };
	assert.equal(buildBrokerEnvironment(parentEnv, "herdr-core").HC_SCOPE, undefined);
	assert.doesNotMatch(buildPrivateChildEnvironmentScript(parentEnv), /HC_/);
	await writePrivateExecutableFile(paths.wrapperPath, buildInteractivePaneWrapperScript({
		herdrCore: true, effectiveCwd: core.root, exportedEnv: parentEnv, wrapperStatusPath: paths.wrapperStatusPath,
		childCommand: ["/bin/bash", "-c", `[[ "$HC_TERMINAL_ID" == t2 && "$HC_TERMINAL_SOCKET" == '${core.env.HC_TERMINAL_SOCKET}' && "$HC_SOCKET" == "$HC_TERMINAL_SOCKET" && "$HC_SCOPE" == test-core-scope && -z "$CORE_DAEMON_PRIVATE$HERDR_ENV" ]] || exit 1\nprintf '%s' "$HC_TERMINAL_ID" > '${launched}'`],
	}) + "exec /bin/sleep 20\n");
	const args = [broker, "--run-dir", paths.runDir, "--nonce", intent.brokerNonce, "--runtime", runtime, "--runtime-interpreter", runtime, "--backend", runtime];
	const child = spawn(runtime, args, { cwd: "/", stdio: "ignore", env: { ...process.env, ...parentEnv, TZ: "Pacific/Honolulu" } });
	const exited = new Promise((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
	if (interruptList) {
		try { await eventually(() => core.requests.some(({ method }) => method === "terminal.list")); }
		finally { child.kill("SIGKILL"); }
	}
	const code = await exited;
	if (interruptList) assert.equal(child.signalCode, "SIGKILL");
	else assert.equal(code, 0);
	return { launched, paths, intent, parseIntent: () => parseLaunchIntentV2(intent, runId, paths.runDir),
		gate: async () => {
			const gate = { version: 2, runId, terminalMode: "herdr-core", launchPath: paths.launchPath, publishedAt: 1 };
			assert.ok(parseLaunchGateV2(gate, runId, paths.runDir));
			assert.equal(parseLaunchGateV2({ ...gate, protocol: 20 }, runId, paths.runDir), null);
			await writePrivateFile(paths.launchGatePath, json(gate));
		},
	};
}

test("Core auto-selection proves the local caller, honors overrides, and never selects inherited legacy Herdr", async () => {
	assert.equal(await resolveInteractiveTerminalMode({ PI_SUBAGENT_TERMINAL_MODE: "herdr-core" }, "win32"), "inline");
	if (!supported) return;
	const core = await fakeCore();
	try {
		const legacy = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "/tmp/legacy.sock", HERDR_WORKSPACE_ID: "w", HERDR_TAB_ID: "t", HERDR_PANE_ID: "p" };
		assert.equal(await resolveInteractiveTerminalMode({ ...legacy, ...core.env }), "herdr-core");
		assert.equal(await resolveInteractiveTerminalMode({ ...core.env, PI_SUBAGENT_TERMINAL_MODE: "inline" }), "inline");
		assert.equal(await resolveInteractiveTerminalMode({ PI_SUBAGENT_TERMINAL_MODE: "herdr-core" }), "herdr-core");
		assert.match(herdrInteractivePaneBackend.availabilityError({ ...legacy, ...core.env })!, /unavailable under Herdr Core/);
		if (linux) {
			await fs.promises.chmod(core.env.HC_TERMINAL_SOCKET, 0o750);
			assert.equal(await resolveInteractiveTerminalMode(core.env), "herdr-core");
			await fs.promises.chmod(core.root, 0o750);
			const before = core.requests.length;
			assert.equal(await resolveInteractiveTerminalMode(core.env), "inline");
			assert.equal(core.requests.length, before);
			await fs.promises.chmod(core.root, 0o700);
		}
		core.setSourcePid(2_000_000_000);
		assert.equal(await resolveInteractiveTerminalMode({ ...legacy, ...core.env }), "inline");
		await fs.promises.chmod(core.env.HC_TERMINAL_SOCKET, 0o660);
		const count = core.requests.length;
		assert.equal(await resolveInteractiveTerminalMode(core.env), "inline");
		assert.equal(core.requests.length, count, "unsafe socket must not be contacted");
	} finally { await core.dispose(); }
});

test("Core broker gates direct argv behind exact durable allocation and only closes the bound root", async () => {
	if (!supported) return;
	const core = await fakeCore({ "herdr.space": "workspace", "herdr.tab": "main", "hc-tui.popup": "1", private: "secret" });
	try {
		if (linux) await fs.promises.chmod(core.env.HC_TERMINAL_SOCKET, 0o750);
		const run = await stage(core, "core-child");
		const { paths } = run;
		const allocation = parseAllocationRecordV2(await readBrokerJson(paths.allocationPath), "core-child");
		assert.ok(allocation?.terminalMode === "herdr-core");
		assert.ok(hasAllocationIntentSourceBinding(run.parseIntent(), allocation));
		assert.ok(parseCommittedLaunchRecordV2(await readBrokerJson(paths.launchPath), "core-child", paths.runDir));
		assert.equal(hasAllocationIntentSourceBinding(run.parseIntent(), { ...allocation, target: { ...allocation.target, parentTerminalId: "t3" } }), false);
		assert.equal(parseAllocationRecordV2({ ...allocation, target: { ...allocation.target, terminalId: "remote/t2" } }), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, target: { ...allocation.target, protocol: 20 } }), null);
		const [request] = core.requests.filter(({ method }) => method === "terminal.run");
		assert.ok(request);
		assert.equal(request.params.parent, "t1");
		assert.equal(request.params.caller, "t1");
		assert.equal(request.params.wait, false);
		assert.equal(request.params.no_notify, true);
		assert.equal(request.params.rm, true);
		assert.equal(request.params.outlive_parent, true);
		assert.equal(Object.hasOwn(request.params.env, "HC_SCOPE"), false);
		const tab = request.params.labels["herdr.tab"];
		assert.equal(tab, "Scout #2");
		assert.deepEqual(request.params.labels, { "herdr.space": "workspace", "herdr.tab": tab, "herdr.title": tab });
		const { tabLabel, ...oldIntent } = run.intent;
		assert.ok(parseLaunchIntentV2(oldIntent, "core-child", paths.runDir));
		assert.equal(parseLaunchIntentV2({ ...oldIntent, tabLabel: tabLabel + "\n" }, "core-child", paths.runDir), null);
		for (const key of ["line", "on", "name"]) assert.equal(Object.hasOwn(request.params, key), false);
		assert.equal(fs.existsSync(run.launched), false);
		const aborted = new AbortController();
		aborted.abort();
		await assert.rejects(() => publishInteractiveLaunchGate({
			paths, runId: "core-child", terminalMode: "herdr-core",
			generation: getInteractiveShutdownGenerationForTest(), signal: aborted.signal,
		}), /aborted before gate/);
		assert.equal(fs.existsSync(paths.launchGatePath), false);
		await run.gate();
		await eventually(() => fs.existsSync(run.launched));
		assert.equal(await fs.promises.readFile(run.launched, "utf8"), "t2");
		assert.equal(fs.existsSync(path.join(core.root, "unsafe-startup")), false);
		const target = allocation.target;
		assert.equal(await closeHerdrCoreTerminal(target, async () => false), false);
		assert.equal(await closeHerdrCoreTerminal({ ...target, rootStartedAt: target.rootStartedAt + 1 }), false);
		core.setMode("alias-get");
		assert.equal(await inspectHerdrCoreTerminal(target), undefined);
		assert.equal(await closeHerdrCoreTerminal(target), false);
		core.setMode("normal");
		core.setCoreId("08".repeat(16));
		assert.equal(await inspectHerdrCoreTerminal(target), undefined);
		assert.equal(await closeHerdrCoreTerminal(target), false);
		core.setCoreId(CORE_ID);
		assert.deepEqual(await inspectHerdrCoreTerminal(target), { exists: true, exited: false });
		assert.deepEqual(await inspectHerdrCoreTerminal(target, true), { exists: true, exited: false, coreTab: "Scout #2", coreStatus: "blocked" });
		const rows = new Map([
			["t2", { pid: target.rootPid, created: target.createdMs, parent: "t1", state: "working" }],
			["t3", { pid: process.pid, created: 20, parent: "t2", state: "working" }],
		]);
		const read = (live = true) => readCoreScreen(target, ["t2", "t3"], () => true, rows, { matchesLiveBranch: async () => live });
		assert.equal(await read(), "nested screen");
		assert.equal(await read(false), undefined);
		rows.get("t3")!.created++;
		assert.equal(await read(), undefined);
		assert.equal(core.requests.filter(r => r.method === "terminal.read").length, 1);
		assert.equal(await closeHerdrCoreTerminal(target), true);
		assert.deepEqual(await inspectHerdrCoreTerminal(target), { exists: false });
		assert.equal(core.requests.filter(({ method }) => method === "terminal.run").length, 1);
	} finally { await core.dispose(); }
});

test("Core nested, overflow and invalid spaces use title-only workers without changing parentage", async () => {
	if (!linux) return;
	for (const [space, siblings, nested, lists] of [["workspace", 0, true, 0], ["workspace", 5, false, 1], ["bad\u202espace", 0, false, 0]] as const) {
		const core = await fakeCore({ "herdr.space": space }, siblings);
		try {
			await stage(core, "core-worker", false, nested);
			const runs = core.requests.filter(req => req.method === "terminal.run");
			assert.equal(runs.length, 1);
			assert.equal(runs[0].params.parent, "t1");
			assert.deepEqual(runs[0].params.labels, { "herdr.title": "Scout" });
			assert.equal(core.requests.filter(req => req.method === "terminal.list").length, lists);
		} finally { await core.dispose(); }
	}
});

test("an interrupted Linux broker releases its tab reservation", async () => {
	if (!linux) return;
	const core = await fakeCore({ "herdr.space": "workspace" });
	try {
		core.setMode("hold-list");
		await stage(core, "core-interrupted", true);
		core.setMode("normal");
		await stage(core, "core-next");
		const runs = core.requests.filter(({ method }) => method === "terminal.run");
		assert.equal(runs.length, 1);
		assert.equal(runs[0]?.params.labels["herdr.tab"], "Scout #2");
	} finally { await core.dispose(); }
});

test("lost Core allocation response is retained, not replayed or reported as absence", async () => {
	if (!linux) return;
	const core = await fakeCore({ "herdr.space": "workspace" });
	try {
		core.setMode("lose-run");
		const run = await stage(core, "core-uncertain");
		const request = core.requests.find(({ method }) => method === "terminal.run");
		assert.match(request?.params.labels["herdr.tab"], /^Scout #[a-f0-9]{8}$/);
		assert.equal(fs.readdirSync(core.root).some((name) => name.startsWith(".pi-tab-")), false);
		assert.equal(await readBrokerJson(run.paths.allocationPath), null);
		assert.equal(await readBrokerJson(run.paths.launchPath), null);
		assert.equal((await readBrokerJson(run.paths.residualRiskPath) as { reason?: string })?.reason, "possible-unrecorded-allocation");
		assert.equal(core.requests.filter(({ method }) => method === "terminal.run").length, 1);
		assert.equal(fs.existsSync(run.launched), false);
	} finally { await core.dispose(); }
});

async function withFakePi(run: (fixture: {
	core: Awaited<ReturnType<typeof fakeCore>>;
	rootDir: string;
	started: string;
	launch: (options?: { signal?: AbortSignal; treePermitLease?: TreePermitLease }) => ReturnType<typeof runAgent>;
}) => Promise<void>, publishState: boolean) {
	const core = await fakeCore();
	const entrypoint = path.join(core.root, "pi.ts");
	const rootDir = path.join(core.root, "runs");
	const started = path.join(core.root, "started.json");
	const priorArg = process.argv[1];
	const env = { ...core.env, HC_SCOPE: "parent-only", PI_SUBAGENT_RUN_STATE_DIR: rootDir, PI_SUBAGENT_BROKER_RUNTIME: runtime };
	const prior = Object.entries(env).map(([name]) => [name, process.env[name]] as const);
	try {
		await fs.promises.writeFile(entrypoint, `
			import { writeFile } from "node:fs/promises";
			import { atomicWriteJson, getCurrentProcessStartedAt } from ${JSON.stringify(path.resolve("src/runtime/run-protocol.ts"))};
			if (process.argv.includes("--version")) { console.log("1.8.0"); process.exit(0); }
			if (process.env.HC_SCOPE !== "test-core-scope") process.exit(2);
			process.on("SIGTERM", () => {});
			process.on("SIGHUP", () => {});
			const state = { version: 1, runId: process.env.PI_SUBAGENT_RUN_ID, sequence: 1, phase: "running",
				updatedAt: Date.now(), childPid: process.pid, childStartedAt: getCurrentProcessStartedAt() };
			if (${publishState}) await atomicWriteJson(process.env.PI_SUBAGENT_RUN_STATE_PATH, state);
			await writeFile(${JSON.stringify(started)}, JSON.stringify(state) + "\\n", { mode: 0o600 });
			await Bun.sleep(8000);
		`, { mode: 0o700 });
		process.argv[1] = entrypoint;
		Object.assign(process.env, env);
		await resetInteractiveShutdownForSession();
		await run({ core, rootDir, started, launch: (options) => runAgent({
			cwd: core.root, agents: [{ name: "worker", description: "Core fixture", systemPrompt: "", source: "user", filePath: entrypoint }],
			agentName: "worker", task: "synthetic Core run", terminalMode: "herdr-core", delegationMode: "spawn",
			parentDepth: 0, parentAgentStack: [], maxDepth: 3, preventCycles: true,
			makeDetails: (results) => ({ mode: "single", toolLabel: "Subagent", delegationMode: "spawn", terminalMode: "herdr-core", projectAgentsDir: null, results }),
			...options,
		}) });
	} finally {
		const child = parseRunState(await readJsonFile(started));
		if (child?.childPid && child.childStartedAt && classifyParentProcessIdentity(child.childPid, child.childStartedAt) === "live") {
			process.kill(child.childPid, "SIGKILL");
			await eventually(() => classifyParentProcessIdentity(child.childPid!, child.childStartedAt!) === "dead");
		}
		for (const runId of listActiveInteractiveRunIds()) unregisterCommittedInteractiveRun(runId, true);
		await resetInteractiveShutdownForSession();
		process.argv[1] = priorArg;
		for (const [name, value] of prior) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
		await core.dispose();
	}
}

for (const rootLost of [false, true]) {
	test(`Core cancellation ${rootLost ? "retains recovery for a reparented live Pi after root loss" : "terminates the exact durable Pi before confirming release"}`, { timeout: 10_000 }, async () => {
		if (!linux) return;
		await withFakePi(async ({ core, rootDir, started, launch }) => {
			const abort = new AbortController();
			const run = launch({ signal: abort.signal });
			const child = await Promise.race([
				eventually(async () => parseRunState(await readJsonFile(started))),
				run.then((result) => assert.fail(`Pi did not start: ${result.stderr}`)),
			]) as NonNullable<ReturnType<typeof parseRunState>>;
			const paths = resolveRunArtifactPaths(child.runId, rootDir);
			const allocation = parseAllocationRecordV2(await readBrokerJson(paths.allocationPath), child.runId);
			assert.ok(allocation?.terminalMode === "herdr-core" && child.childPid && child.childStartedAt);
			assert.notEqual(child.childPid, allocation.target.rootPid);
			if (rootLost) {
				process.kill(allocation.target.rootPid, "SIGKILL");
				await eventually(async () => (await inspectHerdrCoreTerminal(allocation.target))?.exists === false);
			}
			abort.abort();
			const result = await run;
			assert.equal(result.exitCode, 130, result.stderr);
			assert.equal(classifyParentProcessIdentity(child.childPid, child.childStartedAt), rootLost ? "live" : "dead");
			assert.deepEqual(await inspectHerdrCoreTerminal(allocation.target), { exists: false });
			assert.deepEqual(listActiveInteractiveRunIds(), rootLost ? [child.runId] : []);
			assert.ok(await readBrokerJson(paths.statePath));
			assert.equal(classifyParentProcessIdentity(process.pid, getCurrentProcessStartedAt()!), "live");
			assert.equal(core.requests.filter(({ method }) => method === "terminal.run").length, 1);
		}, true);
	});
}

for (const action of ["abort", "shutdown", "after resume"] as const) {
	test(`Core tree permit startup is fenced by ${action}`, { timeout: 10_000 }, async () => {
		if (!linux) return;
		await withFakePi(async ({ core, rootDir, started, launch }) => {
			const abort = new AbortController();
			let binding: { pid: number; startedAt: number } | undefined;
			let finishBinding!: () => void;
			const finish = new Promise<void>((resolve) => { finishBinding = resolve; });
			let rebound = false;
			const lease = {
				authority: { rootDir }, exportChildEnv: () => ({}),
				async bindChildIdentity(identity: { pid: number; startedAt: number }) { binding = identity; await finish; return true; },
				async rebindChildIdentity() { rebound = true; return false; },
			} as unknown as TreePermitLease;
			const run = launch({ treePermitLease: lease, signal: abort.signal });
			await Promise.race([eventually(() => binding), run.then((result) => assert.fail(`Wrapper did not bind: ${result.stderr}`))]);
			try {
				if (action === "shutdown") await beginInteractiveShutdownForSession();
				if (action === "abort") abort.abort();
				if (action === "after resume") {
					finishBinding();
					await eventually(() => fs.existsSync(started));
					abort.abort();
				}
			} finally { finishBinding(); }
			const begin = performance.now();
			const result = await run;
			assert.equal(result.exitCode, action === "shutdown" ? 1 : 130, result.stderr);
			assert.match(result.stderr, /startup was cancelled or fenced/);
			assert.ok(performance.now() - begin < 3500, "did not wait for the 10s startup deadline");
			assert.equal(rebound, false);
			assert.equal(fs.existsSync(started), action === "after resume", "do not execute Pi after abort/fence during bind");
			await eventually(() => classifyParentProcessIdentity(binding!.pid, binding!.startedAt) === "dead");
			const [request] = core.requests.filter(({ method }) => method === "terminal.run");
			assert.ok(request, "owner still cleans up its committed wrapper");
			assert.deepEqual(request.params.labels, { "herdr.title": "Worker" }, "do not invent a workspace for an unlabelled parent");
		}, false);
	});
}
