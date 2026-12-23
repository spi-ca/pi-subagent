// herdr-core 0.1.23 OpenRPC: generation 1, newline-delimited JSON-RPC 2.0.
// Shared by the parent and standalone broker. No CLI or frontend is involved.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";

const MAX_LINE = 256 * 1024;
const own = (value, key) => Object.hasOwn(value, key);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const decimal = (value) => typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value);
const address = (value) => typeof value === "string" && /^t[1-9a-z][0-9a-z]{0,12}$/.test(value);
const coreId = (value) => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const socketName = (value) => typeof value === "string" && path.isAbsolute(value) && path.normalize(value) === value
  && !/[\x00-\x1f\x7f]/.test(value);
const identityKeys = ["socketPath", "socketDev", "socketIno", "coreId", "terminalId", "createdMs", "rootPid", "rootStartedAt"];

function isCoreIdentity(value, keys) {
  return object(value) && Object.keys(value).length === keys.length && keys.every((key) => own(value, key))
    && socketName(value.socketPath) && decimal(value.socketDev) && decimal(value.socketIno) && coreId(value.coreId)
    && address(value.terminalId) && positive(value.createdMs) && positive(value.rootPid) && positive(value.rootStartedAt);
}
export function isHerdrCoreSource(value) { return isCoreIdentity(value, identityKeys); }
export function isHerdrCoreTarget(value) {
  return isCoreIdentity(value, [...identityKeys, "parentTerminalId"])
    && address(value.parentTerminalId) && value.parentTerminalId !== value.terminalId;
}
export function sameHerdrCoreTarget(left, right) {
  return [...identityKeys, "parentTerminalId"].every((key) => left[key] === right[key]);
}
export function bindsHerdrCoreAllocation(source, target) {
  return ["socketPath", "socketDev", "socketIno", "coreId"].every((key) => source[key] === target[key])
    && source.terminalId === target.parentTerminalId && source.terminalId !== target.terminalId
    && source.rootPid !== target.rootPid;
}

export function parseHerdrCoreEnvironment(env = process.env) {
  const { HC_TERMINAL_ID: terminalId, HC_TERMINAL_SOCKET: socketPath } = env;
  return address(terminalId) && socketName(socketPath) ? { terminalId, socketPath } : null;
}

function socketGeneration(socketPath) {
  try {
    const stat = fs.lstatSync(socketPath, { bigint: true });
    if (!stat.isSocket() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o022n) !== 0n
      || fs.realpathSync(socketPath) !== socketPath) return null;
    // Linux Core can create 0750 sockets under its private runtime directory.
    // Never allow shared writes, even when the directory prevents traversal.
    if ((stat.mode & 0o077n) !== 0n) {
      if (process.platform !== "linux") return null;
      const dir = fs.lstatSync(path.dirname(socketPath), { bigint: true });
      if (!dir.isDirectory() || dir.uid !== stat.uid || (dir.mode & 0o777n) !== 0o700n) return null;
    }
    return { socketDev: stat.dev.toString(), socketIno: stat.ino.toString() };
  } catch { return null; }
}
function socketIsCurrent(identity) {
  const stat = socketGeneration(identity.socketPath);
  return stat?.socketDev === identity.socketDev && stat?.socketIno === identity.socketIno;
}

// Only the same live process identity may be used for ancestry or signaling.
// No command line, terminal title, proposed name, or environment proves this.
function processFacts(pid) {
  if (!positive(pid)) return null;
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
      const startedAt = Number(fields[19]);
      return /^[RSDTtIWUP]$/.test(fields[0]) && positive(startedAt) ? { parent: Number(fields[1]), startedAt } : null;
    }
    if (process.platform === "darwin") {
      const result = spawnSync("/bin/ps", ["-o", "ppid=", "-o", "stat=", "-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC" }, timeout: 1_000, maxBuffer: 8 * 1024,
      });
      const match = /^(\d+)\s+[RSDITU][<NLs+]*\s+([A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/.exec(result.stdout?.trim());
      const startedAt = match && Date.parse(`${match[2]} UTC`);
      if (result.status === 0 && positive(startedAt)) return { parent: Number(match[1]), startedAt };
    }
  } catch { /* unknown identity */ }
  return null;
}
function hasAncestor(pid, rootPid, rootStartedAt) {
  for (let depth = 0; depth < 32 && positive(pid); depth++) {
    const facts = processFacts(pid);
    if (!facts) return false;
    if (pid === rootPid) return facts.startedAt === rootStartedAt;
    if (facts.parent === pid) return false;
    pid = facts.parent;
  }
  return false;
}

