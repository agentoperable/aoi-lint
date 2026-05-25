#!/usr/bin/env node
import { Emitter } from './emit.js';
import { lint } from './lint.js';

const TOOL = 'aoi-lint';
const TOOL_VERSION = '0.1.0';
const SCHEMA_NAME = 'io.agentoperable.aoi-lint.events';
const SCHEMA_VERSION = '1.0.0';

function usageExit(code: number, msg?: string): never {
  if (msg) process.stderr.write(`aoi-lint: ${msg}\n`);
  process.stderr.write(
    'usage: aoi-lint [--timeout SECONDS] -- <command> [args...]\n' +
      '       aoi-lint --help\n' +
      '       aoi-lint --version\n',
  );
  process.exit(code);
}

function parseArgs(argv: ReadonlyArray<string>): {
  timeoutMs: number;
  command: ReadonlyArray<string>;
} {
  let timeoutMs = 30_000;
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i]!;
    if (arg === '--') {
      return { timeoutMs, command: argv.slice(i + 1) };
    }
    if (arg === '--help' || arg === '-h') {
      usageExit(0);
    }
    if (arg === '--version') {
      process.stdout.write(`aoi-lint ${TOOL_VERSION}\n`);
      process.exit(0);
    }
    if (arg === '--timeout' || arg === '-t') {
      const next = argv[i + 1];
      if (!next) usageExit(64, '--timeout requires a value (seconds)');
      const seconds = Number(next);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        usageExit(64, `--timeout value must be a positive number, got "${next}"`);
      }
      timeoutMs = seconds * 1000;
      i += 2;
      continue;
    }
    usageExit(64, `unrecognized argument: ${arg}`);
  }
  usageExit(64, 'missing "-- <command>" separator');
}

async function main(): Promise<void> {
  const { timeoutMs, command } = parseArgs(process.argv.slice(2));

  if (command.length === 0) {
    usageExit(64, 'no command specified after --');
  }

  const emitter = new Emitter();
  emitter.meta({
    tool: TOOL,
    toolVersion: TOOL_VERSION,
    schemaName: SCHEMA_NAME,
    schemaVersion: SCHEMA_VERSION,
    command: 'lint',
    extra: { target_argv: command },
  });

  const result = await lint({ argv: command, timeoutMs, emitter });
  process.exit(result.ok ? 0 : 1);
}

main().catch((err: unknown) => {
  process.stderr.write(`aoi-lint internal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(70); // EX_SOFTWARE
});
