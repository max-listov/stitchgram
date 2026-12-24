/**
 * Makes a release from this Mac: release.ts [--trial]. Only the app needs Xcode 27, so it is checked, built and
 * signed here, in a clean copy of the commit. GitHub builds the rest and signs the release. It publishes after the
 * sealed program has started here. A trial stops before the publication.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { product } from '@stitchgram/shared/product';
import { verifyInstallableRelease } from 'stitchdevkit/release/installable';
import { z } from 'zod';
import { repositoryRoot } from '../src/core/paths';
import { stitchGramVersion } from '../src/core/version';
import { programName } from './release-files';
import { missingMachine, type RunState, runState, workflowRun } from './release-run';

const WORKFLOW = 'release.yml';
/** GitHub looks for a machine for 15 minutes before it gives up. */
const REPEATS = 8;
const {
  values: { trial = false },
} = parseArgs({ options: { trial: { type: 'boolean' } } });
const tag = `v${stitchGramVersion}`;
const started = performance.now();
const say = (text: string) => {
  const seconds = Math.round((performance.now() - started) / 1_000);
  console.log(
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}  ${text}`,
  );
};

const run = (...command: string[]) => runIn(repositoryRoot, ...command);
async function runIn(folder: string, ...command: string[]): Promise<string> {
  const child = Bun.spawn(command, {
    cwd: folder,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${command.join(' ')} failed:\n${out}${error}`);
  return out.trim();
}
const sha256Of = async (path: string) =>
  new Bun.CryptoHasher('sha256').update(await Bun.file(path).bytes()).digest('hex');
const gh = (...args: string[]) => run('gh', ...args, '--repo', product.repository);

/** What GitHub builds is the pushed commit, so nothing here may differ from it. */
async function pushedCommit(): Promise<string> {
  await run('git', 'fetch', '--quiet', 'origin', 'main');
  if (await run('git', 'status', '--porcelain'))
    throw new Error('Commit the changes first.');
  const commit = await run('git', 'rev-parse', 'HEAD');
  if (commit !== (await run('git', 'rev-parse', 'origin/main')))
    throw new Error('Push this commit to main first.');
  if (!trial && (await run('git', 'ls-remote', '--tags', 'origin', `refs/tags/${tag}`)))
    throw new Error(`${tag} exists. Raise the version in version.ts.`);
  return commit;
}

/** The app comes from the commit and its locked packages, whatever happens in the working folder meanwhile. */
async function cleanCopy(commit: string, work: string): Promise<string> {
  const copy = join(work, 'stitchgram');
  await run('git', 'clone', '--quiet', '--no-checkout', repositoryRoot, copy);
  await run('git', '-C', copy, 'checkout', '--quiet', '--detach', commit);
  await runIn(copy, 'bun', 'install', '--frozen-lockfile', '--ignore-scripts');
  return copy;
}

const built = z.object({ archive: z.string() });
async function signedApp(copy: string) {
  const report = await runIn(
    copy,
    'bun',
    'packages/core/scripts/app.ts',
    'build',
    '--release',
  );
  const { archive } = built.parse(JSON.parse(report));
  const sha256 = await sha256Of(archive);
  say(`The app is built and signed: ${sha256}`);
  return { archive, sha256 };
}

async function checkApp(copy: string) {
  await Promise.all([
    runIn(copy, 'bun', 'run', 'app:check'),
    // The keychain, the signature of the app and the start of the service on macOS.
    runIn(
      ...[copy, 'bun', 'test', '--cwd', 'packages/core'],
      ...['src/core/session.test.ts', 'src/access/owner-app.test.ts'],
      'src/server/start.test.ts',
    ),
  ]);
  say('The app and the Mac part of the service are checked.');
}

/** Starts the sealed program with a home folder of its own. The publication waits for the proof in the draft. */
async function startSealed(id: string, draft: string, work: string) {
  const [folder, home] = [join(work, 'sealed'), join(work, 'home')];
  mkdirSync(home);
  await gh('run', 'download', id, '--name', 'sealed', '--dir', folder);
  await verifyInstallableRelease({ folder, product });
  const program = join(
    folder,
    programName({ platform: 'darwin', architecture: 'arm64' }),
  );
  chmodSync(program, 0o755);
  await run(
    ...['/usr/bin/codesign', '--verify', '--strict', '--check-notarization'],
    ...['-R=notarized', program],
  );
  const started = (...args: string[]) =>
    run('/usr/bin/env', '-i', `HOME=${home}`, 'PATH=/usr/bin:/bin', program, ...args);
  const version = await started('--version');
  const state = statusAnswer.parse(
    JSON.parse(await started('status', '--brief', '--json')),
  );
  if (
    version !== `stitchgram ${stitchGramVersion}` ||
    state.version !== stitchGramVersion
  )
    throw new Error(`The program says that it is ${version}.`);
  const proof = join(work, 'started.txt');
  await Bun.write(proof, `${await sha256Of(join(folder, 'SHA256SUMS'))}\n`);
  await gh('release', 'upload', draft, proof, '--clobber');
  say('The sealed program is notarized and starts on this Mac.');
}
const statusAnswer = z.object({ version: z.string() });

