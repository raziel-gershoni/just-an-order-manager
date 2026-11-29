import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { breadTypes, orderItems } from '@/db/schema';
import { loadBreadSteps } from './bread-steps-db';
import type { BreadStep } from './bread-steps';
import type { PrintSheet } from './print-sheet';

/** One bread's "don't forget" steps as the kitchen screen shows them (plain JSON, it lives in the cached copy). */
export interface KitchenBreadSteps {
  breadTypeId: number;
  name: string;
  steps: BreadStep[];
}

/**
 * The stepped breads of each sheet, parallel to `sheets`. A sheet's breads are
 * the ones on its own orders (so cancelled, delivered and בהקדם orders follow
 * the sheet's rules), listed once each in catalogue order, and only those with
 * at least one step. A bread hidden since is still listed while its order is
 * on the sheet. Three queries for every day together, none when there are no orders.
 */
export async function stepsForSheets(groupId: number, sheets: PrintSheet[]): Promise<KitchenBreadSteps[][]> {
  const orderIds = [...new Set(sheets.flatMap((s) => s.orders.map((o) => o.id)))];
  if (orderIds.length === 0) return sheets.map(() => []);

  const items = await db
    .selectDistinct({ orderId: orderItems.orderId, breadTypeId: orderItems.breadTypeId })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds));
  const breadsOfOrder = new Map<number, number[]>();
  for (const it of items) breadsOfOrder.set(it.orderId, [...(breadsOfOrder.get(it.orderId) ?? []), it.breadTypeId]);

  const stepsByBread = await loadBreadSteps(groupId, [...new Set(items.map((i) => i.breadTypeId))]);
  if (stepsByBread.size === 0) return sheets.map(() => []);

  const breads = await db
    .select({ id: breadTypes.id, name: breadTypes.name })
    .from(breadTypes)
    .where(and(eq(breadTypes.groupId, groupId), inArray(breadTypes.id, [...stepsByBread.keys()])))
    .orderBy(asc(breadTypes.sortOrder), asc(breadTypes.id));

  return sheets.map((sheet) => {
    const onSheet = new Set(sheet.orders.flatMap((o) => breadsOfOrder.get(o.id) ?? []));
    return breads
      .filter((b) => onSheet.has(b.id))
      .map((b) => ({ breadTypeId: b.id, name: b.name, steps: stepsByBread.get(b.id)! }));
  });
}
