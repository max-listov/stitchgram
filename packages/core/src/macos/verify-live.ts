import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readLaunchdPlist } from 'stitchkit/service-host';
import {
  type VerifiedBundleSignature,
  verifyProcessSubtreeResponsibility,
} from 'stitchkit/service-host/macos';
import { z } from 'zod';
import { verifyStitchGramBundleSignature } from './bundle';
import {
  inspectStitchGramLaunchdJob,
  LEGACY_DEVKIT_LABEL,
  servicePlistPath,
} from './launchd';
import {
  defaultExpectedOwner,
  type ExpectedMacServiceOwner,
  evaluateServiceOwner,
  parseBtmEntries,
  type ServiceOwnerSnapshot,
} from './verify';

function runCmd(cmd: readonly string[]) {
  const result = Bun.spawnSync([...cmd], { stdout: 'pipe', stderr: 'pipe' });
  return {
    exitCode: result.exitCode,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  };
}

function readSealedIconHash2(appPath: string, iconName: string | null): string | null {
  if (!iconName) return null;
  const codeResourcesPath = join(appPath, 'Contents', '_CodeSignature', 'CodeResources');
  if (!existsSync(codeResourcesPath)) return null;
  const xml = readFileSync(codeResourcesPath, 'utf8');
  const files2Match = xml.match(
    /<key>files2<\/key>\s*<dict>([\s\S]*?)<\/dict>\s*<key>rules<\/key>/,
  );
  const scope = files2Match?.[1] ?? xml;
  const escaped = `Resources/${iconName}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const entryMatch = scope.match(
    new RegExp(
      `<key>${escaped}<\\/key>\\s*<dict>[\\s\\S]*?<key>hash2<\\/key>\\s*<data>([\\s\\S]*?)<\\/data>`,
    ),
  );
  return entryMatch?.[1] ? entryMatch[1].replace(/\s+/g, '') : null;
}

async function readBundleInfo(appPath: string, bundleId: string) {
  let signature: VerifiedBundleSignature | null = null;
  let signatureError: string | null = null;
  try {
    signature = await verifyStitchGramBundleSignature(appPath);
  } catch (error) {
    signatureError = error instanceof Error ? error.message : String(error);
  }

  const infoPlistPath = join(appPath, 'Contents', 'Info.plist');
  const infoPlist = existsSync(infoPlistPath)
    ? await readLaunchdPlist({ path: infoPlistPath }).catch(() => null)
    : null;
  const iconKey =
    typeof infoPlist?.CFBundleIconFile === 'string' ? infoPlist.CFBundleIconFile : null;
  const iconName = iconKey
    ? iconKey.endsWith('.icns')
      ? iconKey
      : `${iconKey}.icns`
    : null;
  const iconPath = iconName ? join(appPath, 'Contents', 'Resources', iconName) : null;
  const iconFileExists = Boolean(iconPath && existsSync(iconPath));
  const iconSha256Base64 =
    iconFileExists && iconPath
      ? createHash('sha256').update(readFileSync(iconPath)).digest('base64')
      : null;
  const sealedHash2 = readSealedIconHash2(appPath, iconName);
  const iconHashMatchesSealed = Boolean(
    iconSha256Base64 && sealedHash2 && iconSha256Base64 === sealedHash2,
  );

  const nsIcon = existsSync(appPath)
    ? runCmd([
        'swift',
        '-e',
        `import AppKit; let img = NSWorkspace.shared.icon(forFile: ${JSON.stringify(appPath)}); print("\\(img.size.width)x\\(img.size.height):\\(img.representations.count)")`,
      ])
    : { exitCode: 1, stdout: '', stderr: '' };
  const nsMatch = nsIcon.stdout.trim().match(/^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?):(\d+)$/);
  const nsWorkspaceIconValid = Boolean(
    nsIcon.exitCode === 0 &&
      nsMatch &&
      Number(nsMatch[1]) > 0 &&
      Number(nsMatch[2]) > 0 &&
      Number(nsMatch[3]) > 0,
  );

  const spotlight = runCmd(['mdfind', `kMDItemCFBundleIdentifier == '${bundleId}'`]);
  const spotlightBundlePaths =
    spotlight.exitCode === 0
      ? spotlight.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      : [];

  return {
    signature,
    signatureError,
    infoBundleId:
      typeof infoPlist?.CFBundleIdentifier === 'string'
        ? infoPlist.CFBundleIdentifier
        : null,
    infoExecutable:
      typeof infoPlist?.CFBundleExecutable === 'string'
        ? infoPlist.CFBundleExecutable
        : null,
    iconName,
    iconFileExists,
    iconSha256Base64,
    sealedHash2,
    iconHashMatchesSealed,
    nsWorkspaceIconValid,
    nsWorkspaceIconSummary: nsIcon.stdout.trim() || null,
    spotlightBundlePaths,
  };
}

function readProcessPpid(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const res = runCmd(['ps', '-o', 'ppid=', '-p', String(pid)]);
  if (res.exitCode !== 0) return null;
  const value = Number(res.stdout.trim());
  return Number.isInteger(value) ? value : null;
}

function readTcpListeners(port: number) {
  const res = runCmd(['lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-F', 'pcn']);
  if (res.exitCode !== 0 && !res.stdout.trim()) return [];
  const listeners: Array<{
    pid: number;
    command: string | null;
    address: string | null;
  }> = [];
  let current: { pid: number; command: string | null; address: string | null } | null =
    null;
  for (const line of res.stdout.split('\n')) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') current = { pid: Number(value), command: null, address: null };
    else if (tag === 'c' && current) current.command = value;
    else if (tag === 'n' && current) {
      current.address = value;
      listeners.push({ ...current });
    }
  }
  return listeners;
}

function readMatchingServerPids(expected: ExpectedMacServiceOwner): number[] {
  const ps = runCmd(['ps', '-axo', 'pid=,command=']);
  const pids: number[] = [];
  for (const line of ps.stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match?.[1] || !match[2]) continue;
    const pid = Number(match[1]);
    const cmd = match[2];
    if (!cmd.includes(expected.serverEntry)) continue;
    if (cmd.includes('stitchgram-launcher') || cmd.includes('stitchdevkit-launcher'))
      continue;
    const lsofCwd = runCmd(['lsof', '-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
    const cwdLine = lsofCwd.stdout.split('\n').find((entry) => entry.startsWith('n'));
    if (cwdLine?.slice(1) === expected.workingDirectory) pids.push(pid);
  }
  return pids;
}

function readSqliteOwnerPids(): number[] {
  const dbPath = join(homedir(), '.local', 'share', 'stitchgram', 'testing.sqlite');
  if (!existsSync(dbPath)) return [];
  const res = runCmd(['lsof', '-t', dbPath]);
  return res.stdout
    .split('\n')
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** A value of another type counts as absent, and the check then names it. */
const text = z.string().nullable().catch(null);
const profileFile = z.object({ token: text, url: text });
const serviceStatus = z.object({
  application: z
    .object({
      ready: z.boolean().nullish(),
      health: z.string().nullish(),
      epoch: z.string().nullish(),
    })
    .nullish(),
  telegram: z
    .object({ connected: z.boolean().nullish(), state: z.string().nullish() })
    .nullish(),
});
const succeeded = z.object({ ok: z.literal(true) });
const words = z.array(z.string()).optional().catch(undefined);
const word = z.string().optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);
const servicePlist = z.object({
  Label: word,
  ProgramArguments: words,
  AssociatedBundleIdentifiers: words,
  WorkingDirectory: word,
  KeepAlive: flag,
  RunAtLoad: flag,
  ExitTimeOut: z.number().optional().catch(undefined),
});

async function readHttpAndCli(expected: ExpectedMacServiceOwner) {
  const origin = `http://${expected.host}:${expected.port}`;
  const profilePath = join(homedir(), '.config', 'stitchgram', 'profiles', 'local.json');
  let token: string | null = null;
  let profileUrl: string | null = null;
  if (existsSync(profilePath)) {
    ({ token, url: profileUrl } = profileFile.parse(
      JSON.parse(readFileSync(profilePath, 'utf8')),
    ));
  }
  let unauthStatus: number | null = null;
  try {
    const unauth = await fetch(`${origin}/`, { signal: AbortSignal.timeout(10_000) });
    unauthStatus = unauth.status;
  } catch {
    unauthStatus = 0;
  }
  let authStatus: number | null = null;
  let ready = false;
  let health: string | null = null;
  let telegramConnected = false;
  let telegramState: string | null = null;
  let epoch: string | null = null;
  if (token) {
    try {
      const auth = await fetch(`${origin}/`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      authStatus = auth.status;
      if (auth.ok) {
        const body = serviceStatus.parse(await auth.json());
        ready = body.application?.ready === true;
        health = body.application?.health ?? null;
        epoch = body.application?.epoch ?? null;
        telegramConnected = body.telegram?.connected === true;
        telegramState = body.telegram?.state ?? null;
      }
    } catch {
      authStatus = 0;
    }
  }
  const cliBin =
    Bun.which('stitchgram') ?? join(homedir(), '.local', 'bin', 'stitchgram');
  const cli = runCmd([cliBin, 'eventsStatus', '--profile', 'local', '--json']);
  let cliEventsOk = false;
  if (cli.exitCode === 0) {
    try {
      cliEventsOk = succeeded.safeParse(JSON.parse(cli.stdout)).success;
    } catch {
      cliEventsOk = false;
    }
  }
  return {
    origin,
    profileUrl,
    unauthStatus,
    authStatus,
    ready,
    health,
    epoch,
    telegramConnected,
    telegramState,
    cliEventsOk,
  };
}

/** macOS shows a password window here and waits for a person. */
function readLoginItems(expected: ExpectedMacServiceOwner) {
  const result = runCmd(['sfltool', 'dumpbtm']);
  const text = result.exitCode === 0 ? result.stdout : '';
  return {
    entries: parseBtmEntries(text, expected.btmIdentifier),
    legacyEntries: parseBtmEntries(text, expected.legacyBtmIdentifier),
  };
}

export async function verifyLiveMacService(
  options: { loginItem: boolean },
  expected: ExpectedMacServiceOwner = defaultExpectedOwner(),
) {
  const launchd = await inspectStitchGramLaunchdJob(expected.label);
  const legacyLaunchd = await inspectStitchGramLaunchdJob(LEGACY_DEVKIT_LABEL);
  const listeners = readTcpListeners(expected.port);
  const mainPid = launchd.pid ?? 0;
  const listenerPid = listeners[0]?.pid ?? 0;
  const subtree =
    mainPid > 1
      ? await verifyProcessSubtreeResponsibility({
          rootPid: mainPid,
          expectedBundlePath: expected.appPath,
        })
      : null;
  const rawPlist = existsSync(servicePlistPath)
    ? await readLaunchdPlist({ path: servicePlistPath }).catch(() => null)
    : null;
  const plistMode = existsSync(servicePlistPath)
    ? (statSync(servicePlistPath).mode & 0o777).toString(8)
    : undefined;

  const snapshot: ServiceOwnerSnapshot = {
    plist: rawPlist ? { ...servicePlist.parse(rawPlist), mode: plistMode } : null,
    legacyDevkitPlistPresent: existsSync(
      join(dirname(servicePlistPath), `${LEGACY_DEVKIT_LABEL}.plist`),
    ),
    legacyDevkitLaunchdLoaded: legacyLaunchd.loaded,
    bundle: await readBundleInfo(expected.appPath, expected.bundleId),
    process: {
      launchd,
      listeners,
      serverPids: readMatchingServerPids(expected),
      sqlitePids: readSqliteOwnerPids(),
      mainPpid: readProcessPpid(mainPid),
      listenerPpid: readProcessPpid(listenerPid),
      subtree,
    },
    loginItems: options.loginItem ? readLoginItems(expected) : null,
    httpCli: await readHttpAndCli(expected),
  };

  return {
    measuredAt: new Date().toISOString(),
    ...evaluateServiceOwner(snapshot, expected),
  };
}
