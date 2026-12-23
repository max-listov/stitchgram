import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LaunchdJobInspection } from 'stitchkit/service-host';
import type {
  SubtreeResponsibilityVerification,
  VerifiedBundleSignature,
} from 'stitchkit/service-host/macos';
import { repositoryRoot } from '../core/paths';
import { serverEntry, servicePort } from '../host/service';
import { STITCHGRAM_APP } from './bundle';
import { LEGACY_DEVKIT_LABEL } from './launchd';

export interface ExpectedMacServiceOwner {
  label: string;
  btmIdentifier: string;
  legacyBtmIdentifier: string;
  bundleId: string;
  btmParentId: string;
  appPath: string;
  launcherPath: string;
  workingDirectory: string;
  serverEntry: string;
  host: string;
  port: number;
  minStopTimeoutMs: number;
}

export function defaultExpectedOwner(home = homedir()): ExpectedMacServiceOwner {
  const appPath = join(home, 'Applications', `${STITCHGRAM_APP.name}.app`);
  return {
    label: STITCHGRAM_APP.label,
    btmIdentifier: `8.${STITCHGRAM_APP.label}`,
    legacyBtmIdentifier: `8.${LEGACY_DEVKIT_LABEL}`,
    bundleId: STITCHGRAM_APP.bundleId,
    btmParentId: `2.${STITCHGRAM_APP.bundleId}`,
    appPath,
    launcherPath: join(appPath, 'Contents', 'MacOS', STITCHGRAM_APP.executable),
    workingDirectory: join(repositoryRoot, 'packages', 'core'),
    serverEntry: serverEntry,
    host: '127.0.0.1',
    port: servicePort(),
    minStopTimeoutMs: 25_000,
  };
}

export interface BtmEntry {
  name: string | null;
  developerName: string | null;
  teamIdentifier: string | null;
  disposition: string;
  enabled: boolean;
  identifier: string;
  url: string | null;
  executablePath: string | null;
  normalizedExecutablePath: string;
  assocBundleIds: string[];
  parentIdentifier: string | null;
  generation: number | null;
}

export interface ServiceOwnerSnapshot {
  plist: {
    Label?: string;
    ProgramArguments?: string[];
    AssociatedBundleIdentifiers?: string[];
    WorkingDirectory?: string;
    KeepAlive?: boolean;
    RunAtLoad?: boolean;
    ExitTimeOut?: number;
    mode?: string;
  } | null;
  legacyDevkitPlistPresent: boolean;
  legacyDevkitLaunchdLoaded: boolean;
  bundle: {
    signature: VerifiedBundleSignature | null;
    signatureError: string | null;
    infoBundleId: string | null;
    infoExecutable: string | null;
    iconName: string | null;
    iconFileExists: boolean;
    iconSha256Base64: string | null;
    sealedHash2: string | null;
    iconHashMatchesSealed: boolean;
    nsWorkspaceIconValid: boolean;
    nsWorkspaceIconSummary: string | null;
    spotlightBundlePaths: string[];
  } | null;
  process: {
    launchd: Pick<LaunchdJobInspection, 'loaded' | 'state' | 'pid' | 'program'>;
    listeners: Array<{ pid: number; command: string | null; address: string | null }>;
    serverPids: number[];
    sqlitePids: number[];
    mainPpid: number | null;
    listenerPpid: number | null;
    subtree: SubtreeResponsibilityVerification | null;
  };
  /** Null when nobody asked for it: macOS wants an administrator password to read the login items. */
  loginItems: { entries: BtmEntry[]; legacyEntries: BtmEntry[] } | null;
  httpCli: {
    origin: string;
    profileUrl: string | null;
    unauthStatus: number | null;
    authStatus: number | null;
    ready: boolean;
    health: string | null;
    epoch: string | null;
    telegramConnected: boolean;
    telegramState: string | null;
    cliEventsOk: boolean;
  } | null;
}

