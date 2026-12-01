import { withGroup, jsonResponse, errorResponse } from '@/lib/api-utils';
import { db } from '@/db';
import { orders } from '@/db/schema';
import { asc, eq, and, ne } from 'drizzle-orm';
import { todayStr } from '@/lib/date-utils';
import { aggregateRecipesForOrders } from '@/lib/order-recipe';
import { bakesOn, unansweredAsap } from '@/lib/asap';

export const GET = withGroup(async (request, _auth, groupId) => {
  const url = new URL(request.url);
  const dateParam = url.searchParams.get('date');
  const today = todayStr();
  const date = dateParam || today;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return errorResponse('Invalid date format, expected YYYY-MM-DD', 400);
  }

  // Everything baked that day: dated orders and answered בהקדם ones (src/lib/asap.ts).
  const dayOrders = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.groupId, groupId), bakesOn(date), ne(orders.status, 'cancelled')))
    .orderBy(asc(orders.id));

  const { byType, unconfigured } = await aggregateRecipesForOrders(dayOrders.map((o) => o.id));

  // Today only: the בהקדם orders nobody has given a mixing day yet have no baking day,
  // so they sit apart (no mixing weights).
  let asap: { name: string; loaves: number }[] = [];
  if (date === today) {
    const unanswered = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.groupId, groupId), unansweredAsap()))
      .orderBy(asc(orders.id));
    const agg = await aggregateRecipesForOrders(unanswered.map((o) => o.id));
    asap = agg.byType.map((t) => ({ name: t.name, loaves: t.totalLoaves }));
  }

  return jsonResponse({ date, today, byType, unconfigured, asap });
});
