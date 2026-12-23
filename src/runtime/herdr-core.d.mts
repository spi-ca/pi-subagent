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
export function inspectHerdrCoreTerminal(target: HerdrCoreTarget): Promise<{ exists: boolean; exited?: boolean } | undefined>;
export function isHerdrCoreChildOfTarget(target: HerdrCoreTarget, childPid: number, childStartedAt: number): boolean;
export function closeHerdrCoreTerminal(target: HerdrCoreTarget, authorize?: () => Promise<boolean>): Promise<boolean>;