/** The workflow run of this tag or of this trial. GitHub shows it a few seconds after the start. */
async function startedRun(commit: string, since: Date): Promise<string> {
  const event = trial ? 'workflow_dispatch' : 'push';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const found = z
      .array(workflowRun)
      .parse(
        JSON.parse(
          await gh(
            ...['run', 'list', '--workflow', WORKFLOW, '--commit', commit],
            ...['--event', event, '--json', 'databaseId,createdAt'],
          ),
        ),
      )
      .find(({ createdAt }) => createdAt >= since);
    if (found) return String(found.databaseId);
    await Bun.sleep(2_000);
  }
  throw new Error('GitHub did not start the release workflow.');
}

async function follow(id: string, whenSealed: () => Promise<void>) {
  let shown = '';
  let sealed = false;
  let published = false;
  for (let repeats = 0; ; ) {
    // One lost answer of GitHub is no reason to leave a release alone.
    const state = await gh('run', 'view', id, '--json', 'status,conclusion,jobs').then(
      (text): RunState => runState.parse(JSON.parse(text)),
      () => null,
    );
    if (state) {
      const line = state.jobs
        .filter(({ conclusion }) => conclusion !== 'skipped')
        .map(({ name, conclusion, status }) => `${name}: ${conclusion || status}`)
        .join(', ');
      if (line !== shown) say(line);
      shown = line;
      const succeeded = (job: string) =>
        state.jobs.some(
          ({ name, conclusion }) => name === job && conclusion === 'success',
        );
      if (!sealed && succeeded('seal')) {
        sealed = true;
        // Without a program that starts nothing may be published.
        await whenSealed().catch(async (error: unknown) => {
          await gh('run', 'cancel', id);
          throw error;
        });
      }
      if (!published && succeeded('publish')) {
        published = true;
        say(`StitchGram ${stitchGramVersion} is published.`);
      }
      if (state.status === 'completed') {
        if (state.conclusion === 'success') return;
        if (!missingMachine(state, await gh('run', 'view', id)) || repeats === REPEATS)
          throw new Error(`The release stopped: ${await gh('run', 'view', id)}`);
        repeats += 1;
        say(`GitHub had no machine. Repeat ${repeats} of ${REPEATS}.`);
        await gh('run', 'rerun', id, '--failed');
        await Bun.sleep(20_000);
      }
    }
    await Bun.sleep(10_000);
  }
}

// The app has the permissions of a build on GitHub, whatever this Mac gives to new files.
process.umask(0o022);
const commit = await pushedCommit();
say(`${trial ? 'A trial of' : 'The release of'} StitchGram ${stitchGramVersion}`);
const work = mkdtempSync(join(tmpdir(), 'stitchgram-publish-'));
try {
  const copy = await cleanCopy(commit, work);
  const [{ archive, sha256 }] = await Promise.all([signedApp(copy), checkApp(copy)]);
  const draft = `app-${sha256}`;
  await gh(
    ...['release', 'create', draft, archive, '--draft', '--target', commit],
    ...['--title', `The app of ${tag}`, '--notes', 'For the release workflow only.'],
  );
  const since = new Date(Date.now() - 5_000);
  if (trial)
    await gh('workflow', 'run', WORKFLOW, '--ref', 'main', '-f', `app=${sha256}`);
  else {
    await run(
      ...['git', 'tag', '-a', tag, commit],
      ...['-m', `StitchGram ${stitchGramVersion}`, '-m', `App: ${sha256}`],
    );
    await run('git', 'push', '--quiet', 'origin', tag);
  }
  const id = await startedRun(commit, since);
  say(`https://github.com/${product.repository}/actions/runs/${id}`);
  await follow(id, () => startSealed(id, draft, work));
  await gh('release', 'delete', draft, '--yes');
  say(
    trial ? 'The trial is complete. Nothing was published.' : 'The release is complete.',
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
