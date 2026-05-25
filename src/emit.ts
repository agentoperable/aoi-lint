/**
 * AOI event emitter. Keeps every event on its own line, compact, with a
 * predictable type discriminator. Designed to be drop-in for any AOI-CLI
 * source; this is also the pattern aoi-cli-sdk-ts will eventually formalize.
 */

export type AoiEvent = {
  readonly type: string;
  readonly [key: string]: unknown;
};

export class Emitter {
  #out: NodeJS.WriteStream;
  #counts = { events: 0, warnings: 0, errors: 0 };

  constructor(out: NodeJS.WriteStream = process.stdout) {
    this.#out = out;
    // Pipe-close handling: a downstream consumer hanging up should not produce
    // an EPIPE stack trace, just a clean exit.
    out.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EPIPE') process.exit(141);
      throw err;
    });
  }

  emit(event: AoiEvent): void {
    if (event.type === 'aoi:warning') this.#counts.warnings += 1;
    if (event.type === 'aoi:error') this.#counts.errors += 1;
    this.#counts.events += 1;
    this.#out.write(JSON.stringify(event) + '\n');
  }

  meta(opts: {
    tool: string;
    toolVersion: string;
    schemaName: string;
    schemaVersion: string;
    command: string;
    extra?: Record<string, unknown>;
  }): void {
    this.emit({
      type: 'aoi:meta',
      tool: opts.tool,
      tool_version: opts.toolVersion,
      aoi_version: '0.2',
      schema_name: opts.schemaName,
      schema_version: opts.schemaVersion,
      command: opts.command,
      ...(opts.extra ?? {}),
    });
  }

  check(opts: {
    name: string;
    ok: boolean;
    severity?: 'info' | 'warn' | 'error';
    detail?: string;
  }): void {
    this.emit({
      type: 'aoi:check',
      name: opts.name,
      ok: opts.ok,
      severity: opts.severity ?? (opts.ok ? 'info' : 'error'),
      ...(opts.detail !== undefined ? { detail: opts.detail } : {}),
    });
  }

  summary(opts: {
    ok: boolean;
    extra?: Record<string, unknown>;
  }): void {
    this.emit({
      type: 'aoi:summary',
      ok: opts.ok,
      count: this.#counts.events + 1, // +1 for the summary itself
      error_count: this.#counts.errors,
      warning_count: this.#counts.warnings,
      ...(opts.extra ?? {}),
    });
  }
}
