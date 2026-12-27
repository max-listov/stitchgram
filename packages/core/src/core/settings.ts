import { existsSync } from 'node:fs';
import { readEnvFile } from 'stitchkit/env/file';
import { defineSettings } from 'stitchkit/program';
import { z } from 'zod';
import { environment } from '../env';
import { foldersOf, runtimePath } from './paths';

export const logLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export type LogLevel = z.infer<typeof logLevelSchema>;

const envPortSchema = z.coerce.number().int().min(1).max(65535);

const SETTING_NAMES = ['log-level', 'api-host', 'api-port'] as const;

const SETTING_DEFINITIONS = {
  'log-level': {
    schema: logLevelSchema,
    default: 'info' as const,
    restart: true,
    changes: 'Minimum level written to the service log (debug, info, warn, error).',
  },
  'api-host': {
    schema: z.string().trim().min(1),
    default: '127.0.0.1',
    restart: true,
    changes: 'Network address the HTTP and MCP listener binds to.',
    check(value: string) {
      if (value !== '127.0.0.1' && value !== 'localhost') {
        return {
          warn: 'A non-loopback address requires a non-empty API_AUTH_TOKEN in .env or the environment.',
        };
      }
      return undefined;
    },
  },
  'api-port': {
    schema: z.coerce.number().int().min(1024).max(65535),
    default: 3033,
    restart: true,
    changes: 'TCP port the local HTTP and MCP service listens on.',
  },
} as const;

export interface ServiceSettingsOptions {
  home?: string;
  envFilePath?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

function readStore(home?: string) {
  const store = defineSettings({
    folders: foldersOf(home),
    settings: SETTING_DEFINITIONS,
  });
  const values = store.read();
  const explicit = new Set(
    store
      .list()
      .filter((entry) => entry.set)
      .map((entry) => entry.name),
  );
  return { values, explicit };
}

function envFileValue(envFilePath: string, key: string): string | undefined {
  if (!existsSync(envFilePath)) return undefined;
  const raw = readEnvFile(envFilePath).values[key]?.trim();
  return raw ? raw : undefined;
}

/** Reads the effective service log level: process env > settings.json > default (`info`). */
export function effectiveLogLevel(options: ServiceSettingsOptions = {}): LogLevel {
  const env = options.env ?? environment;
  const fromEnv = logLevelSchema.safeParse(env.LOG_LEVEL);
  if (fromEnv.success) return fromEnv.data;
  try {
    return readStore(options.home).values['log-level'];
  } catch {
    return 'info';
  }
}

/** Reads the effective HTTP bind host: process env > settings.json > .env > default (`127.0.0.1`). */
export function effectiveApiHost(options: ServiceSettingsOptions = {}): string {
  const env = options.env ?? environment;
  const fromEnv = env.API_HOST?.trim();
  if (fromEnv) return fromEnv;
  const { values, explicit } = readStore(options.home);
  if (explicit.has('api-host')) return values['api-host'];
  const file = envFileValue(options.envFilePath ?? runtimePath('.env'), 'API_HOST');
  return file ?? values['api-host'];
}

/** Reads the effective HTTP port: process env > settings.json > .env > default (`3033`). */
export function effectiveApiPort(options: ServiceSettingsOptions = {}): number {
  const env = options.env ?? environment;
  if (env.API_PORT !== undefined && env.API_PORT.trim() !== '') {
    return envPortSchema.parse(env.API_PORT);
  }
  const { values, explicit } = readStore(options.home);
  if (explicit.has('api-port')) return values['api-port'];
  const file = envFileValue(options.envFilePath ?? runtimePath('.env'), 'API_PORT');
  if (file !== undefined) return envPortSchema.parse(file);
  return values['api-port'];
}

/**
 * Operator settings of a StitchGram installation, stored in `settings.json` under its config folder
 * and audited in `settings-journal.json` under its state folder.
 *
 * After every change, `confirm` reads the stored values back through the same readers the service uses.
 */
export function stitchGramSettings(options: ServiceSettingsOptions = {}) {
  const folders = foldersOf(options.home);
  const env = options.env ?? environment;
  return defineSettings({
    folders,
    settings: SETTING_DEFINITIONS,
    confirm(values) {
      const { values: actual, explicit } = readStore(options.home);
      for (const name of SETTING_NAMES) {
        if (actual[name] !== values[name]) {
          return `${name} read back as ${String(actual[name])} instead of ${String(values[name])}`;
        }
      }
      if (!logLevelSchema.safeParse(env.LOG_LEVEL).success) {
        const level = effectiveLogLevel(options);
        if (level !== values['log-level']) {
          return `log-level read back as ${level} instead of ${values['log-level']}`;
        }
      }
      if (!env.API_HOST?.trim() && explicit.has('api-host')) {
        const host = effectiveApiHost(options);
        if (host !== values['api-host']) {
          return `api-host read back as ${host} instead of ${values['api-host']}`;
        }
      }
      if (
        (env.API_PORT === undefined || env.API_PORT.trim() === '') &&
        explicit.has('api-port')
      ) {
        const port = effectiveApiPort(options);
        if (port !== values['api-port']) {
          return `api-port read back as ${port} instead of ${values['api-port']}`;
        }
      }
      return undefined;
    },
  });
}