// Keep hello and the operation on the same connection. Never retry a run
// after a lost/malformed response: the immutable broker claim and recovery
// artifacts own that uncertain outcome.
async function coreRequest(endpoint, method, params, beforeDispatch) {
  if (!socketIsCurrent(endpoint)) throw new Error("Herdr Core socket is unavailable or replaced");
  return await new Promise((resolve, reject) => {
    let id, handshaken = false, dispatched = false, done = false, buffer = Buffer.alloc(0);
    const socket = net.createConnection({ path: endpoint.socketPath });
    const fail = () => finish(Object.assign(new Error("Herdr Core request could not be verified"), { unknownCoreRun: dispatched && method === "terminal.run" }));
    const timeout = setTimeout(fail, method === "terminal.run" ? 3000 : 1000);
    function finish(error, result) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      socket.destroy();
      if (error) reject(error); else resolve(result);
    }
    function send(name, input) {
      if (!socketIsCurrent(endpoint)) return fail();
      id = randomUUID();
      const line = `${JSON.stringify({ jsonrpc: "2.0", id, method: name, params: input })}\n`;
      if (Buffer.byteLength(line) > MAX_LINE) return fail();
      dispatched = handshaken;
      socket.write(line, (error) => { if (error) fail(); });
    }
    socket.once("connect", () => send("hello", { generation: 1, framed: false }));
    socket.on("data", (chunk) => {
      if (done) return;
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_LINE) return fail();
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      if (newline !== buffer.length - 1 || !socketIsCurrent(endpoint)) return fail();
      let response;
      try { response = JSON.parse(buffer.subarray(0, newline).toString("utf8")); } catch { return fail(); }
      buffer = Buffer.alloc(0);
      if (!object(response) || response.jsonrpc !== "2.0" || response.id !== id || Object.keys(response).length !== 3) return fail();
      if (!handshaken) {
        const hello = response.result;
        if (!object(hello) || hello.generation !== 1 || hello.framed !== false || !coreId(hello.core?.id)
          || endpoint.coreId !== undefined && endpoint.coreId !== hello.core.id
          || !Array.isArray(hello.methods) || !["terminal.get", "terminal.run"].every((entry) => hello.methods.includes(entry))) return fail();
        if (method === "hello") return finish(null, hello.core.id);
        if (beforeDispatch && !beforeDispatch()) return fail();
        handshaken = true;
        return send(method, params);
      }
      if (method === "terminal.get" && object(response.error) && response.error.code === -32000
        && typeof response.error.message === "string" && response.error.data?.kind === "not_found") return finish(null, null);
      if (!object(response.result)) return fail();
      finish(null, response.result);
    });
    socket.once("error", fail);
    socket.once("close", fail);
  });
}

function matchesTerminal(value, identity) {
  return value?.address === identity.terminalId && value.created_ms === identity.createdMs && value.pid === identity.rootPid
    && (value.state === "live" || value.state === "finished");
}
export async function resolveHerdrCoreSource(env = process.env, callerPid = process.pid) {
  const identity = parseHerdrCoreEnvironment(env);
  if (!identity) return null;
  const generation = socketGeneration(identity.socketPath);
  if (!generation) return null;
  const endpoint = { socketPath: identity.socketPath, ...generation };
  try {
    const id = await coreRequest(endpoint, "hello", {});
    const terminal = await coreRequest({ ...endpoint, coreId: id }, "terminal.get", { terminal: identity.terminalId });
    if (terminal?.address !== identity.terminalId || terminal.state !== "live" || !positive(terminal.created_ms)) return null;
    const rootStartedAt = processFacts(terminal.pid)?.startedAt;
    if (!rootStartedAt || !hasAncestor(callerPid, terminal.pid, rootStartedAt)) return null;
    return { ...endpoint, coreId: id, terminalId: identity.terminalId, createdMs: terminal.created_ms, rootPid: terminal.pid, rootStartedAt };
  } catch { return null; }
}

