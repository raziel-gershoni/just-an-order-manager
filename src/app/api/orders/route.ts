import { withGroup, jsonResponse, errorResponse } from '@/lib/api-utils';
import { db } from '@/db';
import { israelDay } from '@/db/israel-day';
import { orders, orderItems, customers, breadTypes, breadSizes, breadAdditions, orderItemAdditions, orderStatusEnum } from '@/db/schema';
import { eq, and, asc, desc, gte, lte, inArray, notInArray, sql } from 'drizzle-orm';
import { formatItemLine, formatItemLabel, formatStaffItemLabel } from '@/lib/order-display';
import { z } from 'zod/v4';
import { addDaysStr, resolveDeliveryDate, todayStr } from '@/lib/date-utils';
import { bakeDay } from '@/lib/asap';
import { notifyNewOrder, notifyCustomerWhatsApp } from '@/lib/notifications';
import { totalMessageSend, paymentPhoneOf, totalText } from '@/lib/customer-whatsapp';
import { getNotifiablePhones } from '@/lib/customer-phones';
import { priceOrderForWrite, orderTotalFromGoods } from '@/lib/order-pricing';
import { resolveAndPriceOrderLines } from '@/lib/order-lines';
import { claimDraft, releaseDraft, attachDraftOrder } from '@/lib/order-drafts';
import { removeOrderButtonAfterResponse } from '@/lib/wa-order-button';
import { checkOrderSchedule, scheduleError } from '@/lib/order-schedule';
import { mixingAnswersToday, restDays } from '@/lib/rest-days';

export const GET = withGroup(async (request, _auth, groupId) => {
  const url = new URL(request.url);
  const statusParam = url.searchParams.get('status');
  const status = orderStatusEnum.enumValues.find((s) => s === statusParam) ?? null;
  // Not one of the statuses: say so, rather than let Postgres reject the enum.
  if (statusParam && !status) return errorResponse('Unknown status', 400);
  const active = url.searchParams.get('active');
  const dateFrom = url.searchParams.get('dateFrom');
  const dateTo = url.searchParams.get('dateTo');
  const customerId = url.searchParams.get('customerId');

  const conditions = [eq(orders.groupId, groupId)];
  if (status) conditions.push(eq(orders.status, status));
  if (active === 'true') conditions.push(notInArray(orders.status, ['delivered', 'cancelled']));
  if (dateFrom) conditions.push(gte(orders.deliveryDate, dateFrom));
  if (dateTo) conditions.push(lte(orders.deliveryDate, dateTo));
  if (customerId) conditions.push(eq(orders.customerId, Number(customerId)));

  // A list of open orders reads soonest first, the next one to bake on top.
  // Any list with finished orders in it (history, a customer's orders, the
  // "all" tab) reads latest first; an ASAP order nobody has answered yet, which
  // has no baking day, sits at the day it was written. Sorted oldest first,
  // those lists opened on the first weeks of the business, and a client
  // showing the first ten showed a regular's ten oldest orders.
  const openOnly = active === 'true' || (status != null && status !== 'delivered' && status !== 'cancelled');
  const ordering = openOnly
    ? [asc(bakeDay), desc(orders.createdAt), desc(orders.id)]
    : [sql`coalesce(${bakeDay}, ${israelDay(orders.createdAt)}) desc`, desc(orders.createdAt), desc(orders.id)];

  // Get orders
  const orderRows = await db
    .select({
      id: orders.id,
      deliveryType: orders.deliveryType,
      deliveryDate: orders.deliveryDate,
      mixingDay: sql<string | null>`(${orders.mixingDay})::text`,
      status: orders.status,
      paid: orders.paid,
      isRecurring: orders.isRecurring,
      isDelivery: orders.isDelivery,
      notes: orders.notes,
      createdAt: orders.createdAt,
      customerName: customers.name,
      customerId: customers.id,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(...conditions))
    .orderBy(...ordering);

  // Get items for all these orders
  const orderIds = orderRows.map((o) => o.id);
  type ItemRow = { id: number; orderId: number; breadTypeName: string; sizeName: string | null; quantity: number; pricePerUnit: string | null; additions: string[] };
  const itemsMap: Record<number, ItemRow[]> = {};

  if (orderIds.length > 0) {
    const allItems = await db
      .select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        breadTypeName: breadTypes.name,
        sizeName: breadSizes.name,
        quantity: orderItems.quantity,
        pricePerUnit: orderItems.pricePerUnit,
      })
      .from(orderItems)
      .innerJoin(breadTypes, eq(orderItems.breadTypeId, breadTypes.id))
      .leftJoin(breadSizes, eq(orderItems.breadSizeId, breadSizes.id))
      .where(inArray(orderItems.orderId, orderIds))
      .orderBy(asc(orderItems.id));

    // Fetch additions for these item ids; group by orderItemId
    const itemIds = allItems.map((i) => i.id);
    const additionLinks = itemIds.length
      ? await db
          .select({
            orderItemId: orderItemAdditions.orderItemId,
            name: breadAdditions.name,
            sortOrder: breadAdditions.sortOrder,
          })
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

    for (const item of allItems) {
      if (!itemsMap[item.orderId]) itemsMap[item.orderId] = [];
      itemsMap[item.orderId].push({
        id: item.id,
        orderId: item.orderId,
        breadTypeName: item.breadTypeName,
        sizeName: item.sizeName,
        quantity: item.quantity,
        pricePerUnit: item.pricePerUnit,
        additions: additionsByItem[item.id] ?? [],
      });
    }
  }

  const result = orderRows.map((o) => {
    const items = itemsMap[o.id] || [];
    return {
      ...o,
      items,
      totalQuantity: items.reduce((s, i) => s + i.quantity, 0),
      itemsSummary: items.map((i) => formatItemLine(i.quantity, i.breadTypeName, i.sizeName, i.additions)).join(', '),
    };
  });

  // The grouped lists place orders by baking day, against the server's day.
  return jsonResponse({ orders: result, today: todayStr() });
});

