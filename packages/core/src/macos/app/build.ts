import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTextCommand } from 'stitchkit/process';
import {
  buildMacosApp,
  buildSwiftProgram,
  keepMacosAppLive,
  resolveSigningIdentity,
} from 'stitchkit/service-host/macos';
import {
  macosAppSources,
  macosCheckSources,
  macosInstalledLiveSources,
} from 'stitchkit-macos';
import { repositoryRoot } from '../../core/paths';
import { stitchGramVersion } from '../../core/version';
import { environment } from '../../env';
import {
  PROCESSES,
  PROGRAM_ID,
  PROGRAM_VARIABLE,
  SERVE,
  STITCHGRAM_APP,
} from '../bundle';
import { originOf } from '../tree-build';
import { agentMarks } from './agent-marks';
import { APP } from './identity';
import { installedApp, startArgs } from './install';
import { swiftClient } from './swift-client';

const project = join(repositoryRoot, 'macos', 'StitchGramApp');
/** Spotlight skips a `.noindex` folder, so a build never appears as a second installed app. */
const buildDirectory = join(repositoryRoot, 'macos', '.build.noindex');
const devName = `${APP.name} Dev`;
export const builtDevApp = join(buildDirectory, `${devName}.app`);

export const swiftFiles = (folder: string) =>
  readdirSync(join(project, folder))
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => join(project, folder, name));
/** Our own files, and the panel and the ways out that every app of the family shares. */
export const appSources = () => [...swiftFiles('Sources'), ...macosAppSources()];
const generated = () => ({ ...swiftClient(), 'AgentMarks.swift': agentMarks() });
const STRICT = ['-warnings-as-errors'];
/** A Mac that builds many projects lets one compiler wait for the others, and a build that gives up starts at the end again. */
const TURN = { queueWaitMs: 8 * 60 * 60_000 };

/** One build hands its window to the next with these. Only a live build and the checks have them. */
const liveSources = () => [...swiftFiles('Live'), ...macosInstalledLiveSources().app];
export const testSources = () => [
  ...swiftFiles('Tests'),
  ...macosCheckSources(),
  ...liveSources(),
];

/** Compiles a program that uses the app's sources, such as its checks. */
export async function compileWithApp(kind: string, sources: string[]): Promise<string> {
  const outputPath = join(buildDirectory, `StitchGram${kind}`);
  await buildSwiftProgram({
    outputPath,
    sources: [...appSources(), ...sources],
    generated: generated(),
    architectures: ['arm64'],
    configuration: 'debug',
    minimumSystemVersion: APP.minimumSystem,
    flags: [...STRICT, '-D', 'CHECKS'],
    ...TURN,
  });
  return outputPath;
}

/** What every build of the app has in common. */
function describeApp(options: { dev?: boolean; release?: boolean } = {}) {
  const origin = originOf(options);
  return {
    name: options.dev ? devName : APP.name,
    executableName: APP.executable,
    bundleIdentifier: options.dev ? `${APP.bundleId}.dev` : APP.bundleId,
    version: stitchGramVersion,
    presence: 'menu-bar' as const,
    minimumSystemVersion: APP.minimumSystem,
    icon: origin.icon,
    infoPlist: {
      ...origin.infoPlist,
      NSLocalNetworkUsageDescription:
        'StitchGram can show a service that runs on another computer in your network.',
      // The service address can be plain HTTP on a private network.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    },
  };
}

export async function buildApp(
  options: { dev?: boolean; identity?: string; release?: boolean } = {},
) {
  const identity = await resolveSigningIdentity(
    options.identity ? { identity: options.identity } : {},
  );
  const described = describeApp(options);
  const { appPath, signature } = await buildMacosApp({
    ...described,
    outputDirectory: buildDirectory,
    program: {
      kind: 'swift',
      sources: appSources(),
      generated: generated(),
      architectures: ['arm64'],
      configuration: options.dev ? 'debug' : 'release',
      flags: STRICT,
      ...TURN,
    },
    signing: { identity, timestamp: !options.dev },
  });
  return {
    appPath,
    bundleId: described.bundleIdentifier,
    identity,
    teamIdentifier: signature.teamIdentifier,
  };
}

const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;

/** Shows every edit of the Swift files in the installed app. `installApp` puts the ordinary build back. */
export async function keepInstalledAppLive(
  options: {
    once?: boolean;
    dev?: boolean;
    bundlePath?: string;
    signal?: AbortSignal;
  } = {},
) {
  const described = describeApp(options);
  await keepMacosAppLive({
    ...startArgs,
    bundlePath: options.bundlePath ?? installedApp(),
    workDirectory: join(buildDirectory, options.dev ? 'live-dev' : 'live'),
    live: macosInstalledLiveSources(),
    ...(options.once ? { once: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    app: () => ({
      ...described,
      program: {
        kind: 'swift',
        // The host and the files of StitchLiveApp come from `live`.
        sources: [...appSources(), ...swiftFiles('Live')],
        generated: generated(),
        flags: STRICT,
        ...TURN,
      },
    }),
    onEvent(event) {
      if (event.kind === 'building') console.log('Compiling the whole app…');
      else if (event.kind === 'failed') console.error(event.message);
      else if (event.kind === 'waiting') console.log(`Compiled: ${event.reason}`);
      else if (event.kind === 'started')
        console.log(`Started: ${event.reason} (${seconds(event.ms)})`);
      else
        console.log(
          `Shown in ${seconds(event.ms)}, ${seconds(event.compileMs)} of it for the compiler`,
        );
    },
  });
}

/** Builds the app of the service. It starts the installed program, and one build fits every Mac and home folder. */
export async function buildServiceApp(
  identity: string,
  options: { release?: boolean } = {},
): Promise<string> {
  const origin = originOf(options);
  const { appPath } = await buildMacosApp({
    outputDirectory: buildDirectory,
    name: STITCHGRAM_APP.name,
    bundleIdentifier: STITCHGRAM_APP.bundleId,
    version: STITCHGRAM_APP.version,
    presence: 'background',
    minimumSystemVersion: APP.minimumSystem,
    icon: origin.icon,
    program: {
      kind: 'launcher',
      product: PROCESSES.product,
      programIdentifiers: [PROGRAM_ID],
      commands: [SERVE],
      variables: [PROGRAM_VARIABLE],
    },
    infoPlist: { ...STITCHGRAM_APP.infoPlist, ...origin.infoPlist },
    signing: { identity },
  });
  return appPath;
}

/** Packs a signed app into the archive that the macOS CLI carries. */
export async function packApp(appPath: string, name: string): Promise<string> {
  const archive = join(buildDirectory, name);
  mkdirSync(buildDirectory, { recursive: true });
  rmSync(archive, { force: true });
  await runTextCommand({
    executable: '/usr/bin/ditto',
    args: ['-c', '-k', '--keepParent', appPath, archive],
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 60_000,
  });
  return archive;
}

/** The checks need a minute on a busy Mac. */
const PROGRAM_LIMIT_MS = 180_000;

export async function runProgram(
  path: string,
  args: string[],
  env: Record<string, string> = {},
) {
  const child = Bun.spawn([path, ...args], {
    cwd: tmpdir(),
    env: { ...environment, ...env },
    stdout: 'inherit',
    stderr: 'inherit',
    timeout: PROGRAM_LIMIT_MS,
  });
  if ((await child.exited) === 0) return;
  if (child.signalCode === 'SIGTERM')
    throw new Error(`${path} was stopped after ${PROGRAM_LIMIT_MS / 1_000} s`);
  throw new Error(`${path} failed`);
}
