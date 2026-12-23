import { ConsoleLogger, type ConsoleLoggerOptions } from '@nestjs/common';
import { ClsServiceManager } from 'nestjs-cls';

/** Field names whose values never reach the logs, at any depth. */
const SECRET_FIELDS = [
  'password',
  'passwordHash',
  'token',
  'refreshToken',
  'authorization',
  'cookie',
];

/**
 * Nest's logger, plus the request id on every line written while handling a request.
 * Production writes one JSON object per line (for log tools to search: `requestId = "..."`);
 * development writes readable text.
 */
export class AppLogger extends ConsoleLogger {
  constructor(options: { json: boolean }) {
    super({ json: options.json, redact: SECRET_FIELDS } satisfies ConsoleLoggerOptions);
  }

  protected override getJsonLogObject(
    ...args: Parameters<ConsoleLogger['getJsonLogObject']>
  ): ReturnType<ConsoleLogger['getJsonLogObject']> {
    const object = super.getJsonLogObject(...args);
    const requestId = currentRequestId();
    return requestId === undefined ? object : { ...object, requestId };
  }

  protected override formatContext(context: string): string {
    const requestId = currentRequestId();
    const text = super.formatContext(context);
    return requestId === undefined ? text : `${text}(${requestId}) `;
  }
}

/** Read from the request context directly: the logger is created before dependency injection. */
function currentRequestId(): string | undefined {
  const cls = ClsServiceManager.getClsService();
  return cls.isActive() ? cls.getId() : undefined;
}
