import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { STATUS_CODES } from 'node:http';
import { ClsService } from 'nestjs-cls';
import { type FieldError, FieldErrorsException } from './field-errors.exception.js';

/** The error body of every response: RFC 9457 "problem details", plus our two extra fields. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  requestId: string;
  errors?: FieldError[];
}

/**
 * Turns every error into one shape, so the frontend handles errors in one place.
 * Errors we did not expect become a 500 that tells the caller nothing about our internals (stack
 * traces and SQL help attackers, not users); the full error goes to the log with the request id.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  constructor(private readonly cls: ClsService) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const problem = this.toProblem(exception);

    if (problem.status >= 500) this.logger.error(exception);
    // Streaming responses may fail after the headers went out: then the connection is all we have.
    if (res.headersSent) {
      res.end();
      return;
    }
    // 503 is always "try again later" (overload, the database down): say when (RFC 9110, s10.2.3).
    if (problem.status === 503) res.setHeader('Retry-After', '1');
    res.status(problem.status).type('application/problem+json').json(problem);
  }

  private toProblem(exception: unknown): ProblemDetails {
    const requestId = this.cls.getId() ?? 'none';

    if (!(exception instanceof HttpException)) {
      return problem(HttpStatus.INTERNAL_SERVER_ERROR, 'An unexpected error occurred.', requestId);
    }
    const status = exception.getStatus();
    if (status >= 500) {
      // Our own 5xx (e.g. 503) can say what is down, but never more than its message.
      return problem(status, exception.message, requestId);
    }
    const result = problem(status, detailOf(exception), requestId);
    if (exception instanceof FieldErrorsException) result.errors = exception.errors;
    return result;
  }
}

function problem(status: number, detail: string, requestId: string): ProblemDetails {
  // "about:blank" (RFC 9457, s4.2.1): no extra meaning beyond the HTTP status itself.
  return { type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, detail, requestId };
}

/** Nest's exceptions carry a message as a string, a list, or inside an object. */
function detailOf(exception: HttpException): string {
  const body = exception.getResponse();
  if (typeof body === 'string') return body;
  const message = (body as { message?: unknown }).message;
  if (typeof message === 'string') return message;
  if (Array.isArray(message)) return message.join('; ');
  return exception.message;
}