// Serialize only the list/run pair for competing brokers. Labels are display
// hints, never terminal authority. A stale/busy lock must not block a launch.
async function reserveTab(source, space, title) {
  const fallback = { tab: `${title} #${randomUUID().slice(0, 8)}` };
  const dir = path.dirname(source.socketPath);
  const key = createHash("sha256").update(JSON.stringify([source.coreId, space])).digest("hex").slice(0, 32);
  let release;
  for (let attempt = 0; ; attempt++) {
    try {
      if (process.platform === "linux") {
        // An abstract Unix socket is released by the kernel even after SIGKILL.
        const server = net.createServer((client) => client.destroy());
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(`\0pi-tab-${key}`, resolve);
        });
        release = () => server.close();
      } else {
        const stat = fs.lstatSync(dir);
        if (stat.uid !== process.getuid() || (stat.mode & 0o022)) return fallback;
        const lock = path.join(dir, `.pi-tab-${key}`);
        fs.mkdirSync(lock, { mode: 0o700 });
        release = () => { try { fs.rmdirSync(lock); } catch { /* best effort */ } };
      }
      break;
    } catch (error) {
      if (!["EEXIST", "EADDRINUSE"].includes(error.code)) return fallback;
      if (attempt >= 12) return undefined; // Prefer a worker over an unbounded burst of tabs.
      await delay(10);
    }
  }
  try {
    const { terminals } = await coreRequest(source, "terminal.list", { labels: { "herdr.space": space } });
    // Share one budget across simultaneous jobs from the same terminal. Never
    // move an existing tab; another root in this space gets its own budget.
    if (terminals.filter(row => row.parent === source.terminalId && row.labels?.["herdr.tab"]).length >= 5) {
      release();
      return undefined;
    }
    const used = new Set(terminals.map((row) => row.labels?.["herdr.tab"]));
    let tab = title;
    for (let n = 2; used.has(tab); n++) tab = `${title} #${n}`;
    return { tab, release };
  } catch {
    release();
    return fallback;
  }
}

export async function allocateHerdrCoreTerminal(source, callerPid, argv, cwd, env, role = "agent", nested = false) {
  const before = await coreRequest(source, "terminal.get", { terminal: source.terminalId });
  const stillManaged = () => hasAncestor(callerPid, source.rootPid, source.rootStartedAt);
  if (!matchesTerminal(before, source) || before.state !== "live" || !stillManaged()) throw new Error("Herdr Core parent is no longer managed");
  // hc-tui nests only children without a space. Never copy the parent's tab,
  // popup state or presence labels, or synthesize a cwd-based workspace.
  const space = before.labels?.["herdr.space"];
  const placed = typeof space === "string" && space.trim() && Buffer.byteLength(space) <= 256
    && !/[\p{C}\p{Zl}\p{Zp}]/u.test(space);
  const title = /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(role) ? role[0].toUpperCase() + role.slice(1, 24) : "Agent";
  const reservation = placed && !nested ? await reserveTab(source, space, title) : undefined;
  // The Pi ownership/lease protocol also supports promoted children. Keep the
  // real Core parent link, but don't let Core override that ownership transfer.
  const value = await coreRequest(source, "terminal.run", {
    argv, cwd, env, caller: source.terminalId, parent: source.terminalId,
    labels: reservation ? { "herdr.space": space, "herdr.tab": reservation.tab, "herdr.title": reservation.tab }
      : { "herdr.title": title },
    wait: false, no_notify: true, outlive_parent: true, keep: false, rm: true,
  }, stillManaged).finally(() => reservation?.release?.());
  const rootStartedAt = processFacts(value.pid)?.startedAt;
  const target = {
    socketPath: source.socketPath, socketDev: source.socketDev, socketIno: source.socketIno, coreId: source.coreId,
    terminalId: value.address, createdMs: value.created_ms, rootPid: value.pid, rootStartedAt,
    parentTerminalId: value.parent,
  };
  if (!isHerdrCoreTarget(target) || !bindsHerdrCoreAllocation(source, target) || value.state !== "live"
    || value.cwd !== cwd || value.rm !== true || value.keep !== false || value.notify !== false || value.die_with_parent !== false
    || !Array.isArray(value.argv) || value.argv.length !== argv.length || !argv.every((arg, n) => value.argv[n] === arg)) {
    throw Object.assign(new Error("Herdr Core did not return an exact allocation"), { unknownCoreRun: true });
  }
  return target;
}

// One explicit tree read, never a background poll. Expose only native state
// words and parent edges reachable from this verified local terminal.
export async function coreTreeStatus(source) {
  const { terminals } = await coreRequest(source, "terminal.list", {});
  const root = terminals.find(t => matchesTerminal(t, source));
  if (root?.state !== "live") return undefined;
  const children = new Map();
  for (const t of terminals) {
    if (!address(t.address) || !address(t.parent) || t.state !== "live") continue;
    if (!children.has(t.parent)) children.set(t.parent, []);
    children.get(t.parent).push(t);
  }
  const result = new Map();
  const queue = [source.terminalId];
  for (const parent of queue) {
    for (const t of children.get(parent) ?? []) {
      if (result.has(t.address) || t.address === source.terminalId) continue;
      const state = t.status?.state;
      result.set(t.address, { parent, pid: t.pid, created: t.created_ms, state: ["working", "idle", "done", "blocked", "error"].includes(state) ? state : "unknown" });
      queue.push(t.address);
    }
  }
  return result;
}

