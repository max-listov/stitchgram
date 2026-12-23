import { existsSync } from "node:fs";
import { AppError } from "stitchkit/contract";
import {
	enableStartAtBoot,
	installLinuxService,
	restartLinuxService,
	statusLinuxService,
	stopLinuxService,
	uninstallLinuxService,
} from "../linux/systemd";
import {
	installMacService,
	restartMacService,
	statusMacService,
	stopMacService,
	uninstallMacService,
} from "../macos/launchd";

/** The background service of this computer, whichever system starts it. */
export interface ServiceManager {
	/** Installs, repairs or starts. A healthy current service stays as it is. */
	install(options?: { force?: boolean; identity?: string }): Promise<{ action: "installed" | "updated" | "unchanged" }>;
	restart(): Promise<object>;
	stop(): Promise<object>;
	status(): Promise<{ installed: boolean; running: boolean; startsAtBoot: boolean }>;
	uninstall(options?: { removeApp?: boolean }): Promise<object>;
}

const managers: Partial<Record<NodeJS.Platform, ServiceManager>> = {
	darwin: {
		install: (options) => installMacService(options),
		restart: () => restartMacService(),
		stop: () => stopMacService(),
		status: () => statusMacService(),
		uninstall: (options) => uninstallMacService(options),
	},
	linux: {
		async install() {
			const result = await installLinuxService();
			await enableStartAtBoot();
			return result;
		},
		restart: () => restartLinuxService(),
		stop: () => stopLinuxService(),
		status: () => statusLinuxService(),
		uninstall: () => uninstallLinuxService(),
	},
};

/** Null where no supported system starts services, for example in a container without systemd. */
export function findServiceManager(): ServiceManager | null {
	if (process.platform === "linux" && !existsSync("/run/systemd/system")) return null;
	return managers[process.platform] ?? null;
}

export function serviceManager(): ServiceManager {
	const manager = findServiceManager();
	if (!manager)
		throw new AppError("NO_SERVICE_MANAGER", {
			message: "This system has no launchd or systemd that could keep the service running.", status: 400,
			hint: "Run the service in a terminal, or start it from your own supervisor.",
		});
	return manager;
}
