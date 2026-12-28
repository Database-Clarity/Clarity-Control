import { ZodError } from 'zod';
import { HttpError, json } from './http.js';

/** What the caller is told about an error that ended its request. */
export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError)
    return json(
      {
        error: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      error.status,
    );
  console.error(
    'Worker request failed',
    error instanceof Error || error instanceof ZodError ? error.constructor.name : 'UnknownError',
    ...(error instanceof ZodError
      ? [
          {
            issueCount: error.issues.length,
            issueCodes: error.issues.map((issue) => issue.code),
          },
        ]
      : []),
  );
  return json(
    { error: error instanceof ZodError ? 'Invalid upstream data' : 'Internal server error' },
    502,
  );
}
