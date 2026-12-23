import { afterEach, describe, test } from "bun:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import {
	RUN_PROTOCOL_VERSION,
	RUN_STATE_DIR_ENV,
	ensureRunStateRoot,
	getRunStateRoot,
	writePrivateFile,
	V3_FAILURE_BOUNDARY_CAPABILITY,
	hasV3FailureBoundaryCapability,
	V3_METADATA_TAIL_SUCCESS_BOUNDARY_CAPABILITY,
	hasV3MetadataTailSuccessBoundaryCapability,
	classifyParentProcessIdentity,
	getCurrentProcessStartedAt,
	atomicWriteJson,
	assertSafeRunArtifactPaths,
	assertSafeStateRoot,
	isParentLeaseStale,
	isMatchingLiveProcessIdentity,
	isUsableParentLease,
	isPrivateOwnedDirectory,
	parseAllocationRecordV2,
	parseCompletionRecord,
	parseCompletionAuthority,
	parseCancellationFence,
	parseCompletionFence,
	parseCompletionFenceAck,
	parseCompletionRecordV2,
	parseCompletionRecordV3,
	parseDecisionV2,
	parseLaunchGateV2,
	parseLaunchIntentV2,
	parseLaunchDeliveryUnknownV2,
	isValidHerdrTabLabel,
	hasAllocationIntentSourceBinding,
	hasValidV2StateDependencies,
	parseLaunchRecord,
	publishImmutableJson,
	publishCompletionRecordV2,
	publishCompletionRecordV3,
	readBoundedPrivateJson,
	readBrokerArtifact,
	readBrokerJson,
	parseParentLease,
	parseLinuxProcessIdentity,
	parseDarwinProcessIdentity,
	parseRunState,
	parseDetachedOwnershipRecord,
	parseOwnershipTransferRequest,
	parseOwnershipTransferAck,
	sameOwnershipTransfer,
	prepareRunArtifactPaths,
	readJsonFile,
	removeRunArtifacts,
	scheduleRunArtifactCleanup,
	startParentLeaseWriter,
	selectDefaultRunStateRoot,
	STATE_ROOT_MARKER_NAME,
	RUN_DIRECTORY_MARKER_NAME,
} from "../../src/runtime/run-protocol";
import { buildTmuxWindowLabel } from "../../src/runtime/tmux-window-label.mjs";

const tempDirs: string[] = [];
const tmuxGeneration = (socketPath: string) => ({ socketPath, socketDev: "1", socketIno: "2", serverStartedAt: 3 });