function normalizeUserPath(value: string, home = homedir()): string {
  return value.replace(/^\/Users\/\d+\//, `${home}/`);
}

function isInterpreterPath(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  return /(?:^|\/)(?:bun|node|sh|zsh|bash|python[\d.]*)$/.test(value);
}

export function parseBtmEntries(
  dumpText: string,
  targetIdentifier: string,
  home = homedir(),
): BtmEntry[] {
  const blocks = dumpText.split(/\n(?=\s*#\d+:)/);
  const matches: BtmEntry[] = [];
  for (const block of blocks) {
    const idMatch = block.match(/^\s*Identifier:\s*(.+)$/m);
    if (!idMatch?.[1] || idMatch[1].trim() !== targetIdentifier) continue;
    const field = (name: string) => {
      const match = block.match(new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm'));
      return match?.[1] ? match[1].trim() : null;
    };
    const assocRaw = field('Assoc\\. Bundle IDs');
    const assocBundleIds = assocRaw
      ? assocRaw
          .replace(/^\[/, '')
          .replace(/\]$/, '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const disposition = field('Disposition') ?? '';
    const executablePath = field('Executable Path');
    const generationRaw = field('Generation');
    const generation = generationRaw !== null ? Number(generationRaw) : null;
    matches.push({
      name: field('Name'),
      developerName: field('Developer Name'),
      teamIdentifier: field('Team Identifier'),
      disposition,
      enabled: disposition.includes('enabled'),
      identifier: idMatch[1].trim(),
      url: field('URL'),
      executablePath,
      normalizedExecutablePath: normalizeUserPath(executablePath ?? '', home),
      assocBundleIds,
      parentIdentifier: field('Parent Identifier'),
      generation: Number.isFinite(generation) ? generation : null,
    });
  }
  return matches;
}

export function evaluateServiceOwner(
  snapshot: ServiceOwnerSnapshot,
  expected: ExpectedMacServiceOwner = defaultExpectedOwner(),
) {
  const failures: string[] = [];

  // 1. Plist
  const plistStart = failures.length;
  const plist = snapshot.plist;
  if (!plist) {
    failures.push('plist-missing');
  } else {
    const args = Array.isArray(plist.ProgramArguments) ? plist.ProgramArguments : [];
    const assoc = Array.isArray(plist.AssociatedBundleIdentifiers)
      ? plist.AssociatedBundleIdentifiers
      : [];
    const first = args[0] ?? '';
    if (plist.Label !== expected.label) failures.push('plist-label-mismatch');
    if (first !== expected.launcherPath) {
      failures.push(
        isInterpreterPath(first) ? 'plist-direct-interpreter' : 'plist-launcher-mismatch',
      );
    }
    if (args.length !== 1) failures.push('plist-unexpected-extra-args');
    if (!assoc.includes(expected.bundleId))
      failures.push('plist-missing-associated-bundle');
    if (plist.WorkingDirectory !== expected.workingDirectory)
      failures.push('plist-cwd-mismatch');
    if (plist.KeepAlive !== true || plist.RunAtLoad !== true) {
      failures.push('plist-lifecycle-flags-mismatch');
    }
    if (Number(plist.ExitTimeOut ?? 0) * 1000 < expected.minStopTimeoutMs) {
      failures.push('plist-stop-timeout-too-low');
    }
    if (plist.mode && plist.mode !== '600') failures.push('plist-mode-not-600');
  }
  if (snapshot.legacyDevkitPlistPresent) failures.push('legacy-devkit-plist-present');
  if (snapshot.legacyDevkitLaunchdLoaded) failures.push('legacy-devkit-launchd-loaded');
  const plistPassed = failures.length === plistStart;

  // 2. Bundle signature (via StitchKit verifySignedBundle), icon & Spotlight uniqueness
  const bundleStart = failures.length;
  const bundle = snapshot.bundle;
  if (!bundle) {
    failures.push('bundle-check-missing');
  } else {
    if (!bundle.signature) {
      failures.push('bundle-signature-verification-failed');
    } else {
      if (bundle.signature.identifier !== expected.bundleId) {
        failures.push('bundle-identifier-mismatch');
      }
      if (!bundle.signature.hasHardenedRuntime) {
        failures.push('bundle-hardened-runtime-missing');
      }
    }
    if (bundle.infoBundleId !== expected.bundleId)
      failures.push('bundle-info-id-mismatch');
    if (bundle.infoExecutable !== STITCHGRAM_APP.executable) {
      failures.push('bundle-info-executable-mismatch');
    }
    if (!bundle.iconFileExists || !bundle.iconHashMatchesSealed) {
      failures.push('bundle-icon-seal-mismatch');
    }
    if (!bundle.nsWorkspaceIconValid) failures.push('bundle-icon-nsworkspace-invalid');
    const unexpectedCopies = bundle.spotlightBundlePaths.filter(
      (p) => p !== expected.appPath,
    );
    if (unexpectedCopies.length > 0) failures.push('bundle-spotlight-duplicate');
  }
  const bundlePassed = failures.length === bundleStart;

  // 3. Process tree, single listener, single sqlite owner & StitchKit subtree TCC responsibility
  const procStart = failures.length;
  const proc = snapshot.process;
  const mainPid = proc.launchd.pid ?? 0;
  if (!proc.launchd.loaded || proc.launchd.state !== 'running' || mainPid <= 1) {
    failures.push('launchd-service-not-running');
  }
  if (proc.launchd.program && proc.launchd.program !== expected.launcherPath) {
    failures.push(
      isInterpreterPath(proc.launchd.program)
        ? 'main-process-direct-interpreter'
        : 'main-process-path-mismatch',
    );
  }
  if (proc.mainPpid !== 1) failures.push('main-ppid-not-launchd');
  if (proc.listeners.length !== 1) {
    failures.push(
      proc.listeners.length === 0 ? 'listener-missing' : 'listener-duplicate',
    );
  }
  const listener = proc.listeners[0] ?? null;
  if (listener && listener.address !== `${expected.host}:${expected.port}`) {
    failures.push('listener-address-mismatch');
  }
  if (proc.serverPids.length !== 1) {
    failures.push(
      proc.serverPids.length === 0
        ? 'server-process-missing'
        : 'server-process-duplicate',
    );
  }
  if (proc.sqlitePids.length !== 1) {
    failures.push(
      proc.sqlitePids.length === 0 ? 'sqlite-owner-missing' : 'sqlite-owner-duplicate',
    );
  }
  if (listener && proc.sqlitePids.length === 1 && proc.sqlitePids[0] !== listener.pid) {
    failures.push('sqlite-owner-mismatch');
  }
  if (listener) {
    if (listener.pid === mainPid)
      failures.push('listener-running-directly-without-launcher');
    if (proc.listenerPpid !== mainPid) failures.push('listener-ppid-not-launcher');
  }

  const subtree = proc.subtree;
  const listenerInspection = listener
    ? (subtree?.checked.find((item) => item.pid === listener.pid) ?? null)
    : null;
  if (!subtree) {
    failures.push('responsibility-subtree-missing');
  } else {
    if (subtree.status !== 'attributed')
      failures.push('responsibility-subtree-not-attributed');
    if (subtree.misattributed.length > 0) {
      const hasInterpreter = subtree.misattributed.some((item) =>
        isInterpreterPath(item.responsiblePath),
      );
      failures.push(
        hasInterpreter
          ? 'listener-responsible-is-interpreter'
          : 'responsibility-subtree-misattributed',
      );
    }
    if (subtree.unavailable.length > 0)
      failures.push('responsibility-subtree-unavailable');
    if (listener && listenerInspection?.status !== 'attributed') {
      failures.push('listener-not-attributed-in-subtree');
    }
  }
  const procPassed = failures.length === procStart;

  // 4. BTM attribution
  const btmStart = failures.length;
  const loginItems = snapshot.loginItems ?? { entries: [], legacyEntries: [] };
  const enabled = loginItems.entries.filter((entry) => entry.enabled);
  const signedMatches = enabled.filter(
    (entry) =>
      entry.normalizedExecutablePath === expected.launcherPath &&
      entry.assocBundleIds.includes(expected.bundleId) &&
      entry.parentIdentifier === expected.btmParentId,
  );
  const interpreterMatches = enabled.filter(
    (entry) =>
      isInterpreterPath(entry.normalizedExecutablePath) ||
      entry.developerName === 'Jarred Sumner' ||
      entry.parentIdentifier === 'Jarred Sumner',
  );
  const legacyActive = loginItems.legacyEntries.filter(
    (entry) => entry.enabled && (entry.generation === null || entry.generation > 0),
  );
  if (snapshot.loginItems && signedMatches.length !== 1)
    failures.push('btm-signed-entry-missing');
  if (interpreterMatches.length > 0) failures.push('btm-interpreter-entry-active');
  if (legacyActive.length > 0) failures.push('btm-legacy-devkit-entry-active');
  const btmPassed = failures.length === btmStart;

  // 5. HTTP & CLI
  const httpStart = failures.length;
  const httpCli = snapshot.httpCli;
  if (!httpCli) {
    failures.push('http-cli-check-missing');
  } else {
    if (httpCli.unauthStatus !== 401) failures.push('http-unauth-not-401');
    if (httpCli.authStatus !== 200) failures.push('http-auth-not-200');
    if (httpCli.ready !== true || httpCli.health !== 'healthy') {
      failures.push('http-service-not-ready');
    }
    if (httpCli.telegramConnected !== true) failures.push('telegram-not-connected');
    if (!httpCli.cliEventsOk) failures.push('cli-events-status-failed');
  }
  const httpPassed = failures.length === httpStart;

  return {
    ok: failures.length === 0,
    failures,
    checks: {
      plist: {
        passed: plistPassed,
        programArguments: plist?.ProgramArguments ?? [],
        associatedBundleIdentifiers: plist?.AssociatedBundleIdentifiers ?? [],
        exitTimeOutSec: plist?.ExitTimeOut ?? null,
        mode: plist?.mode ?? null,
        legacyDevkitPlistPresent: snapshot.legacyDevkitPlistPresent,
        legacyDevkitLaunchdLoaded: snapshot.legacyDevkitLaunchdLoaded,
      },
      bundle: { passed: bundlePassed, ...(bundle ?? {}) },
      process: {
        passed: procPassed,
        mainPid,
        listenerPid: listener?.pid ?? null,
        listenerCount: proc.listeners.length,
        serverProcessCount: proc.serverPids.length,
        sqliteOwnerCount: proc.sqlitePids.length,
        program: proc.launchd.program,
        subtreeStatus: subtree?.status ?? null,
        subtreeCheckedCount: subtree?.checked.length ?? 0,
        listenerResponsiblePid: listenerInspection?.responsiblePid ?? null,
        listenerResponsiblePath: listenerInspection?.responsiblePath ?? null,
      },
      btm: {
        checked: snapshot.loginItems !== null,
        passed: snapshot.loginItems ? btmPassed : null,
        totalMatches: loginItems.entries.length,
        enabledMatches: enabled.length,
        signedMatches: signedMatches.length,
        interpreterMatches: interpreterMatches.length,
        legacyActiveMatches: legacyActive.length,
        legacyTombstoneMatches: loginItems.legacyEntries.length - legacyActive.length,
        entries: loginItems.entries,
      },
      httpCli: { passed: httpPassed, ...(httpCli ?? {}) },
    },
  };
}
