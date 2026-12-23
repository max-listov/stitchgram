import { dlopen, FFIType, ptr } from "bun:ffi";

/**
 * Finds a connection owner through libproc in a few milliseconds. `lsof` reads the same
 * data and takes about 300 ms, longer than many calls. Only processes of the service's
 * user are visible.
 *
 * Constants and offsets come from <sys/proc_info.h>. The structure sizes are checked on
 * each read, so another layout gives no name instead of a wrong one.
 */
const ALL_PIDS = 1;
const LIST_FDS = 1;
const VNODE_PATH = 9;
const FD_SOCKET_INFO = 3;
const FD_TYPE_SOCKET = 2;
const KIND_TCP = 2;
const SOCKET = { size: 792, kind: 256, remotePort: 264, localPort: 268 };
const PATHS = { size: 2352, cwd: 152, length: 1024 };

let library: ReturnType<typeof open> | undefined;
function open() {
	return dlopen("/usr/lib/libproc.dylib", {
		proc_listpids: { args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
		proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
		proc_pidfdinfo: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
		proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
		proc_name: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
	}).symbols;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes.subarray(0, Math.max(0, bytes.indexOf(0))));

/** The file that the process runs. Unlike its name, the process cannot choose it. */
export function executableOf(pid: number): string | null {
	library ??= open();
	const path = new Uint8Array(4 * PATHS.length);
	const length = library.proc_pidpath(pid, ptr(path), path.byteLength);
	return length > 0 ? new TextDecoder().decode(path.subarray(0, length)) : null;
}

export function connectionOwner(port: number, self = process.pid) {
	library ??= open();
	const lib = library;
	const pids = new Int32Array(16_384);
	const count = lib.proc_listpids(ALL_PIDS, 0, ptr(pids), pids.byteLength) / 4;
	const descriptors = new DataView(new ArrayBuffer(8 * 16_384));
	const socket = new DataView(new ArrayBuffer(SOCKET.size));
	for (const pid of pids.subarray(0, count)) {
		if (pid === self || pid <= 0) continue;
		const bytes = lib.proc_pidinfo(pid, LIST_FDS, 0, ptr(descriptors), descriptors.byteLength);
		for (let at = 0; at < bytes; at += 8) {
			if (descriptors.getUint32(at + 4, true) !== FD_TYPE_SOCKET) continue;
			const size = lib.proc_pidfdinfo(pid, descriptors.getInt32(at, true), FD_SOCKET_INFO, ptr(socket), SOCKET.size);
			// Ports are in network byte order.
			if (size !== SOCKET.size || socket.getInt32(SOCKET.kind, true) !== KIND_TCP) continue;
			if (socket.getUint16(SOCKET.localPort) !== port || socket.getUint16(SOCKET.remotePort) === 0) continue;
			const name = new Uint8Array(256);
			lib.proc_name(pid, ptr(name), name.byteLength);
			const paths = new Uint8Array(PATHS.size);
			const read = lib.proc_pidinfo(pid, VNODE_PATH, 0, ptr(paths), PATHS.size);
			const cwd = read === PATHS.size ? text(paths.subarray(PATHS.cwd, PATHS.cwd + PATHS.length)) : "";
			return { pid, command: text(name) || "unknown", cwd: cwd || null };
		}
	}
	return null;
}
