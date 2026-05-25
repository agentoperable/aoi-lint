import { spawn } from 'node:child_process';

import { Emitter } from './emit.js';

export type LintResult = {
  readonly ok: boolean;
  readonly checks: number;
  readonly failures: number;
};

export type LintOptions = {
  readonly argv: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly emitter?: Emitter;
};

/**
 * Run the v0.1 conformance checklist against the given command invocation.
 * Emits aoi:check events for each rule, then a terminal aoi:summary.
 *
 * The set of checks here corresponds to rows 1–7 of the v0.1 minimum set;
 * the full table is in the spec at /spec § 18.
 */
export async function lint(opts: LintOptions): Promise<LintResult> {
  if (opts.argv.length === 0) {
    throw new Error('lint() requires at least one argv element');
  }

  const emitter = opts.emitter ?? new Emitter();
  let failures = 0;
  let checks = 0;

  const check = (
    name: string,
    ok: boolean,
    detail?: string,
  ): void => {
    emitter.check({ name, ok, detail });
    checks += 1;
    if (!ok) failures += 1;
  };

  // ── Check 1: the target command can be invoked at all ──────────────────────
  const cmd = opts.argv[0]!;
  const args = opts.argv.slice(1);
  const printed = [cmd, ...args].join(' ');

  let stdout = '';
  let exitCode: number | null = null;
  let invocationError: string | null = null;

  try {
    const result = await runCommand(cmd, args, {
      cwd: opts.cwd ?? process.cwd(),
      timeoutMs: opts.timeoutMs ?? 30_000,
    });
    stdout = result.stdout;
    exitCode = result.exitCode;
    check('command_invocable', true, printed);
  } catch (err) {
    invocationError = err instanceof Error ? err.message : String(err);
    check('command_invocable', false, `${printed} — ${invocationError}`);
    emitter.summary({
      ok: false,
      extra: { checked: printed, failures: failures, executed: false },
    });
    return { ok: false, checks, failures };
  }

  // ── Check 2: every line of stdout is valid JSON ────────────────────────────
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const events: Array<{ raw: string; parsed: unknown; lineNumber: number }> = [];
  let parseFailureLine: number | null = null;
  let parseFailureMessage: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    try {
      const parsed = JSON.parse(line);
      events.push({ raw: line, parsed, lineNumber: i + 1 });
    } catch (err) {
      parseFailureLine = i + 1;
      parseFailureMessage = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  if (parseFailureLine !== null) {
    check(
      'valid_jsonl',
      false,
      `line ${parseFailureLine}: ${parseFailureMessage}`,
    );
  } else {
    check('valid_jsonl', true, `${events.length} lines parsed`);
  }

  // If parsing failed mid-stream, skip downstream structural checks (they
  // can't be meaningfully evaluated against partial data).
  if (parseFailureLine !== null) {
    emitter.summary({
      ok: false,
      extra: { checked: printed, exit_code: exitCode, failures },
    });
    return { ok: false, checks, failures };
  }

  // ── Check 3: every event has a `type` field that's a string ───────────────
  const typedEvents: Array<{ type: string; obj: Record<string, unknown> }> = [];
  let untypedLine: number | null = null;

  for (const e of events) {
    if (
      typeof e.parsed !== 'object' ||
      e.parsed === null ||
      Array.isArray(e.parsed)
    ) {
      untypedLine = e.lineNumber;
      break;
    }
    const obj = e.parsed as Record<string, unknown>;
    if (typeof obj.type !== 'string') {
      untypedLine = e.lineNumber;
      break;
    }
    typedEvents.push({ type: obj.type, obj });
  }

  if (untypedLine !== null) {
    check(
      'every_event_has_type',
      false,
      `line ${untypedLine} is not an object with a string \`type\` field`,
    );
  } else {
    check('every_event_has_type', true);
  }

  // ── Check 4: a terminal aoi:summary event is present ──────────────────────
  const last = typedEvents.at(-1);
  const hasTerminalSummary = last !== undefined && last.type === 'aoi:summary';

  if (!hasTerminalSummary) {
    check(
      'terminal_summary_present',
      false,
      last === undefined
        ? 'no events emitted'
        : `last event type was "${last.type}", expected "aoi:summary"`,
    );
    emitter.summary({
      ok: false,
      extra: { checked: printed, exit_code: exitCode, failures },
    });
    return { ok: false, checks, failures };
  }
  check('terminal_summary_present', true);

  // ── Check 5: the terminal aoi:summary has an `ok` field of type boolean ───
  const summary = last.obj;
  const okField = summary.ok;
  if (typeof okField !== 'boolean') {
    check(
      'summary_has_ok',
      false,
      `summary.ok is ${typeof okField === 'undefined' ? 'missing' : typeof okField}, expected boolean`,
    );
    emitter.summary({
      ok: false,
      extra: { checked: printed, exit_code: exitCode, failures },
    });
    return { ok: false, checks, failures };
  }
  check('summary_has_ok', true);

  // ── Check 6: summary.ok semantics ─────────────────────────────────────────
  if (okField === true) {
    check('summary_ok_true', true, 'summary.ok = true');
  } else {
    // ok:false is a *legitimate* terminal state (e.g. partial failure, doctor
    // checks failed). The lint considers it a clean failure only when the
    // process also exits non-zero.
    check(
      'summary_ok_true',
      true,
      'summary.ok = false (clean failure outcome reported)',
    );
  }

  // ── Check 7: exit code mirrors summary.ok ─────────────────────────────────
  const exitMatches =
    (okField === true && exitCode === 0) ||
    (okField === false && exitCode !== 0);

  if (exitMatches) {
    check(
      'exit_code_matches_summary',
      true,
      `exit code ${exitCode}, summary.ok = ${okField}`,
    );
  } else {
    check(
      'exit_code_matches_summary',
      false,
      `exit code ${exitCode} disagrees with summary.ok = ${okField} — agent retry logic that reads either signal in isolation will be wrong`,
    );
  }

  emitter.summary({
    ok: failures === 0,
    extra: {
      checked: printed,
      exit_code: exitCode,
      failures,
      events_observed: typedEvents.length,
    },
  });

  return { ok: failures === 0, checks, failures };
}

type RunResult = { stdout: string; stderr: string; exitCode: number };

function runCommand(
  cmd: string,
  args: ReadonlyArray<string>,
  opts: { cwd: string; timeoutMs: number },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args], {
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`command timed out after ${opts.timeoutMs}ms`));
    }, opts.timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });
  });
}
