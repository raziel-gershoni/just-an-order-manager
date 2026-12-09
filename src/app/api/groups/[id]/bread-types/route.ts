import { withAuth, jsonResponse, errorResponse } from '@/lib/api-utils';
import { db } from '@/db';
import { breadTypes, breadSizes, breadTypeSizes, breadAdditions, breadTypeAdditions } from '@/db/schema';
import { eq, asc, inArray } from 'drizzle-orm';
import { z } from 'zod/v4';
import { createBreadType } from '@/lib/catalog-writes';

function getGroupId(url: string): number {
  const parts = new URL(url).pathname.split('/');
  const idx = parts.indexOf('groups');
  return Number(parts[idx + 1]);
}

export const GET = withAuth(async (request, auth) => {
  const groupId = getGroupId(request.url);
  const membership = auth.memberships.find((m) => m.groupId === groupId);
  if (!membership) return errorResponse('Not a member', 403);

  const types = await db
    .select()
    .from(breadTypes)
    .where(eq(breadTypes.groupId, groupId))
    .orderBy(asc(breadTypes.sortOrder));

  const typeIds = types.map((t) => t.id);
  const links = typeIds.length
    ? await db
        .select({
          breadTypeId: breadTypeSizes.breadTypeId,
          breadSizeId: breadSizes.id,
          name: breadSizes.name,
          weightGrams: breadSizes.weightGrams,
          price: breadSizes.price,
          isDefault: breadSizes.isDefault,
          isActive: breadSizes.isActive,
          sortOrder: breadSizes.sortOrder,
          priceOverride: breadTypeSizes.priceOverride,
          junctionSortOrder: breadTypeSizes.sortOrder,
        })
        .from(breadTypeSizes)
        .innerJoin(breadSizes, eq(breadTypeSizes.breadSizeId, breadSizes.id))
        .where(inArray(breadTypeSizes.breadTypeId, typeIds))
        .orderBy(asc(breadTypeSizes.sortOrder), asc(breadSizes.sortOrder))
    : [];

  const enabledByType: Record<number, typeof links> = {};
  for (const link of links) {
    if (!enabledByType[link.breadTypeId]) enabledByType[link.breadTypeId] = [];
    enabledByType[link.breadTypeId].push(link);
  }

  // Additions opt-in per type
  const additionLinks = typeIds.length
    ? await db
        .select({
          breadTypeId: breadTypeAdditions.breadTypeId,
          breadAdditionId: breadAdditions.id,
          name: breadAdditions.name,
          isActive: breadAdditions.isActive,
          junctionSortOrder: breadTypeAdditions.sortOrder,
        })
        .from(breadTypeAdditions)
        .innerJoin(breadAdditions, eq(breadTypeAdditions.breadAdditionId, breadAdditions.id))
        .where(inArray(breadTypeAdditions.breadTypeId, typeIds))
        .orderBy(asc(breadTypeAdditions.sortOrder), asc(breadAdditions.sortOrder))
    : [];

  const additionsByType: Record<number, typeof additionLinks> = {};
  for (const l of additionLinks) {
    if (!additionsByType[l.breadTypeId]) additionsByType[l.breadTypeId] = [];
    additionsByType[l.breadTypeId].push(l);
  }

  const breadTypesWithSizes = types.map((t) => ({
    ...t,
    enabledSizes: (enabledByType[t.id] ?? []).map((l) => ({
      id: l.breadSizeId,
      name: l.name,
      weightGrams: l.weightGrams,
      price: l.price,
      priceOverride: l.priceOverride,
      isActive: l.isActive,
    })),
    enabledAdditions: (additionsByType[t.id] ?? []).map((l) => ({
      id: l.breadAdditionId,
      name: l.name,
      isActive: l.isActive,
    })),
  }));

  return jsonResponse({ breadTypes: breadTypesWithSizes });
});

const createBreadTypeSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(1000).optional(),
});

export const POST = withAuth(async (request, auth) => {
  const groupId = getGroupId(request.url);
  const membership = auth.memberships.find((m) => m.groupId === groupId);
  if (!membership) return errorResponse('Not a member', 403);
  if ((membership.role === 'baker' || membership.role === 'driver')) {
    return errorResponse('Bakers cannot manage bread types', 403);
  }

  const body = await request.json();
  const parsed = createBreadTypeSchema.safeParse(body);
  if (!parsed.success) return errorResponse(parsed.error.message);

  const created = await createBreadType(groupId, {
    name: parsed.data.name,
    description: parsed.data.description,
  });
  if (!created.ok) return errorResponse(created.error, created.status);

  const [breadType] = await db.select().from(breadTypes).where(eq(breadTypes.id, created.breadTypeId)).limit(1);
  const sizeLinks = await db
    .select({
      id: breadSizes.id,
      name: breadSizes.name,
      weightGrams: breadSizes.weightGrams,
      price: breadSizes.price,
      priceOverride: breadTypeSizes.priceOverride,
      isActive: breadSizes.isActive,
    })
    .from(breadTypeSizes)
    .innerJoin(breadSizes, eq(breadTypeSizes.breadSizeId, breadSizes.id))
    .where(eq(breadTypeSizes.breadTypeId, breadType.id))
    .orderBy(asc(breadTypeSizes.sortOrder), asc(breadSizes.id));
  const additionLinks = await db
    .select({ id: breadAdditions.id, name: breadAdditions.name, isActive: breadAdditions.isActive })
    .from(breadTypeAdditions)
    .innerJoin(breadAdditions, eq(breadTypeAdditions.breadAdditionId, breadAdditions.id))
    .where(eq(breadTypeAdditions.breadTypeId, breadType.id))
    .orderBy(asc(breadTypeAdditions.sortOrder), asc(breadAdditions.id));

  return jsonResponse(
    { breadType: { ...breadType, enabledSizes: sizeLinks, enabledAdditions: additionLinks } },
    201
  );
});