const itemSchema = z.object({
  breadTypeId: z.number().int().positive(),
  breadSizeId: z.number().int().positive(),
  breadAdditionIds: z.array(z.number().int().positive()).optional(),
  quantity: z.number().int().positive().default(1),
  additionsCharged: z.boolean().nullable().optional(), // null/undefined = inherit order default
});

const createOrderSchema = z.object({
  customerId: z.number().int().positive(),
  deliveryType: z.enum(['weekly', 'shabbat', 'specific_date', 'asap']),
  deliveryDate: z.string().optional(),
  items: z.array(itemSchema).min(1),
  notes: z.string().max(1000).optional(),
  totalOverride: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
  isDelivery: z.boolean().optional(),
  deliveryFee: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  isRecurring: z.boolean().optional(),
  dealsEnabled: z.boolean().optional(),
  additionsCharged: z.boolean().optional(),
  notifyCustomer: z.boolean().optional(),
  draftId: z.string().min(1).max(21).optional(),
});

export const POST = withGroup(async (request, auth, groupId) => {
  const role = auth.memberships.find((m) => m.groupId === groupId)?.role;
  if (role === 'driver') return errorResponse('Forbidden', 403);

  const body = await request.json();
  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) return errorResponse(parsed.error.message);

  const { customerId, deliveryType, deliveryDate, items, notes, totalOverride, isDelivery, deliveryFee, isRecurring, dealsEnabled, additionsCharged, notifyCustomer, draftId } = parsed.data;
  const chargeAdd = additionsCharged ?? true;

  // Verify customer
  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), eq(customers.groupId, groupId)))
    .limit(1);
  if (!customer) return errorResponse('Customer not found', 404);

  // Resolve + validate + price every line through the shared write-path helper.
  const priced = await resolveAndPriceOrderLines(groupId, items, chargeAdd);
  if (!priced.ok) return errorResponse(priced.error, priced.status);
  const engineLines = priced.lines.map((l) => l.writeLine);

  // Compute the bulk-priced goods total + breakdown to freeze onto the order.
  const dealsOn = dealsEnabled ?? true;
  const effectiveFee = isDelivery && deliveryFee ? Number(deliveryFee) : 0;
  const pricing = await priceOrderForWrite(groupId, engineLines, {
    dealsEnabled: dealsOn,
    deliveryFee: effectiveFee,
    totalOverride: totalOverride ? Number(totalOverride) : null,
    surcharge: priced.surcharge,
  });

  const resolvedDate = resolveDeliveryDate(deliveryType, deliveryDate);

  // Before the draft is claimed, so a refused save leaves the draft usable.
  const schedule = checkOrderSchedule({ deliveryType, deliveryDate: resolvedDate, isRecurring: isRecurring ?? false });
  if (!schedule.ok) return errorResponse(scheduleError(schedule.code), 400);

  // A draft read from a message becomes one order only: the claim is a single
  // conditional update, so a second save (a re-opened link, a double tap) gets
  // a 409 instead of a second order and a second WhatsApp to the customer.
  const claimed = draftId ? await claimDraft(draftId, groupId) : null;
  if (draftId && !claimed) return errorResponse('Draft already used', 409);

  // Create order
  let order;
  try {
    [order] = await db
      .insert(orders)
      .values({
        groupId,
        customerId,
        deliveryType,
        deliveryDate: resolvedDate,
        notes,
        totalOverride: totalOverride || null,
        isDelivery: isDelivery ?? false,
        deliveryFee: (isDelivery && deliveryFee) ? deliveryFee : '0',
        isRecurring: isRecurring ?? false,
        dealsEnabled: dealsOn,
        additionsCharged: chargeAdd,
        goodsSnapshot: pricing.goods.toFixed(2),
        pricingBreakdown: pricing.rows,
      })
      .returning();
  } catch (e) {
    if (draftId) {
      await releaseDraft(draftId).catch((e2) =>
        console.error('[order-draft] release failed', { draftId, error: String(e2) })
      );
    }
    throw e;
  }
  if (draftId) {
    await attachDraftOrder(draftId, order.id).catch((e) =>
      console.error('[order-draft] attach failed', { draftId, orderId: order.id, error: String(e) })
    );
    if (claimed?.chatMessageId) await removeOrderButtonAfterResponse(claimed.chatMessageId);
  }

  // Insert the items now that we have the order id (lines stay in input order).
  const insertedItems = await db
    .insert(orderItems)
    .values(
      priced.lines.map((l) => ({
        orderId: order.id,
        breadTypeId: l.breadTypeId,
        breadSizeId: l.breadSizeId,
        quantity: l.quantity,
        pricePerUnit: l.pricePerUnit,
        additionsCharged: l.additionsCharged,
      }))
    )
    .returning();

  // Persist additions per inserted item
  const additionInserts: { orderItemId: number; breadAdditionId: number }[] = [];
  for (let i = 0; i < priced.lines.length; i++) {
    for (const aid of priced.lines[i].breadAdditionIds) {
      additionInserts.push({ orderItemId: insertedItems[i].id, breadAdditionId: aid });
    }
  }
  if (additionInserts.length > 0) {
    await db.insert(orderItemAdditions).values(additionInserts);
  }

  // Notification labels are built straight from the resolved lines — no re-fetch,
  // one shared formatter. Staff = with weight (baker); customer = name only.
  const staffItems = priced.lines.map((l) => ({
    breadTypeName: formatStaffItemLabel(l.breadTypeName, l.breadSizeName, l.weightGrams, l.additionNames),
    quantity: l.quantity,
  }));

  // A בהקדם order is asked לישה / אפייה on its own new-order message, with the
  // answers allowed today. A failed rest-day read sends the message without the row.
  let asapAsk: { mix: boolean; bake: boolean } | undefined;
  if (deliveryType === 'asap' && resolvedDate === null) {
    try {
      const today = todayStr();
      asapAsk = mixingAnswersToday(today, await restDays(groupId, addDaysStr(today, -1), addDaysStr(today, 1)));
    } catch (err) {
      console.error('[asap-question] rest days unreadable, new order sent without the question', { orderId: order.id }, err);
    }
  }
  await notifyNewOrder(groupId, order.id, {
    customerName: customer.name,
    items: staffItems,
    deliveryDate: resolvedDate,
    notes: notes ?? null,
    asapAsk,
  });

  // WhatsApp notification to customer — name only, no weight, to notifiable phones.
  // The order is saved: a failure here is logged, never answered as an error
  // (a retry of the request would create the order twice).
  if (notifyCustomer !== false) {
    try {
      const phones = await getNotifiablePhones(customer.id);
      if (phones.length > 0) {
        const itemsSummary = priced.lines
          .map((l) => `${l.quantity} ${formatItemLabel(l.breadTypeName, l.breadSizeName, l.additionNames)}`)
          .join(', ');
        // The total from the price just frozen onto the order, by the same rule as a read.
        const total = totalText(orderTotalFromGoods(order, pricing.goods));
        const send = totalMessageSend({ kind: 'received', items: itemsSummary, total }, await paymentPhoneOf(groupId));
        await notifyCustomerWhatsApp(
          groupId,
          phones,
          send.template,
          send.params,
          claimed?.chatMessageId ? { throughMessageId: claimed.chatMessageId } : false
        );
      }
    } catch (err) {
      console.error(`[orders] order ${order.id} saved, but its WhatsApp message to the customer failed:`, err);
    }
  }

  return jsonResponse({ order, items: insertedItems }, 201);
});