// Only the runner supplies the exact live direct target. A tree row can
// suggest an address, never authorize reading outside that native branch.
export async function readCoreScreen(target, pathIds, current, selected, authority) {
  if (!isHerdrCoreTarget(target) || !Array.isArray(pathIds) || !pathIds.length || pathIds.length > 16
    || pathIds[0] !== target.terminalId || !pathIds.every(address) || new Set(pathIds).size !== pathIds.length) return;
  const verify = async () => {
    if (!current()) return;
    const { terminals } = await coreRequest(target, "terminal.list", {});
    const rows = new Map(terminals.map(row => [row.address, row]));
    if (!matchesTerminal(rows.get(target.terminalId), target)) return;
    const stamps = [];
    for (const [i, id] of pathIds.entries()) {
      const row = rows.get(id);
      const pinned = selected.get(id);
      if (!row || !pinned || row.pid !== pinned.pid || row.created_ms !== pinned.created || row.parent !== pinned.parent
        || row.parent !== (i ? pathIds[i - 1] : target.parentTerminalId) || row.state !== "live"
        || !positive(row.pid) || !positive(row.created_ms) || row.keep !== false || row.rm !== true
        || terminals.some(t => t.name === id && t.address !== id)) return;
      const start = processFacts(row.pid)?.startedAt;
      if (!start || (!i && start !== target.rootStartedAt)) return;
      stamps.push({ pid: row.pid, start });
    }
    const owners = [];
    if (!await authority.matchesLiveBranch(stamps.length, (i, pid, startedAt) => {
      const root = stamps[i];
      if (pid === root.pid || !hasAncestor(pid, root.pid, root.start) || processFacts(pid)?.startedAt !== startedAt) return false;
      owners[i] = [pid, startedAt];
      return true;
    })) return;
    return JSON.stringify([stamps, owners]);
  };
  const stamp = await verify();
  if (!stamp || !current()) return;
  const screen = await coreRequest(target, "terminal.read", { terminal: pathIds.at(-1), lines: 0 }, current);
  if (screen.how !== "screen" || typeof screen.text !== "string" || stamp !== await verify() || !current()) return;
  return screen.text;
}

async function observe(target) {
  if (!isHerdrCoreTarget(target)) return undefined;
  try {
    const value = await coreRequest(target, "terminal.get", { terminal: target.terminalId });
    if (value === null) return null;
    if (matchesTerminal(value, target) && value.parent === target.parentTerminalId && value.keep === false && value.rm === true) return value;
  } catch { /* don't conflate a transport/fingerprint failure with absence */ }
  return undefined;
}
export async function inspectHerdrCoreTerminal(target, forUx = false) {
  const value = await observe(target);
  if (value === null) return { exists: false };
  if (!value) return undefined;
  const result = { exists: true, exited: value.state === "finished" };
  if (forUx) {
    const tab = value.labels?.["herdr.tab"];
    if (typeof tab === "string" && /^[A-Za-z0-9._# -]{1,64}$/.test(tab)) result.coreTab = tab;
    if (["working", "idle", "done", "blocked", "error"].includes(value.status?.state)) result.coreStatus = value.status.state;
  }
  return result;
}
// Check the exact child's start tuple and its live ancestry in the allocated
// root. A child that has already been reparented cannot be bound this way.
export function isHerdrCoreChildOfTarget(target, childPid, childStartedAt) {
  return childPid !== target.rootPid && socketIsCurrent(target)
    && hasAncestor(childPid, target.rootPid, target.rootStartedAt)
    && processFacts(childPid)?.startedAt === childStartedAt;
}
export async function verifyHerdrCoreGateTarget(target, env = process.env) {
  const identity = parseHerdrCoreEnvironment(env);
  if (identity?.terminalId !== target.terminalId || identity.socketPath !== target.socketPath) return false;
  const exact = await observe(target);
  return exact?.state === "live" && hasAncestor(process.pid, target.rootPid, target.rootStartedAt);
}

/** Core accepts aliases even for ID-shaped names. Never dispatch an address-
 * based kill/keys/rm: after a check the ID can disappear and resolve to a name.
 * Core auto-removes our terminal on exit. If the caller already holds durable
 * cancellation/cleanup authority, signal only its exact staged root process.
 * This proves terminal absence, not child exit after the launch gate opens.
 */
export async function closeHerdrCoreTerminal(target, authorize = async () => true) {
  const initial = await observe(target);
  if (initial === undefined) return false;
  if (initial === null) return true;
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    const terminal = signal === "SIGTERM" ? initial : await observe(target);
    if (terminal === null) return true;
    if (!terminal) return false;
    if (terminal.state === "live") {
      if (!await authorize() || !socketIsCurrent(target) || processFacts(target.rootPid)?.startedAt !== target.rootStartedAt) return false;
      try { process.kill(target.rootPid, signal); } catch { /* absence still needs confirmation */ }
    }
    await new Promise((resolve) => setTimeout(resolve, signal === "SIGTERM" ? 250 : 100));
  }
  return (await observe(target)) === null;
}
