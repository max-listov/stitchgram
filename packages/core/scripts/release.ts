/**
 * Makes a release from this Mac: release.ts [--trial]. Only the app needs Xcode 27, so it is checked, built and
 * signed here. GitHub builds the rest, signs the release and publishes it. A trial stops before the publication.
 */
import { parseArgs } from 'node:util';
import { product } from '@stitchgram/shared/product';
import { z } from 'zod';
import { repositoryRoot } from '../src/core/paths';
import { stitchGramVersion } from '../src/core/version';
import { buildApp, packApp } from '../src/macos/app/build';
import { refuseBuildPath } from './build-path';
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

async function run(...command: string[]): Promise<string> {
  const child = Bun.spawn(command, {
    cwd: repositoryRoot,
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

async function signedApp() {
  const { appPath } = await buildApp();
  refuseBuildPath(appPath);
  const archive = await packApp();
  const sha256 = new Bun.CryptoHasher('sha256')
    .update(await Bun.file(archive).bytes())
    .digest('hex');
  say(`The app is built and signed: ${sha256}`);
  return { archive, sha256 };
}

async function checkApp() {
  await Promise.all([
    run('bun', 'run', 'app:check'),
    // The keychain, the signature of the app and the start of the service on macOS.
    run(
      'bun',
      'test',
      '--cwd',
      'packages/core',
      'src/core/session.test.ts',
      'src/access/owner-app.test.ts',
      'src/server/start.test.ts',
    ),
  ]);
  say('The app and the Mac part of the service are checked.');
}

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

async function follow(id: string) {
  let shown = '';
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
      if (
        !published &&
        state.jobs.some((job) => job.name === 'publish' && job.conclusion === 'success')
      ) {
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

const commit = await pushedCommit();
say(`${trial ? 'A trial of' : 'The release of'} StitchGram ${stitchGramVersion}`);
const [{ archive, sha256 }] = await Promise.all([signedApp(), checkApp()]);
const draft = `app-${sha256}`;
await gh(
  ...['release', 'create', draft, archive, '--draft', '--target', commit],
  ...['--title', `The app of ${tag}`, '--notes', 'For the release workflow only.'],
);
const since = new Date(Date.now() - 5_000);
if (trial) await gh('workflow', 'run', WORKFLOW, '--ref', 'main', '-f', `app=${sha256}`);
else {
  await run(
    ...['git', 'tag', '-a', tag, commit],
    ...['-m', `StitchGram ${stitchGramVersion}`, '-m', `App: ${sha256}`],
  );
  await run('git', 'push', '--quiet', 'origin', tag);
}
const id = await startedRun(commit, since);
say(`https://github.com/${product.repository}/actions/runs/${id}`);
await follow(id);
await gh('release', 'delete', draft, '--yes');
say(trial ? 'The trial is complete. Nothing was published.' : 'The release is complete.');
