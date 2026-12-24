import type { z } from 'zod';
import type { ValidationKind } from './jsonValidation';

/** The schemas a worker checks, by identity: callers cannot bypass a check with just a URL. */
export const workerChecked = new WeakMap<z.ZodType, ValidationKind>();
