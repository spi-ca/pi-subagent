import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import type { TreePermitLease } from "../runtime/tree-permit-authority.js";
import { sanitizeSubagentAgentLabel, type SubagentUxSnapshot } from "../core/subagent-ux.js";
import { durationText } from "../core/ui-presentation.js";

const states = ["queued", "starting", "working", "blocked report", "question", "completed", "failed", "cancelled"] as const;
type State = typeof states[number];
interface Row {
  name: string;
  state: State;
  start: number;
  end?: number;
  link?: string;
  terminal?: string;
  group: number;
  stage?: number;
  task?: number;
}
const linkOf = (id: string) => createHash("sha256").update(`view:${id}`).digest("hex");
const terminal = (s: State) => s === "completed" || s === "failed" || s === "cancelled";
const attention = (s: State) => s === "blocked report" || s === "question";
const limit = 256;
const maxBytes = 128 * 1024;

// A projection, not a permit file. The existing private authority directory
// scopes and reaps this cache. Never enumerate sessions or use a display link
// as a job, lease, run or steering identifier.
async function privateDir(dir: string, create: boolean) {
  if (create) await fs.mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== "EEXIST") throw e; });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o077) || await fs.realpath(dir) !== dir) throw new Error("Unsafe view directory");
}

async function publish(dir: string, key: string, data: string) {
  if (Buffer.byteLength(data) > maxBytes) return;
  await privateDir(path.dirname(dir), false);
  await privateDir(dir, true);
  const tmp = path.join(dir, randomUUID());
  await fs.writeFile(tmp, data, { flag: "wx", mode: 0o600 });
  try { await fs.rename(tmp, path.join(dir, key)); }
  finally { await fs.unlink(tmp).catch(() => {}); }
}

async function readView(dir: string, link: string): Promise<Row[]> {
  try {
    await privateDir(dir, false);
    const file = await fs.open(path.join(dir, link), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.getuid!() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > maxBytes) return [];
      const buf = Buffer.alloc(stat.size);
      if ((await file.read(buf)).bytesRead !== stat.size) return [];
      const rows = JSON.parse(buf.toString());
      if (!Array.isArray(rows) || rows.length > limit) return [];
      return rows.filter(r => r && typeof r.name === "string" && r.name.length <= 64 && states.includes(r.state)
        && (r.stage === undefined || Number.isSafeInteger(r.stage)) && (r.task === undefined || Number.isSafeInteger(r.task))
        && Number.isSafeInteger(r.group) && Number.isSafeInteger(r.start) && (terminal(r.state) ? Number.isSafeInteger(r.end) : r.end === undefined)
        && (r.link === undefined || typeof r.link === "string" && /^[0-9a-f]{64}$/.test(r.link))
        && (r.terminal === undefined || typeof r.terminal === "string" && /^t[1-9a-z][0-9a-z]{0,12}$/.test(r.terminal)));
    } finally { await file.close(); }
  } catch { return []; } // Missing, incompatible or racing publisher: no assertion about child liveness.
}

export class ExecutionTree {
  private groups = new Map<string, Row[]>();
  private serial = 0;
  private dir?: string;
  private owner?: string;
  private dirty = false;
  private writing?: Promise<void>;
  constructor(private nested: boolean, private changed: (blockedEdge: boolean) => void = () => {}) {}

  private update(blockedEdge = false) {
    if (!this.nested) { try { this.changed(blockedEdge); } catch { /* observational */ } return; }
    if (!this.dir || !this.owner) return;
    this.dirty = true;
    if (this.writing) return;
    const dir = this.dir, key = this.owner;
    this.writing = Promise.resolve().then(async () => {
      while (this.dirty) {
        this.dirty = false;
        const rows = [...this.groups.values()].flat();
        const live = rows.filter(r => !terminal(r.state));
        const snapshot = rows.length <= limit ? rows : [...live, ...rows.filter(r => terminal(r.state)).reverse()].slice(0, limit);
        await publish(dir, key, JSON.stringify(snapshot)).catch(() => {});
      }
    }).finally(() => { this.writing = undefined; if (this.dirty) this.update(); });
  }

  async flush() { while (this.writing) await this.writing; }