afterEach(async () => {
	while (tempDirs.length > 0) {
		await fs.promises.rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("run protocol", () => {
	test("uses exact Herdr tab-label run-id binding for dotted run IDs", () => {
		assert.equal(isValidHerdrTabLabel("pi-subagent:run.id:agent", "run.id"), true);
		assert.equal(isValidHerdrTabLabel("pi-subagent:runXid:agent", "run.id"), false);
	});

	test("creates private state and run directories without allowing path traversal", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "run-1" });

		assert.equal((await fs.promises.stat(paths.rootDir)).mode & 0o777, 0o700);
		assert.equal((await fs.promises.stat(paths.runDir)).mode & 0o777, 0o700);
		assert.equal((await fs.promises.stat(paths.shellHomePath)).mode & 0o777, 0o700);
		assert.equal((await fs.promises.stat(paths.rootMarkerPath)).mode & 0o777, 0o600);
		assert.equal((await fs.promises.stat(paths.runMarkerPath)).mode & 0o777, 0o600);
		assert.deepEqual(await readJsonFile(paths.rootMarkerPath), { version: 1, kind: "pi-subagent-state-root" });
		assert.deepEqual(await readJsonFile(paths.runMarkerPath), { version: 1, kind: "pi-subagent-run-directory", runId: "run-1" });
		assert.equal(path.basename(paths.detachedOwnershipPath), "detached-ownership.json");
		assert.equal(await isPrivateOwnedDirectory(paths.rootDir), true);
		assert.equal(await isPrivateOwnedDirectory(paths.runDir), true);
		assert.equal(await isPrivateOwnedDirectory(paths.shellHomePath), true);
		assert.deepEqual(await fs.promises.readdir(paths.shellHomePath), []);
		await assert.rejects(() => prepareRunArtifactPaths({ rootDir: root, runId: "../escape" }), /Invalid subagent run id/);
	});

	for (const rootMode of [0o700, 0o750]) {
		for (const marked of [false, true]) {
			test(`accepts an existing ${rootMode.toString(8)} ${marked ? "marked" : "empty"} root without chmod or ownership changes`, async () => {
				if (process.platform === "win32") return;
				const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(root);
				await fs.promises.chmod(root, rootMode);
				const markerPath = path.join(root, STATE_ROOT_MARKER_NAME);
				const marker = `${JSON.stringify({ version: 1, kind: "pi-subagent-state-root" })}\n`;
				if (marked) await fs.promises.writeFile(markerPath, marker, { mode: 0o600 });
				const before = await fs.promises.stat(root);
				const originalChmod = fs.promises.chmod;
				Object.defineProperty(fs.promises, "chmod", {
					configurable: true, writable: true,
					value: (async (...args: unknown[]) => {
						assert.notEqual(args[0], root, "an existing root must never be chmodded");
						return Reflect.apply(originalChmod, fs.promises, args);
					}) as typeof fs.promises.chmod,
				});
				try {
					assert.equal(getRunStateRoot({ [RUN_STATE_DIR_ENV]: root }), root);
					assert.equal(selectDefaultRunStateRoot(root), root);
					assert.equal(await ensureRunStateRoot(root), await fs.promises.realpath(root));
					const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "existing-root" });
					await assertSafeRunArtifactPaths(paths);
					await assertSafeStateRoot(root);
					assert.equal(selectDefaultRunStateRoot(root), root);
					assert.equal((await fs.promises.stat(paths.runDir)).mode & 0o777, 0o700);
					assert.equal((await fs.promises.stat(paths.shellHomePath)).mode & 0o777, 0o700);
					assert.equal((await fs.promises.stat(markerPath)).mode & 0o777, 0o600);
					assert.equal(await fs.promises.readFile(markerPath, "utf8"), marker);
					const after = await fs.promises.stat(root);
					assert.equal(after.mode, before.mode);
					assert.equal(after.uid, before.uid);
					assert.equal(after.gid, before.gid);
					assert.equal(after.ino, before.ino);
				} finally {
					Object.defineProperty(fs.promises, "chmod", { configurable: true, writable: true, value: originalChmod });
				}
			});
		}
	}

	test("creates a new 0750 root while keeping run directories and artifacts private", async () => {
		if (process.platform === "win32") return;
		const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(container);
		const parent = path.join(container, "new-parent");
		const root = path.join(parent, "new-root");
		await ensureRunStateRoot(root);
		assert.equal((await fs.promises.stat(parent)).mode & 0o777, 0o700, "new ancestors remain private");
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "new-root" });
		await writePrivateFile(paths.taskPath, "private task");
		await atomicWriteJson(paths.statePath, { private: true });
		await publishImmutableJson(paths.launchIntentPath, { private: true });
		assert.equal((await fs.promises.stat(root)).mode & 0o777, 0o750);
		assert.equal(await isPrivateOwnedDirectory(root), false, "the generic non-root policy must remain 0700-only");
		for (const directory of [paths.runDir, paths.shellHomePath]) {
			assert.equal((await fs.promises.stat(directory)).mode & 0o777, 0o700);
			assert.equal(await isPrivateOwnedDirectory(directory), true);
		}
		for (const file of [paths.rootMarkerPath, paths.runMarkerPath, paths.taskPath, paths.statePath, paths.launchIntentPath]) {
			assert.equal((await fs.promises.stat(file)).mode & 0o777, 0o600);
		}
		assert.deepEqual(await readBoundedPrivateJson(paths.statePath), { private: true });
		assert.deepEqual(await readBrokerJson(paths.launchIntentPath), { private: true });
		await removeRunArtifacts(paths);
		assert.equal(fs.existsSync(paths.runDir), false);
		await assertSafeStateRoot(root);
	});

	test("rejects 0750 non-root directories even beneath an accepted 0750 root", async () => {
		if (process.platform === "win32") return;
		const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(container);
		const paths = await prepareRunArtifactPaths({ rootDir: path.join(container, "state"), runId: "private-run" });
		await atomicWriteJson(paths.statePath, { private: true });
		await fs.promises.chmod(paths.runDir, 0o750);
		assert.equal(await isPrivateOwnedDirectory(paths.runDir), false);
		await assert.rejects(() => assertSafeRunArtifactPaths(paths), /run directory is not private/);
		await assert.rejects(() => atomicWriteJson(paths.statePath, {}), /run directory is not private/);
		assert.equal(await readBoundedPrivateJson(paths.statePath), null);
		await fs.promises.chmod(paths.runDir, 0o700);
		await fs.promises.chmod(paths.shellHomePath, 0o750);
		assert.equal(await isPrivateOwnedDirectory(paths.shellHomePath), false);
	});

	for (const rootMode of [0o770, 0o755]) {
		test(`rejects an existing ${rootMode.toString(8)} root without modifying it`, async () => {
			if (process.platform === "win32") return;
			const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(root);
			await fs.promises.chmod(root, rootMode);
			assert.equal(selectDefaultRunStateRoot(root), root);
			await assert.rejects(() => ensureRunStateRoot(root));
			await assert.rejects(() => prepareRunArtifactPaths({ rootDir: root, runId: "unsafe-root" }));
			assert.equal((await fs.promises.stat(root)).mode & 0o777, rootMode);
			assert.deepEqual(await fs.promises.readdir(root), []);
		});
	}

	test("rejects a foreign-owned 0750 root through sync and async root validation", async () => {
		if (process.platform === "win32" || typeof process.getuid !== "function") return;
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(root);
		await fs.promises.chmod(root, 0o750);
		await fs.promises.writeFile(path.join(root, "legacy.json"), "legacy", { mode: 0o600 });
		const originalGetuid = process.getuid;
		const foreignUid = originalGetuid() + 1;
		process.getuid = () => foreignUid;
		try {
			assert.equal(selectDefaultRunStateRoot(root), root, "a foreign root cannot authorize migration");
			await assert.rejects(() => ensureRunStateRoot(root), /not an owned 0700\/0750 directory/);
			await assert.rejects(() => assertSafeStateRoot(root), /not an owned 0700\/0750 directory/);
			assert.equal((await fs.promises.stat(root)).mode & 0o777, 0o750);
			assert.deepEqual(await fs.promises.readdir(root), ["legacy.json"]);
		} finally { process.getuid = originalGetuid; }
	});

	test("publishes an optional initial parent lease before returning the run directory", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "initial-owner", initialParentLease: { parentPid: 42, parentStartedAt: 7, renewedAt: 100 } });
		assert.deepEqual(parseParentLease(await readBoundedPrivateJson(paths.parentLeasePath), "initial-owner", 100), {
			version: RUN_PROTOCOL_VERSION, runId: "initial-owner", parentPid: 42, parentStartedAt: 7, renewedAt: 100,
		});
	});

	test("distinguishes live, dead/reused, and unknown process identity", () => {
		const startedAt = getCurrentProcessStartedAt(); assert.ok(startedAt);
		assert.equal(classifyParentProcessIdentity(process.pid, startedAt), "live");
		assert.equal(classifyParentProcessIdentity(process.pid, startedAt + 1), "dead");
		assert.equal(classifyParentProcessIdentity(0, startedAt), "unknown");
	});

	test("probes the same macOS start tuple under different local time zones", () => {
		if (process.platform !== "darwin") return;
		const originalZone = process.env.TZ;
		const originalLocale = process.env.LC_ALL;
		try {
			process.env.TZ = "UTC";
			process.env.LC_ALL = "C";
			const startedAt = getCurrentProcessStartedAt();
			assert.ok(startedAt);
			process.env.TZ = "Pacific/Honolulu";
			process.env.LC_ALL = "fr_FR.UTF-8";
			assert.equal(getCurrentProcessStartedAt(), startedAt);
			assert.equal(classifyParentProcessIdentity(process.pid, startedAt), "live");
		} finally {
			if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone;
			if (originalLocale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = originalLocale;
		}
	});

	test("rejects malformed or non-private ownership markers", async () => {
		if (process.platform === "win32") return;
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "marked-run" });
		await fs.promises.chmod(paths.rootMarkerPath, 0o644);
		await assert.rejects(() => assertSafeStateRoot(root), /ownership marker/);
		await fs.promises.chmod(paths.rootMarkerPath, 0o600);
		await fs.promises.writeFile(paths.runMarkerPath, `${JSON.stringify({ version: 1, kind: "pi-subagent-run-directory", runId: "other" })}\n`, { mode: 0o600 });
		await assert.rejects(() => assertSafeRunArtifactPaths(paths), /ownership marker/);
	});

	test("rejects a populated marker-less state root without migrating or modifying it", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		await fs.promises.writeFile(path.join(root, "legacy.json"), "legacy", { mode: 0o600 });
		await assert.rejects(() => prepareRunArtifactPaths({ rootDir: root, runId: "new-run" }), /ownership marker is missing from nonempty root/);
		assert.equal(fs.existsSync(path.join(root, STATE_ROOT_MARKER_NAME)), false);
		assert.equal(fs.existsSync(path.join(root, "legacy.json")), true);
	});

	test("selects a fresh sibling for a private populated marker-less default root", async () => {
		const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(container);
		const root = path.join(container, "default-root");
		await fs.promises.mkdir(root, { mode: 0o700 });
		await fs.promises.writeFile(path.join(root, "legacy.json"), "legacy", { mode: 0o600 });

		assert.equal(selectDefaultRunStateRoot(root), `${root}-owned-v1`);
		assert.equal(fs.existsSync(path.join(root, STATE_ROOT_MARKER_NAME)), false);
		assert.equal(await fs.promises.readFile(path.join(root, "legacy.json"), "utf8"), "legacy");
	});

	test("keeps empty, marked, unsafe, and marker-publication roots on the strict validation path", async () => {
		if (process.platform === "win32") return;
		const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(container);
		const empty = path.join(container, "empty");
		const marked = path.join(container, "marked");
		const unsafe = path.join(container, "unsafe");
		const publishing = path.join(container, "publishing");
		await fs.promises.mkdir(empty, { mode: 0o700 });
		await fs.promises.mkdir(marked, { mode: 0o700 });
		await fs.promises.writeFile(path.join(marked, STATE_ROOT_MARKER_NAME), JSON.stringify({ version: 1, kind: "pi-subagent-state-root" }), { mode: 0o600 });
		await fs.promises.mkdir(unsafe, { mode: 0o770 });
		await fs.promises.chmod(unsafe, 0o770);
		await fs.promises.writeFile(path.join(unsafe, "legacy.json"), "legacy", { mode: 0o600 });
		await fs.promises.mkdir(publishing, { mode: 0o700 });
		await fs.promises.writeFile(path.join(publishing, `.${STATE_ROOT_MARKER_NAME}.42.abcdef.tmp`), "pending", { mode: 0o600 });

		assert.equal(selectDefaultRunStateRoot(empty), empty);
		assert.equal(selectDefaultRunStateRoot(marked), marked);
		assert.equal(selectDefaultRunStateRoot(unsafe), unsafe);
		assert.equal(selectDefaultRunStateRoot(publishing), publishing);
	});

	test("advances past a populated marker-less migration fallback without modifying retained state", async () => {
		const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(container);
		const root = path.join(container, "default-root");
		const fallback = `${root}-owned-v1`;
		await fs.promises.mkdir(root, { mode: 0o700 });
		await fs.promises.mkdir(fallback, { mode: 0o700 });
		await fs.promises.writeFile(path.join(root, "legacy.json"), "default", { mode: 0o600 });
		await fs.promises.writeFile(path.join(fallback, "retained.json"), "fallback", { mode: 0o600 });

		assert.equal(selectDefaultRunStateRoot(root), `${fallback}-2`);
		assert.equal(fs.existsSync(path.join(root, STATE_ROOT_MARKER_NAME)), false);
		assert.equal(fs.existsSync(path.join(fallback, STATE_ROOT_MARKER_NAME)), false);
		assert.equal(await fs.promises.readFile(path.join(root, "legacy.json"), "utf8"), "default");
		assert.equal(await fs.promises.readFile(path.join(fallback, "retained.json"), "utf8"), "fallback");
	});

	for (const rootMode of [0o700, 0o750]) {
		test(`preserves ${rootMode.toString(8)} marker-less legacy roots and advances past a populated fallback`, async () => {
			if (process.platform === "win32") return;
			const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(container);
			const root = path.join(container, "default-root");
			const fallback = `${root}-owned-v1`;
			for (const directory of [root, fallback]) {
				await fs.promises.mkdir(directory, { mode: rootMode });
				await fs.promises.chmod(directory, rootMode);
				await fs.promises.writeFile(path.join(directory, "legacy.json"), "private legacy", { mode: 0o600 });
				await assert.rejects(() => ensureRunStateRoot(directory), /ownership marker is missing from nonempty root/);
				assert.equal((await fs.promises.stat(directory)).mode & 0o777, rootMode);
				assert.equal(await fs.promises.readFile(path.join(directory, "legacy.json"), "utf8"), "private legacy");
				assert.equal(fs.existsSync(path.join(directory, STATE_ROOT_MARKER_NAME)), false);
			}
			assert.equal(selectDefaultRunStateRoot(root), `${fallback}-2`);
			await ensureRunStateRoot(`${fallback}-2`);
			assert.equal(selectDefaultRunStateRoot(root), `${fallback}-2`, "reuse initialized authority instead of splitting state");
		});

		test(`keeps selecting the first initialized ${rootMode.toString(8)} migration fallback`, async () => {
			if (process.platform === "win32") return;
			const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(container);
			const root = path.join(container, "default-root");
			const fallback = `${root}-owned-v1`;
			await fs.promises.mkdir(root, { mode: rootMode });
			await fs.promises.chmod(root, rootMode);
			await fs.promises.writeFile(path.join(root, "legacy.json"), "legacy", { mode: 0o600 });
			assert.equal(selectDefaultRunStateRoot(root), fallback);
			await fs.promises.mkdir(fallback, { mode: rootMode });
			await fs.promises.chmod(fallback, rootMode);
			await prepareRunArtifactPaths({ rootDir: fallback, runId: "fallback-run" });
			assert.equal(selectDefaultRunStateRoot(root), fallback);
			await assertSafeStateRoot(fallback);
			assert.equal((await fs.promises.stat(fallback)).mode & 0o777, rootMode);
			assert.equal((await fs.promises.stat(path.join(fallback, STATE_ROOT_MARKER_NAME))).mode & 0o777, 0o600);
		});
	}

	for (const invalidMarker of ["malformed", "public", "group-writable", "symlink"] as const) {
		test(`rejects a 0750 fallback with a ${invalidMarker} marker without replacing or bypassing it`, async () => {
			if (process.platform === "win32") return;
			const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(container);
			const root = path.join(container, "default-root");
			const fallback = `${root}-owned-v1`;
			for (const directory of [root, fallback]) {
				await fs.promises.mkdir(directory, { mode: 0o750 });
				await fs.promises.chmod(directory, 0o750);
			}
			await fs.promises.writeFile(path.join(root, "legacy.json"), "legacy", { mode: 0o600 });
			const markerPath = path.join(fallback, STATE_ROOT_MARKER_NAME);
			const validMarker = `${JSON.stringify({ version: 1, kind: "pi-subagent-state-root" })}\n`;
			if (invalidMarker === "symlink") {
				const target = path.join(container, "marker-target.json");
				await fs.promises.writeFile(target, validMarker, { mode: 0o600 });
				await fs.promises.symlink(target, markerPath);
			} else {
				await fs.promises.writeFile(markerPath, invalidMarker === "malformed" ? "{}\n" : validMarker, { mode: 0o600 });
				if (invalidMarker !== "malformed") await fs.promises.chmod(markerPath, invalidMarker === "public" ? 0o644 : 0o660);
			}
			const before = await fs.promises.lstat(markerPath);
			const textBefore = await fs.promises.readFile(markerPath, "utf8");
			assert.equal(selectDefaultRunStateRoot(fallback), fallback);
			assert.equal(selectDefaultRunStateRoot(root), fallback, "an invalid marker must fail validation, not select new authority");
			await assert.rejects(() => ensureRunStateRoot(fallback), /ownership marker/);
			await assert.rejects(() => prepareRunArtifactPaths({ rootDir: fallback, runId: "unsafe-marker" }), /ownership marker/);
			await assert.rejects(() => assertSafeStateRoot(fallback), /ownership marker/);
			const after = await fs.promises.lstat(markerPath);
			assert.equal(after.ino, before.ino);
			assert.equal(after.mode, before.mode);
			assert.equal(await fs.promises.readFile(markerPath, "utf8"), textBefore);
			assert.equal((await fs.promises.stat(fallback)).mode & 0o777, 0o750);
			assert.deepEqual(await fs.promises.readdir(fallback), [STATE_ROOT_MARKER_NAME]);
			assert.equal(fs.existsSync(`${fallback}-2`), false);
		});
	}

	test("rejects unsafe existing ancestors without creating or chmodding a root", async () => {
		if (process.platform === "win32") return;
		const container = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(container);
		const renameable = path.join(container, "renameable");
		const absentRoot = path.join(renameable, "state");
		await fs.promises.mkdir(renameable, { mode: 0o700 });
		await fs.promises.chmod(renameable, 0o770);
		const before = (await fs.promises.stat(renameable)).mode & 0o777;
		await assert.rejects(() => prepareRunArtifactPaths({ rootDir: absentRoot, runId: "run" }), /group\/other writable/);
		assert.equal(fs.existsSync(absentRoot), false);
		assert.equal((await fs.promises.stat(renameable)).mode & 0o777, before);
		await fs.promises.mkdir(absentRoot, { mode: 0o750 });
		await fs.promises.chmod(absentRoot, 0o750);
		await assert.rejects(() => ensureRunStateRoot(absentRoot), /group\/other writable/);
		assert.equal((await fs.promises.stat(absentRoot)).mode & 0o777, 0o750);
		assert.deepEqual(await fs.promises.readdir(absentRoot), []);
		const actual = path.join(container, "actual"); const linked = path.join(container, "linked");
		await ensureRunStateRoot(actual); await fs.promises.symlink(actual, linked);
		assert.equal((await fs.promises.stat(actual)).mode & 0o777, 0o750);
		assert.equal(selectDefaultRunStateRoot(linked), linked);
		await assert.rejects(() => ensureRunStateRoot(linked), /must not be a symlink/);
		await assert.rejects(() => assertSafeStateRoot(linked), /must not be a symlink/);
		await assert.rejects(() => prepareRunArtifactPaths({ rootDir: linked, runId: "run" }), /must not be a symlink/);
		assert.equal(fs.existsSync(path.join(actual, "run")), false);
	});

	test("atomically writes private JSON and validates run-bound records", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "run-json" });
		const state = {
			version: RUN_PROTOCOL_VERSION,
			runId: "run-json",
			sequence: 2,
			phase: "running",
			updatedAt: 123,
		};
		await atomicWriteJson(paths.statePath, state);

		assert.equal((await fs.promises.stat(paths.statePath)).mode & 0o777, 0o600);
		assert.deepEqual(parseRunState(await readJsonFile(paths.statePath), "run-json"), state);
		assert.equal(parseRunState(state, "other-run"), null);
		assert.deepEqual((await fs.promises.readdir(paths.runDir)).sort(), [RUN_DIRECTORY_MARKER_NAME, "shell-home", "state.json"]);
	});

	test("reads bounded, stable private JSON run artifacts", async () => {
		if (process.platform === "win32") return;
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "bounded-read" });
		await fs.promises.writeFile(paths.statePath, '{"ok":true}', { mode: 0o600 });
		await fs.promises.chmod(paths.statePath, 0o600);
		assert.deepEqual(await readBoundedPrivateJson(paths.statePath), { ok: true });
		assert.equal(await readBoundedPrivateJson(paths.completionPath), null);
		assert.equal(await readBoundedPrivateJson("relative.json"), null);
		assert.equal((await fs.promises.stat(paths.statePath)).uid, process.getuid?.());
	});

	test("rejects a FIFO without blocking and remains usable for later artifact reads", async () => {
		if (process.platform === "win32") return;
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "bounded-fifo" });
		const fifo = path.join(paths.runDir, "artifact.fifo");
		assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
		await fs.promises.chmod(fifo, 0o600);

		const writerRelease = new Promise<void>((resolve) => setTimeout(() => {
			void fs.promises.open(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW)
				.then((handle) => handle.close())
				.catch(() => undefined)
				.finally(resolve);
		}, 250));
		const started = Date.now();
		const fifoResult = await readBoundedPrivateJson(fifo);
		const elapsed = Date.now() - started;
		await writerRelease;
		assert.equal(fifoResult, null);
		assert.ok(elapsed < 150, "a FIFO must be rejected before an absent writer can block the worker");

		await fs.promises.unlink(fifo);
		await fs.promises.writeFile(fifo, '{"afterFifo":true}', { mode: 0o600 });
		await fs.promises.chmod(fifo, 0o600);
		assert.deepEqual(await readBoundedPrivateJson(fifo), { afterFifo: true });
	});

	test("rejects symlinked, oversized, malformed, and non-private bounded JSON artifacts", async () => {
		if (process.platform === "win32") return;
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "bounded-invalid" });
		const target = path.join(paths.runDir, "target.json");
		await fs.promises.writeFile(target, '{"ok":true}', { mode: 0o600 });
		await fs.promises.chmod(target, 0o600);
		await fs.promises.symlink(target, paths.statePath);
		assert.equal(await readBoundedPrivateJson(paths.statePath), null);
		await fs.promises.unlink(paths.statePath);

		const oversized = path.join(paths.runDir, "oversized.json");
		const oversizedHandle = await fs.promises.open(oversized, "wx", 0o600);
		try { await oversizedHandle.truncate(256 * 1024 + 1); } finally { await oversizedHandle.close(); }
		assert.equal((await fs.promises.stat(oversized)).size, 256 * 1024 + 1);
		assert.equal(await readBoundedPrivateJson(oversized), null);

		await fs.promises.writeFile(paths.statePath, Buffer.from([0xff]), { mode: 0o600 });
		await fs.promises.chmod(paths.statePath, 0o600);
		assert.equal(await readBoundedPrivateJson(paths.statePath), null);
		await fs.promises.writeFile(paths.statePath, "{", { mode: 0o600 });
		assert.equal(await readBoundedPrivateJson(paths.statePath), null);
		await fs.promises.writeFile(paths.statePath, '{"ok":true}', { mode: 0o600 });
		await fs.promises.chmod(paths.statePath, 0o644);
		assert.equal(await readBoundedPrivateJson(paths.statePath), null);
	});

	test("rejects a bounded JSON artifact replaced after descriptor open", async () => {
		if (process.platform === "win32") return;
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "bounded-replaced" });
		await fs.promises.writeFile(paths.statePath, '{"original":true}', { mode: 0o600 });
		await fs.promises.chmod(paths.statePath, 0o600);
		const replacement = path.join(paths.runDir, "replacement.json");
		await fs.promises.writeFile(replacement, '{"replacement":true}', { mode: 0o600 });
		await fs.promises.chmod(replacement, 0o600);

		const originalLstat = fs.promises.lstat;
		let replaceOnArtifactLstat = true;
		Object.defineProperty(fs.promises, "lstat", {
			configurable: true,
			writable: true,
			value: (async (...args: unknown[]) => {
				if (replaceOnArtifactLstat && args[0] === paths.statePath) {
					replaceOnArtifactLstat = false;
					await fs.promises.rename(replacement, paths.statePath);
				}
				return Reflect.apply(originalLstat, fs.promises, args);
			}) as typeof fs.promises.lstat,
		});
		try {
			assert.equal(await readBoundedPrivateJson(paths.statePath), null);
		} finally {
			Object.defineProperty(fs.promises, "lstat", { configurable: true, writable: true, value: originalLstat });
		}
	});

	test("strictly binds immutable ownership transfer request and acknowledgement", () => {
		const request = { contract: "pi-subagent.detached-transfer" as const, version: 1 as const, kind: "request" as const,
			transferId: "123e4567-e89b-12d3-a456-426614174001", runId: "transfer-run", allocation: { algorithm: "sha256" as const, digest: "a".repeat(64) },
			parent: { pid: 11, startedAt: 12 }, child: { pid: 13, startedAt: 14 }, requestedAt: 15 };
		const { requestedAt: _requestedAt, ...transfer } = request;
		const ack = { ...transfer, kind: "ack" as const, acknowledgedAt: 16 };
		assert.deepEqual(parseOwnershipTransferRequest(request, "transfer-run"), request);
		assert.ok(parseOwnershipTransferAck(ack, "transfer-run"));
		assert.equal(sameOwnershipTransfer(request, parseOwnershipTransferAck(ack, "transfer-run")!), true);
		assert.equal(parseOwnershipTransferRequest({ ...request, extra: true }, "transfer-run"), null);
		assert.equal(sameOwnershipTransfer(request, parseOwnershipTransferAck({ ...ack, child: { pid: 99, startedAt: 14 } }, "transfer-run")!), false);
	});

	test("strictly binds private completion, cancellation, and acknowledgement fence records", () => {
		const nonce = "a".repeat(64);
		const fence = { version: 1, kind: "completion-fence", runId: "fence-run", nonce, publishedAt: 1 } as const;
		const cancellation = { version: 1, kind: "cancellation-fence", runId: "fence-run", childPid: 12, childStartedAt: 34, claimedAt: 56 } as const;
		const ack = { version: 1, kind: "completion-fence-ack", runId: "fence-run", nonce, acknowledgedAt: 2 } as const;
		assert.deepEqual(parseCompletionFence(fence, "fence-run", nonce), fence);
		assert.deepEqual(parseCompletionFenceAck(ack, "fence-run", nonce), ack);
		assert.deepEqual(parseCancellationFence(cancellation, "fence-run"), cancellation);
		assert.equal(parseCompletionFence({ ...fence, nonce: "b".repeat(64) }, "fence-run", nonce), null);
		for (const malformed of [
			{ ...cancellation, extra: true }, { ...cancellation, childPid: 0 }, { ...cancellation, childStartedAt: 0 }, { ...cancellation, childStartedAt: 1.5 },
			{ ...cancellation, claimedAt: 0 }, { ...cancellation, claimedAt: 1.5 }, { ...cancellation, runId: "other" },
		]) assert.equal(parseCancellationFence(malformed, "fence-run"), null);
		assert.equal(parseCompletionFenceAck({ ...ack, extra: true }, "fence-run", nonce), null);
		assert.equal(parseCompletionFenceAck({ ...ack, acknowledgedAt: 0 }, "fence-run", nonce), null);
	});

	test("strictly parses public detached ownership records", () => {
		const record = {
			contract: "pi-subagent.detached-ownership" as const, version: 1 as const, runId: "detached-run", owner: "user" as const,
			detachedAt: 1, allocation: { algorithm: "sha256" as const, digest: "a".repeat(64) },
		};
		assert.deepEqual(parseDetachedOwnershipRecord(record, "detached-run"), record);
		for (const malformed of [
			{ ...record, unexpected: true }, { ...record, allocation: { ...record.allocation, digest: "A".repeat(64) } },
			{ ...record, detachedAt: 0 }, { ...record, detachedAt: 1.5 },
			{ ...record, runId: "../unsafe" }, { ...record, allocation: { algorithm: "sha1", digest: record.allocation.digest } },
		]) assert.equal(parseDetachedOwnershipRecord(malformed, "detached-run"), null);
	});

	test("publishes a package-included detached ownership schema with strict representative shape", async () => {
		const schema = JSON.parse(await fs.promises.readFile(path.join(process.cwd(), "pi-subagent.detached-ownership.schema.json"), "utf8"));
		assert.equal(schema.additionalProperties, false);
		assert.deepEqual(schema.required, ["contract", "version", "runId", "owner", "detachedAt", "allocation"]);
		assert.equal(schema.properties.runId.pattern, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");
		assert.equal(schema.properties.detachedAt.maximum, Number.MAX_SAFE_INTEGER);
		assert.equal(schema.properties.allocation.additionalProperties, false);
		assert.equal(schema.properties.allocation.properties.digest.pattern, "^[0-9a-f]{64}$");
	});

	test("validates cmux and tmux launch records", () => {
		const common = {
			version: RUN_PROTOCOL_VERSION,
			runId: "run",
			parentSessionId: "parent",
			ownership: "parent-owned",
			childSessionFile: "/tmp/run/session.jsonl",
			createdAt: 1,
		};
		assert.equal(parseLaunchRecord({
			...common,
			terminalMode: "cmux-pane",
			cmuxWorkspaceId: "workspace",
			cmuxSurfaceId: "surface",
		}, "run")?.terminalMode, "cmux-pane");
		assert.equal(parseLaunchRecord({
			...common,
			terminalMode: "tmux-pane",
			tmuxPaneId: "%12",
			tmuxSocketPath: "/tmp/tmux/default",
			tmuxServerPid: 123,
			tmuxPanePid: 456,
		}, "run")?.terminalMode, "tmux-pane");
		assert.equal(parseLaunchRecord({ ...common, terminalMode: "tmux-pane", tmuxPaneId: "bad" }, "run"), null);
	});

	test("publishes V2 authority no-replace and rejects refs, unknown fields, and cross-run paths", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "v2" });
		const intent = {
			version: 2, runId: "v2", parentSessionId: "parent", parentPid: process.pid, parentStartedAt: 1, terminalMode: "cmux-pane",
			source: { workspaceId: "123e4567-e89b-12d3-a456-426614174000", sourceSurfaceId: "123e4567-e89b-12d3-a456-426614174001" },
			childSessionFile: paths.childSessionPath, createdAt: 1,
			brokerNonce: "a".repeat(43), runtimePath: process.execPath, runtimeInterpreterPath: process.execPath, backendPath: process.execPath, brokerEntrypoint: process.execPath,
		};
		assert.equal(parseLaunchIntentV2(intent, "v2", paths.runDir)?.terminalMode, "cmux-pane");
		assert.equal(parseLaunchIntentV2({ ...intent, parentPid: undefined }, "v2", paths.runDir), null);
		assert.equal(parseLaunchIntentV2({ ...intent, source: { workspaceId: "workspace:1", sourceSurfaceId: intent.source.sourceSurfaceId } }, "v2", paths.runDir), null);
		assert.equal(parseLaunchIntentV2({ ...intent, unexpected: true }, "v2", paths.runDir), null);
		assert.equal(await publishImmutableJson(paths.launchIntentPath, intent), "published");
		assert.equal(await publishImmutableJson(paths.launchIntentPath, { ...intent, createdAt: 2 }), "exists");
		assert.deepEqual(await readBrokerJson(paths.launchIntentPath), intent);
		assert.deepEqual(await readBrokerArtifact(paths.allocationPath), { outcome: "missing" });
		await fs.promises.writeFile(paths.allocationPath, "{bad}\n", { mode: 0o600 });
		assert.deepEqual(await readBrokerArtifact(paths.allocationPath), { outcome: "invalid" });
		assert.equal(parseDecisionV2({ version: 2, runId: "v2", kind: "commit", decidedAt: 1, allocationPath: paths.allocationPath, launchPath: paths.launchPath }, "v2", paths.runDir)?.kind, "commit");
		assert.equal(parseAllocationRecordV2({ version: 2, runId: "v2", terminalMode: "tmux-pane", target: { paneId: "%01", serverPid: 1, panePid: 2 }, allocatedAt: 1 }, "v2"), null);
		const deliveryUnknown = { version: 2 as const, runId: "v2", terminalMode: "herdr-pane" as const, allocationPath: paths.allocationPath, recordedAt: 1 };
		assert.deepEqual(parseLaunchDeliveryUnknownV2(deliveryUnknown, "v2", paths.runDir), deliveryUnknown);
		assert.equal(parseLaunchDeliveryUnknownV2({ ...deliveryUnknown, allocationPath: paths.launchPath }, "v2", paths.runDir), null);
		for (const protocol of [19, 20, 22] as const) {
			const gate = { version: 2 as const, runId: "v2", terminalMode: "herdr-pane" as const, protocol, launchPath: paths.launchPath, publishedAt: 1 };
			assert.deepEqual(parseLaunchGateV2(gate, "v2", paths.runDir), gate);
		}
		assert.equal(parseLaunchGateV2({ version: 2, runId: "v2", terminalMode: "herdr-pane", protocol: 18, launchPath: paths.launchPath, publishedAt: 1 }, "v2", paths.runDir), null);
	});

	test("binds allocation source authority to its immutable intent", () => {
		const cmuxIntent = {
			version: 2 as const, runId: "r", parentSessionId: "p", parentPid: 1, parentStartedAt: 1, terminalMode: "cmux-pane" as const,
			source: { workspaceId: "123e4567-e89b-12d3-a456-426614174000", sourceSurfaceId: "123e4567-e89b-12d3-a456-426614174001" },
			childSessionFile: "/tmp/r/child-session.jsonl", createdAt: 1, brokerNonce: "a".repeat(43), runtimePath: "/usr/bin/node", runtimeInterpreterPath: "/usr/bin/node", backendPath: "/usr/bin/cmux", brokerEntrypoint: "/usr/bin/broker",
		};
		const cmuxAllocation = { version: 2 as const, runId: "r", terminalMode: "cmux-pane" as const, target: { workspaceId: cmuxIntent.source.workspaceId, surfaceId: "123e4567-e89b-12d3-a456-426614174002", paneId: "123e4567-e89b-12d3-a456-426614174003" }, allocatedAt: 1 };
		assert.equal(hasAllocationIntentSourceBinding(cmuxIntent, cmuxAllocation), true);
		assert.equal(hasAllocationIntentSourceBinding(cmuxIntent, { ...cmuxAllocation, target: { ...cmuxAllocation.target, workspaceId: cmuxIntent.source.workspaceId.toUpperCase() } }), true);
		assert.equal(hasAllocationIntentSourceBinding(cmuxIntent, { ...cmuxAllocation, target: { ...cmuxAllocation.target, workspaceId: "123e4567-e89b-12d3-a456-426614174099" } }), false);
		assert.equal(hasAllocationIntentSourceBinding(cmuxIntent, { ...cmuxAllocation, target: { ...cmuxAllocation.target, surfaceId: cmuxIntent.source.sourceSurfaceId.toUpperCase() } }), false);
		const generation = tmuxGeneration("/tmp/tmux");
		const tmuxIntent = { ...cmuxIntent, terminalMode: "tmux-pane" as const, source: { socketPath: "/tmp/tmux", sourcePaneId: "%1", sourcePanePid: 2, serverPid: 3, generation } };
		const tmuxAllocation = { version: 2 as const, runId: "r", terminalMode: "tmux-pane" as const, target: { socketPath: "/tmp/tmux", serverPid: 3, paneId: "%2", panePid: 4, generation }, allocatedAt: 1 };
		assert.equal(hasAllocationIntentSourceBinding(tmuxIntent, tmuxAllocation), true);
		assert.equal(hasAllocationIntentSourceBinding(tmuxIntent, { ...tmuxAllocation, target: { ...tmuxAllocation.target, paneId: tmuxIntent.source.sourcePaneId, panePid: tmuxIntent.source.sourcePanePid } }), false);
		assert.equal(hasAllocationIntentSourceBinding(tmuxIntent, { ...tmuxAllocation, target: { ...tmuxAllocation.target, paneId: tmuxIntent.source.sourcePaneId, panePid: 99 } }), false);
		assert.equal(hasAllocationIntentSourceBinding(tmuxIntent, { ...tmuxAllocation, target: { ...tmuxAllocation.target, serverPid: 5 } }), false);
		const { generation: _sourceGeneration, ...legacySource } = tmuxIntent.source;
		const { generation: _targetGeneration, ...legacyTarget } = tmuxAllocation.target;
		const legacyIntent = parseLaunchIntentV2({ ...tmuxIntent, source: legacySource }, "r");
		const legacyAllocation = parseAllocationRecordV2({ ...tmuxAllocation, target: legacyTarget }, "r");
		assert.ok(legacyIntent && legacyAllocation, "generation-less V2 records remain parser-compatible diagnostics");
		assert.equal(hasAllocationIntentSourceBinding(legacyIntent, legacyAllocation), false);
		const herdrIntent = { ...cmuxIntent, terminalMode: "herdr-pane" as const, source: { socketPath: "/tmp/herdr.sock", workspaceId: "workspace", tabId: "tab", sourcePaneId: "source", sourceTerminalId: "source-terminal", protocol: 20 as const, generation: { socketDev: "1", socketIno: "2" } }, backendPath: "/usr/bin/bun" };
		const herdrAllocation = { version: 2 as const, runId: "r", terminalMode: "herdr-pane" as const, target: { socketPath: "/tmp/herdr.sock", workspaceId: "workspace", tabId: "tab", paneId: "child", terminalId: "terminal", protocol: 20 as const, generation: { socketDev: "1", socketIno: "2" } }, allocatedAt: 1 };
		for (const protocol of [19, 20, 22] as const) {
			const intent = { ...herdrIntent, source: { ...herdrIntent.source, protocol } };
			const allocation = { ...herdrAllocation, target: { ...herdrAllocation.target, protocol } };
			assert.deepEqual(parseLaunchIntentV2(intent, "r"), intent);
			assert.deepEqual(parseAllocationRecordV2(allocation, "r"), allocation);
			assert.equal(hasAllocationIntentSourceBinding(intent, allocation), true);
		}
		assert.equal(parseLaunchIntentV2({ ...herdrIntent, source: { ...herdrIntent.source, sourceTerminalId: undefined } }, "r"), null);
		assert.equal(parseLaunchIntentV2({ ...herdrIntent, source: { ...herdrIntent.source, protocol: 21 } }, "r"), null);
		assert.deepEqual(parseAllocationRecordV2(herdrAllocation, "r"), herdrAllocation);
		assert.equal(hasAllocationIntentSourceBinding(herdrIntent, herdrAllocation), true);
		assert.equal(hasAllocationIntentSourceBinding(herdrIntent, { ...herdrAllocation, target: { ...herdrAllocation.target, paneId: herdrIntent.source.sourcePaneId } }), false, "a source pane alias is never allocation authority");
		assert.equal(hasAllocationIntentSourceBinding(herdrIntent, { ...herdrAllocation, target: { ...herdrAllocation.target, terminalId: "source-terminal" } }), false);
		assert.equal(hasAllocationIntentSourceBinding(herdrIntent, { ...herdrAllocation, target: { ...herdrAllocation.target, protocol: 19 } }), false);
		assert.equal(parseAllocationRecordV2({ ...herdrAllocation, target: { ...herdrAllocation.target, terminalId: "bad\nterminal" } }, "r"), null);
	});

	test("strictly parses every layout-aware V2 placement and preserves exact legacy split records", () => {
		const cmuxSource = { workspaceId: "123e4567-e89b-12d3-a456-426614174000", sourceSurfaceId: "123e4567-e89b-12d3-a456-426614174001" };
		const cmuxBase = {
			version: 2, runId: "layout", parentSessionId: "p", parentPid: 1, parentStartedAt: 1, terminalMode: "cmux-pane",
			source: cmuxSource, childSessionFile: "/tmp/layout/child-session.jsonl", createdAt: 1, brokerNonce: "a".repeat(43),
			runtimePath: "/usr/bin/node", runtimeInterpreterPath: "/usr/bin/node", backendPath: "/usr/bin/cmux", brokerEntrypoint: "/usr/bin/broker",
		};
		const cmuxTarget = { workspaceId: cmuxSource.workspaceId, surfaceId: "123e4567-e89b-12d3-a456-426614174002", paneId: "123e4567-e89b-12d3-a456-426614174003" };
		const cmuxAllocation = (layout: "auto" | "split", placement: "cmux-split" | "cmux-new-surface") => ({
			version: 2, runId: "layout", terminalMode: "cmux-pane", layout, placement,
			container: { kind: "cmux-pane", workspaceId: cmuxTarget.workspaceId, paneId: cmuxTarget.paneId }, target: cmuxTarget, allocatedAt: 1,
		});
		const tmuxSource = { socketPath: "/tmp/tmux.sock", sourcePaneId: "%1", sourcePanePid: 2, serverPid: 3, generation: tmuxGeneration("/tmp/tmux.sock") };
		const tmuxBase = {
			...cmuxBase, terminalMode: "tmux-pane", source: tmuxSource, backendPath: "/usr/bin/tmux",
		};
		const tmuxTarget = { socketPath: tmuxSource.socketPath, serverPid: tmuxSource.serverPid, paneId: "%2", panePid: 4, generation: tmuxSource.generation };
		const tmuxAllocation = (placement: "tmux-split" | "tmux-new-window", sessionId = "$1", windowId = placement === "tmux-split" ? "@1" : "@2") => ({
			version: 2, runId: "layout", terminalMode: "tmux-pane", layout: placement === "tmux-split" ? "split" : "auto", placement,
			container: { kind: "tmux-window", socketPath: tmuxSource.socketPath, serverPid: tmuxSource.serverPid, sessionId, windowId, paneId: tmuxTarget.paneId, panePid: tmuxTarget.panePid, generation: tmuxSource.generation }, target: tmuxTarget, allocatedAt: 1,
		});
		const herdrSource = { socketPath: "/tmp/herdr.sock", workspaceId: "herdr-workspace", tabId: "parent-tab", sourcePaneId: "source-pane", sourceTerminalId: "source-terminal", protocol: 20 as const, generation: { socketDev: "1", socketIno: "2" } };
		const herdrBase = { ...cmuxBase, terminalMode: "herdr-pane", source: herdrSource, backendPath: "/usr/bin/herdr", workingDirectory: "/tmp/layout-workspace" };
		const herdrTarget = { socketPath: herdrSource.socketPath, workspaceId: herdrSource.workspaceId, tabId: "child-tab", paneId: "child-pane", terminalId: "child-terminal", protocol: 20 as const, generation: herdrSource.generation };
		const herdrAllocation = (layout: "auto" | "split", placement: "herdr-new-tab" | "herdr-split", tabId = placement === "herdr-new-tab" ? herdrTarget.tabId : herdrSource.tabId) => ({
			version: 2, runId: "layout", terminalMode: "herdr-pane", layout, placement,
			container: { kind: "herdr-tab", workspaceId: herdrSource.workspaceId, tabId }, target: { ...herdrTarget, tabId }, allocatedAt: 1,
		});
		const valid = [
			[{ ...cmuxBase, layout: "auto", placement: "cmux-split", container: { kind: "cmux-source", ...cmuxSource } }, cmuxAllocation("auto", "cmux-split")],
			[{ ...cmuxBase, layout: "split", placement: "cmux-split", container: { kind: "cmux-source", ...cmuxSource } }, cmuxAllocation("split", "cmux-split")],
			[{ ...cmuxBase, layout: "auto", placement: "cmux-new-surface", container: { kind: "cmux-pane", workspaceId: cmuxSource.workspaceId, paneId: cmuxTarget.paneId } }, cmuxAllocation("auto", "cmux-new-surface")],
			[{ ...cmuxBase, layout: "auto", placement: "cmux-new-surface", container: { kind: "cmux-source-pane", ...cmuxSource, paneId: cmuxTarget.paneId } }, cmuxAllocation("auto", "cmux-new-surface")],
			[{ ...tmuxBase, layout: "split", placement: "tmux-split", container: { kind: "tmux-source-pane", socketPath: tmuxSource.socketPath, serverPid: tmuxSource.serverPid, sessionId: "$1", windowId: "@1", paneId: tmuxSource.sourcePaneId, panePid: tmuxSource.sourcePanePid, generation: tmuxSource.generation } }, tmuxAllocation("tmux-split")],
			[{ ...tmuxBase, layout: "auto", placement: "tmux-new-window", windowLabel: buildTmuxWindowLabel("agent", "layout"), container: { kind: "tmux-session", socketPath: tmuxSource.socketPath, serverPid: tmuxSource.serverPid, sessionId: "$1", sourceWindowId: "@1", generation: tmuxSource.generation } }, tmuxAllocation("tmux-new-window")],
			[{ ...herdrBase, layout: "split", placement: "herdr-split", container: { kind: "herdr-source", workspaceId: herdrSource.workspaceId, tabId: herdrSource.tabId, paneId: herdrSource.sourcePaneId, terminalId: herdrSource.sourceTerminalId } }, herdrAllocation("split", "herdr-split")],
			[{ ...herdrBase, layout: "auto", placement: "herdr-new-tab", tabLabel: "pi-subagent:layout:agent", container: { kind: "herdr-workspace", workspaceId: herdrSource.workspaceId } }, herdrAllocation("auto", "herdr-new-tab")],
		] as const;
		for (const [intentRecord, allocationRecord] of valid) {
			const intent = parseLaunchIntentV2(intentRecord, "layout");
			const allocation = parseAllocationRecordV2(allocationRecord, "layout");
			assert.ok(intent, JSON.stringify(intentRecord));
			assert.ok(allocation, JSON.stringify(allocationRecord));
			assert.equal(hasAllocationIntentSourceBinding(intent, allocation), true);
		}

		const strictWindowIntent = valid[5][0];
		assert.equal(parseLaunchIntentV2({ ...strictWindowIntent, windowLabel: undefined }, "layout"), null);
		assert.equal(parseLaunchIntentV2({ ...strictWindowIntent, windowLabel: "subagent:agent:other" }, "layout"), null);
		assert.equal(parseLaunchIntentV2({ ...valid[4][0], windowLabel: buildTmuxWindowLabel("agent", "layout") }, "layout"), null);
		assert.equal(parseLaunchIntentV2({ ...valid[0][0], windowLabel: buildTmuxWindowLabel("agent", "layout") }, "layout"), null);
		const { windowLabel: _legacyLabel, ...legacyWindowIntent } = strictWindowIntent;
		assert.ok(parseLaunchIntentV2(legacyWindowIntent, "layout", undefined, { allowLegacyTmuxWindowLabel: true }));

		const legacyIntent = { ...cmuxBase };
		const legacyAllocation = { version: 2, runId: "layout", terminalMode: "cmux-pane", target: cmuxTarget, allocatedAt: 1 };
		assert.deepEqual(parseLaunchIntentV2(legacyIntent, "layout"), legacyIntent);
		assert.deepEqual(parseAllocationRecordV2(legacyAllocation, "layout"), legacyAllocation);
		assert.equal(hasAllocationIntentSourceBinding(parseLaunchIntentV2(legacyIntent, "layout"), parseAllocationRecordV2(legacyAllocation, "layout")), true);
	});

	test("rejects partial, mixed, malformed, and invalid layout V2 authority", () => {
		const base = {
			version: 2, runId: "layout-invalid", parentSessionId: "p", parentPid: 1, parentStartedAt: 1, terminalMode: "cmux-pane",
			source: { workspaceId: "123e4567-e89b-12d3-a456-426614174000", sourceSurfaceId: "123e4567-e89b-12d3-a456-426614174001" },
			childSessionFile: "/tmp/layout-invalid/child-session.jsonl", createdAt: 1, brokerNonce: "a".repeat(43), runtimePath: "/usr/bin/node", runtimeInterpreterPath: "/usr/bin/node", backendPath: "/usr/bin/cmux", brokerEntrypoint: "/usr/bin/broker",
			layout: "auto", placement: "cmux-split", container: { kind: "cmux-source", workspaceId: "123e4567-e89b-12d3-a456-426614174000", sourceSurfaceId: "123e4567-e89b-12d3-a456-426614174001" },
		};
		for (const key of ["layout", "placement", "container"] as const) {
			const { [key]: _missing, ...partial } = base;
			assert.equal(parseLaunchIntentV2(partial, "layout-invalid"), null);
		}
		assert.equal(parseLaunchIntentV2({ ...base, unexpected: true }, "layout-invalid"), null);
		assert.equal(parseLaunchIntentV2({ ...base, container: { ...base.container, sourceSurfaceId_ref: base.container.sourceSurfaceId } }, "layout-invalid"), null);
		assert.equal(parseLaunchIntentV2({ ...base, container: { kind: "cmux-source", workspaceId: base.source.workspaceId } }, "layout-invalid"), null);
		assert.equal(parseLaunchIntentV2({ ...base, container: { kind: "cmux-pane", workspaceId: base.source.workspaceId, paneId: "123e4567-e89b-12d3-a456-426614174003" } }, "layout-invalid"), null);
		assert.equal(parseLaunchIntentV2({ ...base, layout: "split", placement: "cmux-new-surface", container: { kind: "cmux-pane", workspaceId: base.source.workspaceId, paneId: "123e4567-e89b-12d3-a456-426614174003" } }, "layout-invalid"), null);
		assert.equal(parseLaunchIntentV2({ ...base, placement: "tmux-new-window", container: { kind: "tmux-session", socketPath: "/tmp/tmux", serverPid: 1, sessionId: "$1" } }, "layout-invalid"), null);
		assert.equal(parseLaunchIntentV2({ ...base, container: { ...base.container, workspaceId: "not-a-uuid" } }, "layout-invalid"), null);

		const allocation = {
			version: 2, runId: "layout-invalid", terminalMode: "tmux-pane", layout: "auto", placement: "tmux-new-window",
			container: { kind: "tmux-window", socketPath: "/tmp/tmux", serverPid: 3, sessionId: "$1", windowId: "@2", paneId: "%2", panePid: 4 },
			target: { socketPath: "/tmp/tmux", serverPid: 3, paneId: "%2", panePid: 4 }, allocatedAt: 1,
		};
		for (const key of ["layout", "placement", "container"] as const) {
			const { [key]: _missing, ...partial } = allocation;
			assert.equal(parseAllocationRecordV2(partial, "layout-invalid"), null);
		}
		assert.equal(parseAllocationRecordV2({ ...allocation, extra: true }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, windowId_ref: "@2" } }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, container: { kind: "tmux-window", socketPath: "/tmp/tmux", serverPid: 3, sessionId: "$1" } }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, panePid: 5 } }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, layout: "split" }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, target: { ...allocation.target, paneId: "%01" } }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, sessionId: "$01" } }, "layout-invalid"), null);
		assert.equal(parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, serverPid: 0 } }, "layout-invalid"), null);
	});

	test("binds layout V2 containers to exact source and allocated targets", () => {
		const generation = tmuxGeneration("/tmp/tmux");
		const intent = {
			version: 2, runId: "binding", parentSessionId: "p", parentPid: 1, parentStartedAt: 1, terminalMode: "tmux-pane",
			source: { socketPath: "/tmp/tmux", sourcePaneId: "%1", sourcePanePid: 2, serverPid: 3, generation }, childSessionFile: "/tmp/binding/child-session.jsonl", createdAt: 1, brokerNonce: "a".repeat(43), runtimePath: "/usr/bin/node", runtimeInterpreterPath: "/usr/bin/node", backendPath: "/usr/bin/tmux", brokerEntrypoint: "/usr/bin/broker",
			layout: "auto", placement: "tmux-new-window", windowLabel: buildTmuxWindowLabel("agent", "binding"), container: { kind: "tmux-session", socketPath: "/tmp/tmux", serverPid: 3, sessionId: "$1", sourceWindowId: "@1", generation },
		};
		const allocation = {
			version: 2, runId: "binding", terminalMode: "tmux-pane", layout: "auto", placement: "tmux-new-window",
			container: { kind: "tmux-window", socketPath: "/tmp/tmux", serverPid: 3, sessionId: "$1", windowId: "@2", paneId: "%2", panePid: 4, generation }, target: { socketPath: "/tmp/tmux", serverPid: 3, paneId: "%2", panePid: 4, generation }, allocatedAt: 1,
		};
		const parsedIntent = parseLaunchIntentV2(intent, "binding");
		const parsedAllocation = parseAllocationRecordV2(allocation, "binding");
		assert.equal(hasAllocationIntentSourceBinding(parsedIntent, parsedAllocation), true);
		assert.equal(hasAllocationIntentSourceBinding(parsedIntent, parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, windowId: "@1" } }, "binding")), false);
		assert.equal(hasAllocationIntentSourceBinding(parsedIntent, parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, sessionId: "$2" } }, "binding")), false);
		assert.equal(hasAllocationIntentSourceBinding(parsedIntent, parseAllocationRecordV2({ ...allocation, container: { ...allocation.container, panePid: 5 } }, "binding")), false);
		assert.equal(hasAllocationIntentSourceBinding(parsedIntent, parseAllocationRecordV2({ ...allocation, target: { ...allocation.target, paneId: "%1", panePid: 2 } }, "binding")), false);
		const legacyAllocation = { version: 2, runId: "binding", terminalMode: "tmux-pane", target: allocation.target, allocatedAt: 1 };
		assert.equal(hasAllocationIntentSourceBinding(parsedIntent, parseAllocationRecordV2(legacyAllocation, "binding")), false);
		const { layout: _layout, placement: _placement, container: _container, ...legacyIntent } = intent;
		assert.equal(hasAllocationIntentSourceBinding(parseLaunchIntentV2(legacyIntent, "binding"), parsedAllocation), false);

		const cmuxIntent = {
			...intent, terminalMode: "cmux-pane", source: { workspaceId: "123e4567-e89b-12d3-a456-426614174000", sourceSurfaceId: "123e4567-e89b-12d3-a456-426614174001" }, backendPath: "/usr/bin/cmux",
			layout: "auto", placement: "cmux-new-surface", container: { kind: "cmux-pane", workspaceId: "123e4567-e89b-12d3-a456-426614174000", paneId: "123e4567-e89b-12d3-a456-426614174003" },
		};
		const cmuxAllocation = {
			version: 2, runId: "binding", terminalMode: "cmux-pane", layout: "auto", placement: "cmux-new-surface",
			container: { kind: "cmux-pane", workspaceId: "123e4567-e89b-12d3-a456-426614174000", paneId: "123e4567-e89b-12d3-a456-426614174003" },
			target: { workspaceId: "123e4567-e89b-12d3-a456-426614174000", surfaceId: "123e4567-e89b-12d3-a456-426614174001", paneId: "123e4567-e89b-12d3-a456-426614174003" }, allocatedAt: 1,
		};
		assert.equal(hasAllocationIntentSourceBinding(parseLaunchIntentV2(cmuxIntent, "binding"), parseAllocationRecordV2(cmuxAllocation, "binding")), false);
	});

	test("enforces V2 allocation, commit, launch, and gate dependency matrix", () => {
		const allocation = { version: 2 as const, runId: "r", terminalMode: "tmux-pane" as const, target: { paneId: "%1", serverPid: 1, panePid: 2 }, allocatedAt: 1 };
		const commit = { version: 2 as const, runId: "r", kind: "commit" as const, decidedAt: 1, allocationPath: "/tmp/r/allocation.json", launchPath: "/tmp/r/launch.json" };
		const cancel = { version: 2 as const, runId: "r", kind: "cancel" as const, decidedAt: 1, reason: "parent-abort" as const };
		const launch = { version: 2 as const, runId: "r", terminalMode: "tmux-pane" as const, allocationPath: "/tmp/r/allocation.json", childSessionFile: "/tmp/r/child-session.jsonl", committedAt: 1, ownership: "parent-owned" as const };
		const gate = { version: 2 as const, runId: "r", terminalMode: "tmux-pane" as const, launchPath: "/tmp/r/launch.json", publishedAt: 1 };
		for (const [state, valid] of [
			[{ allocation: null, decision: commit, launch: null, gate: null }, false],
			[{ allocation, decision: null, launch, gate: null }, false],
			[{ allocation, decision: commit, launch, gate: null }, true],
			[{ allocation, decision: commit, launch, gate }, true],
			[{ allocation, decision: cancel, launch: null, gate: null }, true],
			[{ allocation, decision: cancel, launch, gate: null }, false],
			[{ allocation, decision: cancel, launch: null, gate }, false],
		] as const) assert.equal(hasValidV2StateDependencies(state), valid);
		const cmuxLaunch = { ...launch, terminalMode: "cmux-pane" as const };
		const cmuxGate = { ...gate, terminalMode: "cmux-pane" as const };
		assert.equal(hasValidV2StateDependencies({ allocation, decision: commit, launch: cmuxLaunch, gate: null }), false);
		assert.equal(hasValidV2StateDependencies({ allocation, decision: commit, launch, gate: cmuxGate }), false);
	});

	test("accepts the first valid V2 completion winner under concurrent publication", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "completion-race" });
		const winners = await Promise.all([
			publishCompletionRecordV2(paths.completionPath, { version: 2, runId: "completion-race", status: "completed", completedAt: 1 }),
			publishCompletionRecordV2(paths.completionPath, { version: 2, runId: "completion-race", status: "orphaned", completedAt: 2, errorCode: "lease-expired" }),
		]);
		assert.equal(winners[0]?.status, winners[1]?.status);
		assert.equal(parseCompletionRecordV2(await readBrokerJson(paths.completionPath), "completion-race")?.status, winners[0]?.status);
		await fs.promises.writeFile(paths.completionPath, "{bad}\n", { mode: 0o600 });
		await assert.rejects(() => publishCompletionRecordV2(paths.completionPath, { version: 2, runId: "completion-race", status: "failed", completedAt: 3, errorCode: "child-error" }));
	});

	test("recognizes only exact V3 boundary capabilities", () => {
		assert.equal(hasV3FailureBoundaryCapability(V3_FAILURE_BOUNDARY_CAPABILITY), true);
		assert.equal(hasV3MetadataTailSuccessBoundaryCapability(V3_METADATA_TAIL_SUCCESS_BOUNDARY_CAPABILITY), true);
		for (const value of [undefined, "", "v2", `${V3_FAILURE_BOUNDARY_CAPABILITY}-extra`]) {
			assert.equal(hasV3FailureBoundaryCapability(value), false);
			assert.equal(hasV3MetadataTailSuccessBoundaryCapability(value), false);
		}
	});

	test("strictly parses and atomically publishes CompletionRecordV3 variants", async () => {
		const success = { version: 3 as const, runId: "v3", producer: "child" as const, status: "completed" as const, completedAt: 1, session: { byteOffset: 42, finalEntryId: "entry-1", digestAlgorithm: "sha256" as const, prefixDigest: "a".repeat(64) } };
		const childFailure = { version: 3 as const, runId: "v3", producer: "child" as const, status: "failed" as const, completedAt: 2, errorCode: "child-error" as const, stopReason: "error" };
		const childFailureWithBoundary = { ...childFailure, session: success.session };
		const observer = { version: 3 as const, runId: "v3", producer: "reaper" as const, status: "orphaned" as const, completedAt: 3, errorCode: "lease-expired" as const, evidenceRefs: ["allocation", "lease", "target-snapshot"] as const };
		const observerWithBoundary = { ...observer, session: success.session };
		const parentAborted = { version: 3 as const, runId: "v3", producer: "parent" as const, status: "aborted" as const, completedAt: 4, errorCode: "parent-aborted" as const, evidenceRefs: ["allocation", "launch", "state"] as const };
		assert.deepEqual(parseCompletionRecordV3(success, "v3"), success);
		// Exact legacy boundary-less V3 shapes remain readable.
		assert.deepEqual(parseCompletionRecordV3(childFailure, "v3"), childFailure);
		assert.deepEqual(parseCompletionRecordV3(observer, "v3"), observer);
		assert.deepEqual(parseCompletionRecordV3(parentAborted, "v3"), parentAborted);
		assert.deepEqual(parseCompletionRecordV3(childFailureWithBoundary, "v3"), childFailureWithBoundary);
		assert.deepEqual(parseCompletionRecordV3(observerWithBoundary, "v3"), observerWithBoundary);
		for (const malformed of [
			{ ...success, extra: true }, { ...success, session: { ...success.session, byteOffset: 0 } },
			{ ...childFailure, errorCode: "provider-text" }, { ...childFailureWithBoundary, session: { ...success.session, unexpected: true } },
			{ ...observerWithBoundary, session: { ...success.session, prefixDigest: "A".repeat(64) } }, { ...observer, evidenceRefs: ["lease", "allocation"] },
			{ ...observer, evidenceRefs: ["lease", "lease"] }, { ...observer, evidenceRefs: ["raw-path"] }, { ...observer, evidenceRefs: [] },
			{ ...success, runId: "../escape" }, { ...success, session: { ...success.session, finalEntryId: "bad\nentry" } },
		]) assert.equal(parseCompletionRecordV3(malformed, "v3"), null);
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-")); tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "v3" });
		assert.deepEqual(await publishCompletionRecordV3(paths.completionPath, success), success);
		assert.deepEqual(parseCompletionAuthority(await readBrokerJson(paths.completionPath), "v3"), success);
	});

	test("rejects malformed completion and lease records", () => {
		assert.equal(parseCompletionRecord({ version: 1, runId: "r", status: "completed", completedAt: 1, childSessionFile: "relative" }, "r"), null);
		assert.equal(parseParentLease({ version: 1, runId: "r", parentPid: 0, parentStartedAt: 1, renewedAt: 1 }, "r"), null);
		assert.equal(parseParentLease({ version: 1, runId: "r", parentPid: 1, parentStartedAt: 1, renewedAt: 20_000 }, "r", 10_000), null);
	});

	test("accepts only known runnable, sleeping, or stopped Linux and Darwin identities", () => {
		const linux = (state: string) => `123 (worker name) ${[state, ...Array.from({ length: 18 }, (_, index) => String(index + 1)), "4242"].join(" ")}`;
		for (const state of ["R", "S", "D", "I", "T", "t"]) {
			assert.deepEqual(parseLinuxProcessIdentity(linux(state)), { startedAt: 4242, isZombie: false });
		}
		for (const state of ["Z", "X", "x", "W", "?", "RR"]) assert.equal(parseLinuxProcessIdentity(linux(state)), null);
		assert.equal(parseLinuxProcessIdentity("123 (worker) S 1"), null);
		assert.equal(parseLinuxProcessIdentity(linux("S").replace("4242", "42.42")), null);

		const darwinStartedAt = Date.parse("Mon Jan 02 03:04:05 2006 UTC");
		for (const stat of ["R", "Ss+", "D", "I", "T", "U<"]) {
			assert.deepEqual(parseDarwinProcessIdentity(`${stat}   Mon Jan 02 03:04:05 2006`), { startedAt: darwinStartedAt, isZombie: false });
		}
		for (const stat of ["Z+", "X", "x", "W", "?", "S!"]) assert.equal(parseDarwinProcessIdentity(`${stat}   Mon Jan 02 03:04:05 2006`), null);
		assert.equal(parseDarwinProcessIdentity("Ss Mon Jan 02 03:04 2006"), null);
		assert.equal(parseDarwinProcessIdentity("not-a-process"), null);
		assert.equal(isMatchingLiveProcessIdentity({ startedAt: 4242, isZombie: true }, 4242), false);
		assert.equal(isMatchingLiveProcessIdentity({ startedAt: 4242, isZombie: false }, 4242), true);
		assert.equal(isMatchingLiveProcessIdentity({ startedAt: 4242, isZombie: false }, 4243), false);
	});

	test("rejects future-forged or dead parent lease authority", () => {
		const lease = { version: 1 as const, runId: "r", parentPid: 42, parentStartedAt: 7, renewedAt: 20_000 };
		assert.equal(isParentLeaseStale(lease, 10_000, 12_000), true);
		assert.equal(isUsableParentLease({ lease: { ...lease, renewedAt: 10_000 }, now: 10_000, isProcessIdentityAlive: () => false }), false);
		assert.equal(isUsableParentLease({ lease: { ...lease, renewedAt: 10_000 }, now: 10_000, parentPid: 43, parentStartedAt: 7, isProcessIdentityAlive: () => true }), false);
	});

	test("renews a parent lease and detects staleness", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "run-lease" });
		let now = 10_000;
		const writer = startParentLeaseWriter({
			filePath: paths.parentLeasePath,
			runId: "run-lease",
			intervalMs: 60_000,
			parentPid: 42,
			parentStartedAt: 500,
			now: () => now,
		});
		await writer.renew();
		writer.stop();

		const lease = parseParentLease(await readJsonFile(paths.parentLeasePath), "run-lease");
		assert.ok(lease);
		assert.equal(lease.parentStartedAt, 500);
		assert.equal(isParentLeaseStale(lease, 21_999, 12_000), false);
		assert.equal(isParentLeaseStale(lease, 22_001, 12_000), true);
	});

	test("bounds slow lease writes to one in-flight and one latest pending renewal", async () => {
		let resolveFirst!: () => void;
		let resolveSecond!: () => void;
		let writes = 0;
		let active = 0;
		let maxActive = 0;
		const writer = startParentLeaseWriter({
			filePath: "/test/lease", runId: "slow-lease", intervalMs: 2, parentPid: 42, parentStartedAt: 7,
			write: async () => {
				writes += 1; active += 1; maxActive = Math.max(maxActive, active);
				if (writes === 1) await new Promise<void>((resolve) => { resolveFirst = resolve; });
				if (writes === 2) await new Promise<void>((resolve) => { resolveSecond = resolve; });
				active -= 1;
			},
		});
		const initial = writer.renew();
		await new Promise((resolve) => setTimeout(resolve, 12));
		assert.equal(writes, 1);
		assert.equal(maxActive, 1);
		resolveFirst();
		await initial;
		while (writes < 2) await new Promise((resolve) => setTimeout(resolve, 1));
		const stop = writer.stopAndDrain();
		resolveSecond();
		await stop;
		assert.equal(writes, 2);
	});

	test("uses absolute monotonic due slots without replaying missed ticks", async () => {
		let monotonic = 0;
		const timers: Array<{ callback: () => void; delay: number }> = [];
		const writer = startParentLeaseWriter({
			filePath: "/test/lease", runId: "absolute-lease", intervalMs: 10, parentPid: 42, parentStartedAt: 7,
			monotonicNow: () => monotonic,
			setTimer: (callback, delay) => { timers.push({ callback, delay }); return {} as NodeJS.Timeout; },
			clearTimer: () => undefined,
			write: async () => undefined,
		});
		const firstTimer = timers.shift()!;
		assert.equal(firstTimer.delay, 10);
		monotonic = 10;
		firstTimer.callback();
		const secondTimer = timers.shift()!;
		assert.equal(secondTimer.delay, 10);
		monotonic = 35;
		secondTimer.callback();
		// The missed 20ms and 30ms slots are not replayed; the next absolute
		// grid slot is 40ms, rather than 45ms from the delayed callback.
		assert.equal(timers.shift()!.delay, 5);
		await writer.stopAndDrain();
	});

	test("stopAndDrain waits for an atomic write and prevents post-stop renewals", async () => {
		let resolveWrite!: () => void;
		let writes = 0;
		const writer = startParentLeaseWriter({
			filePath: "/test/lease", runId: "drain-lease", intervalMs: 2, parentPid: 42, parentStartedAt: 7,
			write: async () => { writes += 1; await new Promise<void>((resolve) => { resolveWrite = resolve; }); },
		});
		void writer.renew();
		await new Promise((resolve) => setTimeout(resolve, 1));
		let drained = false;
		const stop = writer.stopAndDrain().then(() => { drained = true; });
		await new Promise((resolve) => setTimeout(resolve, 3));
		assert.equal(drained, false);
		resolveWrite();
		await stop;
		await new Promise((resolve) => setTimeout(resolve, 5));
		assert.equal(writes, 1);
	});

	test("schedules an expired absolute artifact-cleanup deadline immediately", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const paths = await prepareRunArtifactPaths({ rootDir: root, runId: "deadline-expired" });
		assert.equal(scheduleRunArtifactCleanup(paths.runDir, 60 * 60, Date.now() - 1), true);
		for (let attempt = 0; attempt < 100 && fs.existsSync(paths.runDir); attempt += 1) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.equal(fs.existsSync(paths.runDir), false);
	});

	test("removes only the selected run directory", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-"));
		tempDirs.push(root);
		const first = await prepareRunArtifactPaths({ rootDir: root, runId: "first" });
		const second = await prepareRunArtifactPaths({ rootDir: root, runId: "second" });
		await removeRunArtifacts(first);
		assert.equal(fs.existsSync(first.runDir), false);
		assert.equal(fs.existsSync(second.runDir), true);
		await removeRunArtifacts(second);
		assert.equal(fs.existsSync(root), true);
	});

	test("surfaces bounded artifact-cleanup capacity rejection without evicting retained work", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-subagent-protocol-capacity-"));
		tempDirs.push(root);
		const deadline = Date.now() + 1_000_000_000;
		for (let index = 0; index < 10_000; index += 1) {
			assert.equal(scheduleRunArtifactCleanup(path.join(root, `retained-${index}`), 0, deadline), true);
		}
		assert.equal(scheduleRunArtifactCleanup(path.join(root, "capacity-rejected"), 0, deadline), false);
	});
});
