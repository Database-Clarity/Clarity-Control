import { z } from 'zod';
import { tooltipSchema, type Tooltip } from '@clarity/core';
import { readSaveResult, throwRefusal, type Change, type SaveResult } from '../api';
import { apiRequest, failure, UnauthorizedError } from '../apiAuth';
import { assertNoGlobalAggregates } from '../globalsFlag';
import { postSave } from './notedSave';

const planSchema = z.object({ proof: z.string(), payload: z.string() });
const filesSchema = z.object({ files: z.array(z.object({ raw: z.string() })) });
const encoder = new TextEncoder();

export async function atomicSave(
  parts: Change[][],
  message: string,
  noTranslationImpact: boolean,
  beforeWrite: () => void,
  beforeLand: (tooltips: Tooltip[]) => Promise<void>,
  onSafe: (safe: boolean) => void,
): Promise<SaveResult> {
  const hashes = parts.flatMap((changes) => changes.map(({ hash }) => hash));
  assertNoGlobalAggregates(hashes);
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(hashes)));
  const set = btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  const postPlan = (input: object) =>
    apiRequest('/save?phase=plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phase: 'plan', ...input }),
    });
  for (let i = 0; i < 3; i++) {
    const attempt = crypto.randomUUID();
    beforeWrite();
    const plans = await Promise.all(
      parts.map(async (changes) => {
        const response = await postPlan({
          changes,
          message,
          noTranslationImpact,
          attempt,
          set,
        });
        if (response.status === 409) return readSaveResult(response);
        if (!response.ok) {
          await throwRefusal(response);
          try {
            await failure(response);
          } catch (error) {
            if (error instanceof UnauthorizedError) throw error;
            const names = changes.map(({ hash }) => hash).join(', ');
            throw new Error(
              `Could not validate tooltip ${names}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        return planSchema.parse(await response.json());
      }),
    );
    const error = plans.find((plan) => 'kind' in plan);
    if (error && 'kind' in error) return error;
    const tooltips = plans.flatMap((plan) => {
      if ('kind' in plan) return [];
      return filesSchema
        .parse(JSON.parse(plan.payload))
        .files.map(({ raw }) => tooltipSchema.parse(JSON.parse(raw)));
    });
    if (
      tooltips.length !== hashes.length ||
      tooltips.some(({ hash }, index) => hash !== hashes[index])
    )
      throw new Error('Save plan did not return the requested tooltips');
    beforeWrite();
    await beforeLand(tooltips);
    beforeWrite();
    const land = JSON.stringify({ phase: 'land', parts: plans });
    // Only this last request writes anything, so only now the page may close.
    const result = await readSaveResult(await postSave('/save?phase=land', land, hashes, onSafe));
    if (result.kind !== 'retry' || result.error !== 'Save inputs moved; prepare the save again')
      return result;
  }
  return { kind: 'retry', error: 'Save inputs kept moving; retry from your drafts' };
}