  start(id: string, role: string, position?: { stageIndex?: number; taskIndex?: number }) {
    const rows = this.groups.get(id) ?? [];
    const base = sanitizeSubagentAgentLabel(role, 32);
    let name = base;
    const used = new Set(rows.map(r => r.name));
    for (let n = 2; used.has(name); n++) name = `${base} #${n}`;
    const row: Row = { group: rows[0]?.group ?? ++this.serial, name, state: "queued", start: Date.now(),
      stage: position?.stageIndex, task: position?.taskIndex };
    rows.push(row);
    this.groups.set(id, rows);
    this.update();
    const set = (state: State) => {
      if (terminal(row.state) || row.state === state) return;
      const blockedEdge = row.state === "blocked report" || state === "blocked report";
      row.state = state;
      if (terminal(state)) {
        row.end = Date.now();
        const retained = [...this.groups].filter(([, group]) => group.every(r => terminal(r.state)));
        for (const [key] of retained.slice(0, -20)) this.groups.delete(key);
      }
      this.update(blockedEdge);
    };
    return {
      set,
      starting: (lease?: TreePermitLease) => {
        if (lease?.authority?.authorityDir && lease.id) {
          this.dir = path.join(lease.authority.authorityDir, "views");
          row.link = linkOf(lease.id);
          const parent = lease.authority.inheritedLease;
          if (parent) this.owner = linkOf(parent.id);
        }
        set("starting");
      },
      working: (coreId?: string) => { row.terminal = coreId; set("working"); },
    };
  }

  hasBlockedReport(id: string) {
    return this.groups.get(id)?.some(row => row.state === "blocked report") ?? false;
  }

  summary(id?: string) {
    const rows = id ? this.groups.get(id) ?? [] : [...this.groups.values()].flat().filter(r => !terminal(r.state));
    if (!rows.length) return "";
    const parts = id ? [`G${rows[0].group}`] : [];
    if (!id || rows.some(r => !terminal(r.state))) parts.push(`${rows.filter(r => !terminal(r.state) && r.state !== "queued").length} active`);
    for (const [label, count] of [["attention", rows.filter(r => attention(r.state)).length], ["queued", rows.filter(r => r.state === "queued").length], ["failed", rows.filter(r => r.state === "failed").length]] as const) {
      if (count) parts.push(`${count} ${label}`);
    }
    return parts.join(" · ");
  }

  async render(jobs: readonly SubagentUxSnapshot[], native?: { root: string; rows: ReadonlyMap<string, { parent: string; state: string }> },
    screens?: Array<{ label: string; path: string[] }>) {
    const lines: string[] = [];
    const seen = new Set<string>();
    const now = Date.now();
    let remaining = limit;
    const visit = async (rows: Row[], depth: number, stale: boolean, cancelling: boolean, parent?: string, ancestors: string[] = []) => {
      for (const row of rows) {
        if (remaining-- <= 0) break;
        const done = terminal(row.state);
        const observed = row.terminal && !done && !stale ? native?.rows.get(row.terminal) : undefined;
        const state = observed && observed.parent === parent ? observed.state : undefined;
        const status = !done && stale ? "unknown" : !done && cancelling ? "cancelling"
          : !done && row.terminal && !state ? "unknown" : state === "blocked" ? "waiting" : state === "error" ? "native error" : row.state;
        const marker = attention(row.state) || row.state === "failed" || state === "blocked" || state === "error" ? "! " : "";
        const label = sanitizeSubagentAgentLabel(row.name, 40);
        const position = `${row.stage === undefined ? "" : ` · stage ${row.stage + 1}`}${row.task === undefined ? "" : ` · task ${row.task + 1}`}`;
        lines.push(`${"  ".repeat(depth)}↳ ${marker}${label} · ${status} · ${durationText((row.end ?? now) - row.start)}${row.terminal ? ` · ${row.terminal}` : ""}${depth ? ` · g${row.group}` : ""}${position}`);
        const path = row.terminal ? [...ancestors, row.terminal] : [];
        if (screens && !done && !stale && path.length === depth + 1 && state) {
          screens.push({ label: lines[lines.length - 1], path });
        }
        if (!this.dir || !row.link || seen.has(row.link) || depth >= 15 || remaining <= 0) continue;
        seen.add(row.link);
        const children = await readView(this.dir, row.link);
        if (children.length) await visit(children, depth + 1, stale || done, false, row.terminal, path);
      }
    };
    for (const job of jobs) {
      const rows = this.groups.get(job.id);
      if (!rows || remaining <= 0) continue;
      lines.push(`G${rows[0].group} · ${job.agent} · ${job.kind} · ${job.status}`);
      await visit(rows, 0, false, job.status === "cancelling", native?.root);
    }
    if (remaining <= 0) lines.push("Tree display limit reached · select a group for details");
    return lines.join("\n");
  }
}
