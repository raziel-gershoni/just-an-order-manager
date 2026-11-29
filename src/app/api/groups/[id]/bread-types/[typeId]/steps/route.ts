import { withAuth, jsonResponse, errorResponse } from '@/lib/api-utils';
import { breadStepsInputSchema, validateBreadSteps } from '@/lib/bread-steps';
import { saveBreadSteps } from '@/lib/catalog-writes';
import { z } from 'zod/v4';

function parsePath(url: string): { groupId: number; typeId: number } {
  const parts = new URL(url).pathname.split('/');
  const gIdx = parts.indexOf('groups');
  const tIdx = parts.indexOf('bread-types');
  return {
    groupId: Number(parts[gIdx + 1]),
    typeId: Number(parts[tIdx + 1]),
  };
}

const bodySchema = z.object({ steps: breadStepsInputSchema });

/** Replaces a bread's "don't forget" steps. Any member may save, like the recipe. */
export const PUT = withAuth(async (request, auth) => {
  const { groupId, typeId } = parsePath(request.url);
  if (!auth.memberships.some((m) => m.groupId === groupId)) {
    return errorResponse('Not a member', 403);
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    console.warn('[bread-steps] unreadable body', { groupId, typeId });
    return errorResponse('Invalid JSON body', 400);
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return errorResponse('Body must be { steps: [{ step, purpose }] }', 400);

  try {
    const result = await saveBreadSteps(groupId, typeId, parsed.data.steps);
    if (!result.ok) return errorResponse(result.error, result.status);
    // saveBreadSteps validated these already; this is the trimmed list it stored.
    const checked = validateBreadSteps(parsed.data.steps);
    return jsonResponse({ ok: true, steps: checked.ok ? checked.steps : [] });
  } catch (error) {
    console.error(`[bread-steps] save failed (group ${groupId}, type ${typeId}):`, error);
    return errorResponse('Saving the steps failed', 500);
  }
});
