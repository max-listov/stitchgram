import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { cliOrigin } from "../cli/origin";
import { callerProcess, inodeInProcNet } from "./process";

// Uses this computer's real process table: a fixture cannot show that the layout is right.
test.if(process.platform === "darwin" || process.platform === "linux")("a local connection names its process and folder", async () => {
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (request, self) => {
		const port = self.requestIP(request)?.port ?? 0;
		return Response.json([await callerProcess(port), await callerProcess(self.port ?? 0)]);
	} });
	try {
		const child = Bun.spawn([process.execPath, "-e", `console.log(await (await fetch("${server.url}")).text())`], {
			cwd: tmpdir(), stdout: "pipe",
		});
		const [client, service] = JSON.parse(await new Response(child.stdout).text());
		expect(client).toMatchObject({ pid: child.pid, cwd: realpathSync(tmpdir()) });
		expect(client.command).toContain("bun");
		// The service never names itself.
		expect(service).toBeNull();
	} finally {
		await server.stop(true);
	}
});

test("the Linux socket table is matched by local port and established state", () => {
	const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
	const line = (local: string, state: string, inode: number) =>
		`   0: 0100007F:${local} 0100007F:0BD9 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0 20`;
	const text = [head, line("CC78", "06", 1), line("CC78", "01", 2), line("0BD9", "01", 3)].join("\n");
	expect(inodeInProcNet(text, 0xcc78)).toBe("2");
	expect(inodeInProcNet(text, 0xcc79)).toBeNull();
});

test("the CLI names the agent session or the terminal user and reads no other variables", () => {
	const machine = { host: "Workstation", user: "tester", cwd: "/work/shop" };
	expect(cliOrigin({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "abc", SECRET_TOKEN: "hidden" }, machine))
		.toMatchObject({ harness: "Claude Code", session: "abc", host: "Workstation", cwd: "/work/shop" });
	const terminal = cliOrigin({ SECRET_TOKEN: "hidden" }, machine);
	expect(terminal).not.toHaveProperty("harness");
	expect(terminal).toMatchObject({ user: "tester", via: "cli" });
	expect(JSON.stringify(terminal)).not.toContain("hidden");
});

test.if(process.platform === "darwin")("the system names the file that a process runs", async () => {
	const { executableOf } = await import("./process-darwin");
	expect(executableOf(process.pid)).toBe(realpathSync(process.execPath));
	expect(executableOf(-1)).toBeNull();
});
