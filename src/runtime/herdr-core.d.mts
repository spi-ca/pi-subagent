export interface HerdrCoreSource {
	socketPath: string;
	socketDev: string;
	socketIno: string;
	coreId: string;
	terminalId: string;
	createdMs: number;
	rootPid: number;
	rootStartedAt: number;
}

export interface HerdrCoreTarget extends HerdrCoreSource {
	parentTerminalId: string;
}

export function isHerdrCoreSource(value: unknown): value is HerdrCoreSource;
export function isHerdrCoreTarget(value: unknown): value is HerdrCoreTarget;
export function bindsHerdrCoreAllocation(source: HerdrCoreSource, target: HerdrCoreTarget): boolean;
export function parseHerdrCoreEnvironment(env?: NodeJS.ProcessEnv): { terminalId: string; socketPath: string } | null;
export function resolveHerdrCoreSource(env?: NodeJS.ProcessEnv, callerPid?: number): Promise<HerdrCoreSource | null>;
export type CoreScreenRows = ReadonlyMap<string, { parent: string; state: string; pid: number; created: number }>;
export function readCoreScreen(target: HerdrCoreTarget, pathIds: readonly string[], current: () => boolean, selected: CoreScreenRows, authority: Pick<import("./tree-permit-authority.js").TreePermitAuthority, "matchesLiveBranch">): Promise<string | undefined>;
export function coreTreeStatus(source: HerdrCoreSource): Promise<CoreScreenRows | undefined>;
export function inspectHerdrCoreTerminal(target: HerdrCoreTarget, forUx?: boolean): Promise<{ exists: boolean; exited?: boolean; coreTab?: string; coreStatus?: string } | undefined>;
export function isHerdrCoreChildOfTarget(target: HerdrCoreTarget, childPid: number, childStartedAt: number): boolean;
export function closeHerdrCoreTerminal(target: HerdrCoreTarget, authorize?: () => Promise<boolean>): Promise<boolean>;
