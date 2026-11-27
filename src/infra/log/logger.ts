import fs from 'node:fs';
import path from 'node:path';
import type { Redactor } from './redactor';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface Logger {
  log(level: LogLevel, scope: string, message: string, data?: Record<string, unknown>): void;
  child(scope: string): ScopedLogger;
}
export interface ScopedLogger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/**
 * JSON-lines log under `<dataDir>/logs/labeo-YYYY-MM-DD.log`. Every line is serialized first and then redacted as a
 * whole, so secrets inside nested data, error messages or stack traces are removed too.
 */
export function createFileLogger(opts: { readonly dir: string; readonly redactor: Redactor; readonly now?: () => Date; readonly echo?: boolean }): Logger {
  fs.mkdirSync(opts.dir, { recursive: true });
  const now = opts.now ?? (() => new Date());
  const write = (level: LogLevel, scope: string, message: string, data?: Record<string, unknown>) => {
    const t = now();
    const line = opts.redactor.redact(JSON.stringify({ t: t.toISOString(), level, scope, message, ...(data ? { data: serializable(data) } : {}) }));
    fs.appendFileSync(path.join(opts.dir, `labeo-${t.toISOString().slice(0, 10)}.log`), line + '\n');
    if (opts.echo) (level === 'error' ? console.error : console.log)(line);
  };
  const logger: Logger = {
    log: write,
    child: (scope) => ({
      debug: (m, d) => write('debug', scope, m, d),
      info: (m, d) => write('info', scope, m, d),
      warn: (m, d) => write('warn', scope, m, d),
      error: (m, d) => write('error', scope, m, d),
    }),
  };
  return logger;
}

function serializable(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v]));
}
