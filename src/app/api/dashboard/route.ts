import { withGroup, jsonResponse } from '@/lib/api-utils';
import { db } from '@/db';
import { orders, orderItems, customers, breadTypes, breadSizes, breadAdditions, orderItemAdditions, payments } from '@/db/schema';
import { eq, and, asc, sql, ne, inArray } from 'drizzle-orm';
import { addDaysStr, todayStr, upcomingHorizonStr } from '@/lib/date-utils';
import { formatItemLine } from '@/lib/order-display';
import { asapFirst, bakeDay, bakesOn, unansweredAsap } from '@/lib/asap';

async function enrichOrdersWithItems<T extends { id: number }>(orderRows: T[]) {
  const orderIds = orderRows.map((o) => o.id);
  if (orderIds.length === 0) return orderRows.map((o) => ({ ...o, items: [], totalQuantity: 0, itemsSummary: '' }));

  const allItems = await db
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      breadTypeName: breadTypes.name,
      sizeName: breadSizes.name,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .innerJoin(breadTypes, eq(orderItems.breadTypeId, breadTypes.id))
    .leftJoin(breadSizes, eq(orderItems.breadSizeId, breadSizes.id))
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(asc(orderItems.id));

  const itemIds = allItems.map((i) => i.id);
  const additionLinks = itemIds.length
    ? await db
        .select({ orderItemId: orderItemAdditions.orderItemId, name: breadAdditions.name })
        .from(orderItemAdditions)
        .innerJoin(breadAdditions, eq(orderItemAdditions.breadAdditionId, breadAdditions.id))
        .where(inArray(orderItemAdditions.orderItemId, itemIds))
        .orderBy(asc(breadAdditions.sortOrder))
    : [];
  const additionsByItem: Record<number, string[]> = {};
  for (const a of additionLinks) {
    if (!additionsByItem[a.orderItemId]) additionsByItem[a.orderItemId] = [];
    additionsByItem[a.orderItemId].push(a.name);
  }

  type ItemWithAdditions = typeof allItems[number] & { additions: string[] };
  const itemsMap: Record<number, ItemWithAdditions[]> = {};
  for (const item of allItems) {
    if (!itemsMap[item.orderId]) itemsMap[item.orderId] = [];
    itemsMap[item.orderId].push({ ...item, additions: additionsByItem[item.id] ?? [] });
  }

  return orderRows.map((o) => {
    const items = itemsMap[o.id] || [];
    return {
      ...o,
      items,
      totalQuantity: items.reduce((s, i) => s + i.quantity, 0),
      itemsSummary: items.map((i) => formatItemLine(i.quantity, i.breadTypeName, i.sizeName, i.additions)).join(', '),
    };
  });
}

export const GET = withGroup(async (_request, _auth, groupId) => {
  const today = todayStr();
  const weekEnd = upcomingHorizonStr();
  const tomorrow = addDaysStr(today, 1);

  // Today's orders: everything baking today. An answered בהקדם order bakes the day
  // after its mixing day, so it is here (first, oldest first) and unanswered ones are not.
  const todayOrderRows = await db
    .select({
      id: orders.id,
      status: orders.status,
      paid: orders.paid,
      isRecurring: orders.isRecurring,
      isDelivery: orders.isDelivery,
      notes: orders.notes,
      deliveryType: orders.deliveryType,
      deliveryDate: orders.deliveryDate,
      mixingDay: sql<string | null>`(${orders.mixingDay})::text`,
      customerName: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(
      and(
        eq(orders.groupId, groupId),
        ne(orders.status, 'cancelled'),
        bakesOn(today)
      )
    )
    .orderBy(asapFirst, asc(orders.id));

  const todayOrders = await enrichOrdersWithItems(todayOrderRows);

  // The בהקדם orders nobody has answered yet: their own group above today
  const asapOrderRows = await db
    .select({
      id: orders.id,
      status: orders.status,
      paid: orders.paid,
      isRecurring: orders.isRecurring,
      isDelivery: orders.isDelivery,
      notes: orders.notes,
      deliveryType: orders.deliveryType,
      deliveryDate: orders.deliveryDate,
      mixingDay: sql<string | null>`(${orders.mixingDay})::text`,
      customerName: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(eq(orders.groupId, groupId), unansweredAsap()))
    .orderBy(asc(orders.id));
  const asapOrders = await enrichOrdersWithItems(asapOrderRows);

  // Upcoming orders
  const upcomingOrderRows = await db
    .select({
      id: orders.id,
      deliveryDate: orders.deliveryDate,
      mixingDay: sql<string | null>`(${orders.mixingDay})::text`,
      status: orders.status,
      isRecurring: orders.isRecurring,
      isDelivery: orders.isDelivery,
      customerName: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(
      and(
        eq(orders.groupId, groupId),
        sql`${bakeDay} between ${tomorrow}::date and ${weekEnd}::date`,
        ne(orders.status, 'cancelled')
      )
    )
    .orderBy(asc(bakeDay), asc(orders.id));

  const upcomingOrders = await enrichOrdersWithItems(upcomingOrderRows);

  // Pending count
  const [pendingResult] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(orders)
    .where(and(eq(orders.groupId, groupId), eq(orders.status, 'pending')));

  // Customers with debt
  const customersWithDebt = await db
    .select({
      customerId: payments.customerId,
      customerName: customers.name,
      balance: sql<string>`SUM(${payments.amount})`,
    })
    .from(payments)
    .innerJoin(customers, eq(payments.customerId, customers.id))
    .where(eq(payments.groupId, groupId))
    .groupBy(payments.customerId, customers.name)
    .having(sql`SUM(${payments.amount}) < 0`)
    // Biggest debt first.
    .orderBy(asc(sql`SUM(${payments.amount})`), asc(customers.name), asc(payments.customerId));

  const totalPendingLoaves = todayOrders.reduce((s, o) => s + o.totalQuantity, 0);

  return jsonResponse({
    today,
    todayOrders,
    asapOrders,
    upcomingOrders,
    pendingCount: pendingResult.count,
    customersWithDebt,
    totalPendingLoaves,
  });
});
