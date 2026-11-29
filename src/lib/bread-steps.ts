import { z } from 'zod/v4';
import { hasControlChars } from '@/lib/text-checks';

/**
 * A bread's "don't forget" steps: what to do and why. Pure and client-safe (no
 * @/db): the editor, the API route and the MCP tools all share these rules.
 */

export interface BreadStep {
  step: string;
  purpose: string;
}

export const MAX_BREAD_STEPS = 10;
export const MAX_STEP_LENGTH = 120;
export const MAX_PURPOSE_LENGTH = 200;

/** Shape only; the rules live in validateBreadSteps. */
export const breadStepsInputSchema = z.array(z.object({ step: z.string(), purpose: z.string() }));

export type BreadStepsError =
  | { code: 'too_many' }
  | { code: 'blank' | 'too_long' | 'control'; index: number; field: 'step' | 'purpose' };

const FIELDS = [
  ['step', MAX_STEP_LENGTH],
  ['purpose', MAX_PURPOSE_LENGTH],
] as const;

export function validateBreadSteps(
  input: BreadStep[]
): { ok: true; steps: BreadStep[] } | { ok: false; error: BreadStepsError; message: string } {
  if (input.length > MAX_BREAD_STEPS) {
    return {
      ok: false,
      error: { code: 'too_many' },
      message: `At most ${MAX_BREAD_STEPS} steps per bread`,
    };
  }
  const steps: BreadStep[] = [];
  for (let index = 0; index < input.length; index++) {
    const row = {
      step: input[index].step.trim(),
      purpose: input[index].purpose.trim(),
    };
    for (const [field, max] of FIELDS) {
      const value = row[field];
      const row1 = index + 1;
      if (!value) {
        return {
          ok: false,
          error: { code: 'blank', index, field },
          message: `Step ${row1}: ${field} is required`,
        };
      }
      if (value.length > max) {
        return {
          ok: false,
          error: { code: 'too_long', index, field },
          message: `Step ${row1}: ${field} is longer than ${max} characters`,
        };
      }
      if (hasControlChars(value)) {
        return {
          ok: false,
          error: { code: 'control', index, field },
          message: `Step ${row1}: ${field} contains a line break or control character`,
        };
      }
    }
    steps.push(row);
  }
  return { ok: true, steps };
}

/**
 * What the editor sends: rows that are entirely blank are dropped (an unused
 * empty row is not a mistake), a half-filled row still fails validation.
 */
export function draftToSave(
  rows: BreadStep[]
): { ok: true; steps: BreadStep[] } | { ok: false; error: BreadStepsError } {
  // Remember each kept row's place in the list the user sees, so a message
  // names that row and not its place among the rows that survived the filter.
  const keptAt: number[] = [];
  const kept = rows.filter((r, i) => {
    const used = r.step.trim() !== '' || r.purpose.trim() !== '';
    if (used) keptAt.push(i);
    return used;
  });
  const result = validateBreadSteps(kept);
  if (result.ok) return result;
  const { error } = result;
  return {
    ok: false,
    error: error.code === 'too_many' ? error : { ...error, index: keptAt[error.index] },
  };
}
