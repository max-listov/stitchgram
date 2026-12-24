import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNativeCommand } from 'stitchkit/process';
import {
  buildMacosApp,
  buildSwiftProgram,
  resolveSigningIdentity,
} from 'stitchkit/service-host/macos';
import { macosAppSources } from 'stitchkit-macos';
import { repositoryRoot } from '../../core/paths';
import { stitchGramVersion } from '../../core/version';
import { environment } from '../../env';
import { readStitchGramIconSource, STITCHGRAM_APP } from '../bundle';
import { agentIcons } from './agent-icons';
import { APP } from './identity';
import { swiftClient } from './swift-client';

const project = join(repositoryRoot, 'macos', 'StitchGramApp');
/** Spotlight skips a `.noindex` folder, so a build never appears as a second installed app. */
const buildDirectory = join(repositoryRoot, 'macos', '.build.noindex');
const devName = `${APP.name} Dev`;
export const builtDevApp = join(buildDirectory, `${devName}.app`);

const swiftFiles = (folder: string) =>
  readdirSync(join(project, folder))
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => join(project, folder, name));
/** Our own files, and the panel and the ways out that every app of the family shares. */
const appSources = () => [...swiftFiles('Sources'), ...macosAppSources()];
const generated = () => ({ ...swiftClient(), 'AgentMarks.swift': agentIcons() });
const STRICT = ['-warnings-as-errors'];

/** Compiles a program that uses the app's sources: its checks or its screenshots. */
export async function compileHelper(kind: 'Tests' | 'Snapshots'): Promise<string> {
  const outputPath = join(buildDirectory, `StitchGram${kind}`);
  await buildSwiftProgram({
    outputPath,
    sources: [...appSources(), ...swiftFiles(kind)],
    generated: generated(),
    architectures: ['arm64'],
    configuration: 'debug',
    minimumSystemVersion: APP.minimumSystem,
    flags: [...STRICT, '-D', 'CHECKS'],
  });
  return outputPath;
}

export async function buildApp(options: { dev?: boolean; identity?: string } = {}) {
  const identity = await resolveSigningIdentity(
    options.identity ? { identity: options.identity } : {},
  );
  const bundleId = options.dev ? `${APP.bundleId}.dev` : APP.bundleId;
  const { appPath, signature } = await buildMacosApp({
    outputDirectory: buildDirectory,
    name: options.dev ? devName : APP.name,
    executableName: APP.executable,
    bundleIdentifier: bundleId,
    version: stitchGramVersion,
    presence: 'menu-bar',
    minimumSystemVersion: APP.minimumSystem,
    icon: readStitchGramIconSource(),
    program: {
      kind: 'swift',
      sources: appSources(),
      generated: generated(),
      architectures: ['arm64'],
      configuration: options.dev ? 'debug' : 'release',
      flags: STRICT,
    },
    infoPlist: {
      NSLocalNetworkUsageDescription:
        'StitchGram can show a service that runs on another computer in your network.',
      // The service address can be plain HTTP on a private network.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    },
    signing: { identity, timestamp: !options.dev },
  });
  return { appPath, bundleId, identity, teamIdentifier: signature.teamIdentifier };
}

/** Builds the app of the service. It starts the installed program, and one build fits every Mac and home folder. */
export async function buildServiceApp(identity: string): Promise<string> {
  const { appPath } = await buildMacosApp({
    outputDirectory: buildDirectory,
    name: STITCHGRAM_APP.name,
    bundleIdentifier: STITCHGRAM_APP.bundleId,
    version: STITCHGRAM_APP.version,
    presence: 'background',
    minimumSystemVersion: APP.minimumSystem,
    icon: readStitchGramIconSource(),
    program: { kind: 'launcher' },
    infoPlist: STITCHGRAM_APP.infoPlist,
    signing: { identity },
  });
  return appPath;
}

/** Packs a signed app into the archive that the macOS CLI carries. */
export async function packApp(appPath: string, name: string): Promise<string> {
  const archive = join(buildDirectory, name);
  mkdirSync(buildDirectory, { recursive: true });
  rmSync(archive, { force: true });
  const { exitCode, stderr } = await runNativeCommand({
    executable: '/usr/bin/ditto',
    args: ['-c', '-k', '--keepParent', appPath, archive],
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 60_000,
    capture: true,
    maxOutputBytes: 64 * 1024,
  });
  if (exitCode !== 0)
    throw new Error(`The app was not packed: ${new TextDecoder().decode(stderr).trim()}`);
  return archive;
}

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
    timeout: 60_000,
  });
  if ((await child.exited) !== 0) throw new Error(`${path} failed`);
}
