import { HttpException } from '@nestjs/common';

/** One problem with the request, e.g. `{ in: 'body', field: 'email', message: 'Already in use' }`. */
export interface FieldError {
  in: 'body' | 'query' | 'param' | 'header' | 'custom';
  /** Dotted path to the value: `email`, `items.0.quantity`. Empty for the whole body. */
  field: string;
  message: string;
}

/**
 * An error about specific fields of the request: a 400 (does not match the rules) or a 409
 * (already taken). The error filter lists them as `errors`, so a form can show each message
 * next to its field.
 */
export class FieldErrorsException extends HttpException {
  constructor(
    status: number,
    detail: string,
    readonly errors: FieldError[],
  ) {
    super(detail, status);
  }
}
