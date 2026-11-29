import { db } from '@/db';
import { breadTypeSteps, breadTypes } from '@/db/schema';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { BreadStep } from '@/lib/bread-steps';

/**
 * The steps of the given breads, scoped to the bakery: a bread id of another
 * group yields nothing. Breads without steps are left out of the map.
 */
export async function loadBreadSteps(
  groupId: number,
  breadTypeIds: number[]
): Promise<Map<number, BreadStep[]>> {
  const out = new Map<number, BreadStep[]>();
  if (breadTypeIds.length === 0) return out;
  const rows = await db
    .select({
      breadTypeId: breadTypeSteps.breadTypeId,
      step: breadTypeSteps.step,
      purpose: breadTypeSteps.purpose,
    })
    .from(breadTypeSteps)
    .innerJoin(breadTypes, eq(breadTypes.id, breadTypeSteps.breadTypeId))
    .where(and(eq(breadTypes.groupId, groupId), inArray(breadTypeSteps.breadTypeId, breadTypeIds)))
    .orderBy(asc(breadTypeSteps.breadTypeId), asc(breadTypeSteps.sortOrder), asc(breadTypeSteps.id));
  for (const r of rows) {
    const list = out.get(r.breadTypeId) ?? [];
    list.push({ step: r.step, purpose: r.purpose });
    out.set(r.breadTypeId, list);
  }
  return out;
}
