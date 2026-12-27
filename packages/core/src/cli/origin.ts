import { userInfo } from 'node:os';
import {
  type ClientOrigin,
  clientOriginHeader,
  encodeClientOrigin,
} from '@stitchgram/shared';
import { machineName } from '../core/machine';
import { stitchGramVersion } from '../core/version';
import { environment } from '../env';

type Environment = Readonly<Record<string, string | undefined>>;

interface Runtime {
  name: string;
  marker: string;
  session?: string;
  /** The conversation that the owner sees, where a part of it has a session of its own. */
  conversation?: string;
}
const runtimes: readonly Runtime[] = [
  {
    name: 'Antigravity',
    marker: 'ANTIGRAVITY_AGENT',
    session: 'ANTIGRAVITY_CONVERSATION_ID',
    conversation: 'ANTIGRAVITY_ROOT_CONVERSATION_ID',
  },
  { name: 'Claude Code', marker: 'CLAUDECODE', session: 'CLAUDE_CODE_SESSION_ID' },
  { name: 'Codex', marker: 'CODEX_THREAD_ID', session: 'CODEX_THREAD_ID' },
  { name: 'OpenCode', marker: 'OPENCODE_SESSION_ID', session: 'OPENCODE_SESSION_ID' },
  { name: 'Gemini CLI', marker: 'GEMINI_CLI' },
  { name: 'Cursor', marker: 'CURSOR_AGENT' },
];

const runtimeOf = (env: Environment) => runtimes.find(({ marker }) => env[marker]);
/** The agent that runs the CLI, or null for a person. The variables are its own statement and no proof. */
export const agentOf = (env: Environment = environment) =>
  runtimeOf(env)?.name ?? (env.AI_AGENT || null);

/** Describes who runs the CLI. Only the listed variables are read. */
export function cliOrigin(
  env: Environment = environment,
  machine = { host: machineName(), user: userInfo().username, cwd: process.cwd() },
): ClientOrigin {
  const runtime = runtimeOf(env);
  const harness = agentOf(env);
  // A session manager gives the address that people use for the session.
  const own = runtime?.session && env[runtime.session];
  const session = env.STITCHMUX_ADDRESS || own;
  const conversation = (runtime?.conversation && env[runtime.conversation]) || own;
  return {
    app: 'stitchgram',
    via: 'cli',
    version: stitchGramVersion,
    host: machine.host.slice(0, 200),
    user: machine.user.slice(0, 200),
    ...(harness ? { harness: harness.slice(0, 80) } : {}),
    ...(session ? { session: session.slice(0, 200) } : {}),
    ...(conversation ? { conversation: conversation.slice(0, 200) } : {}),
    ...(machine.cwd.length <= 1024 ? { cwd: machine.cwd } : {}),
  };
}
export function cliOriginHeaders(): Record<string, string> {
  return { [clientOriginHeader]: encodeClientOrigin(cliOrigin()) };
}
