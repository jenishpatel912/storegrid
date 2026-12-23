import {
  type ArgumentMetadata,
  HttpStatus,
  Injectable,
  StandardSchemaValidationPipe,
  type StandardSchemaValidationPipeOptions,
} from '@nestjs/common';
import { type FieldError, FieldErrorsException } from './field-errors.exception.js';

// The issue type of the Standard Schema spec, taken from Nest so we need no extra package.
type Issue = Parameters<
  NonNullable<StandardSchemaValidationPipeOptions['exceptionFactory']>
>[0][number];
type PathSegment = NonNullable<Issue['path']>[number];

/** Thrown when a request does not match its schema: a 400 listing every problem. */
export class RequestValidationException extends FieldErrorsException {
  constructor(errors: FieldError[]) {
    super(HttpStatus.BAD_REQUEST, 'The request is not valid.', errors);
  }
}

/** Issues from the schema library, before we know where in the request they were found. */
class SchemaIssues extends Error {
  constructor(readonly issues: readonly Issue[]) {
    super('schema issues');
  }
}

/**
 * Validates every parameter that declares a schema: `@Body({ schema })`, `@Param('id', { schema })`.
 * Same as Nest's pipe, but it reports each problem with its place in the request, so a form can
 * show the message next to the right field. Request schemas use `z.strictObject()`: an unknown field
 * (a typo like `pasword`) is an error, not silently dropped.
 */
@Injectable()
export class ValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({ exceptionFactory: (issues) => new SchemaIssues(issues) });
  }

  override async transform<T>(value: T, metadata: ArgumentMetadata): Promise<T> {
    try {
      return await super.transform(value, metadata);
    } catch (error) {
      if (!(error instanceof SchemaIssues)) throw error;
      throw new RequestValidationException(
        error.issues.map((issue) => ({
          in: metadata.type,
          field: [metadata.data, ...(issue.path ?? []).map(pathKey)]
            .filter((part) => part !== undefined && part !== '')
            .join('.'),
          message: issue.message,
        })),
      );
    }
  }
}

function pathKey(segment: PathSegment): string {
  return String(typeof segment === 'object' ? segment.key : segment);
}
