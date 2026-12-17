import { NextResponse } from 'next/server';
import { db } from '@/db';
import {
  groups,
  orders,
  payments,
  customers,
} from '@/db/schema';
import { eq, and, asc, gte, lt, sql } from 'drizzle-orm';
import { addDaysStr, israelMidnight, todayStr } from '@/lib/date-utils';
import { notifyWeeklySummary } from '@/lib/notifications';

export const maxDuration = 60;

async function handler(request: Request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    console.warn('[cron/weekly-summary] unauthorized request');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const today = todayStr();
  const weekAgo = addDaysStr(today, -7);
  // The report's window is a span of stored timestamps, so its edges are the
  // bakery's midnights (not the server's): weekAgo 00:00 up to the end of today.
  const since = israelMidnight(weekAgo);
  const until = israelMidnight(addDaysStr(today, 1));
  console.log(`[cron/weekly-summary] starting for ${weekAgo}..${today}`);

  let allGroups: { id: number }[];
  try {
    allGroups = await db.select({ id: groups.id }).from(groups);
  } catch (err) {
    console.error('[cron/weekly-summary] failed to load groups:', err);
    return NextResponse.json({ ok: false, error: 'load-groups-failed' });
  }

  const stats = { total: allGroups.length, sent: 0, partial: 0, failed: 0 };

  for (const group of allGroups) {
    try {
      const [deliveredResult] = await db
        .select({ count: sql<number>`COUNT(*)` })
        .from(orders)
        .where(
          and(
            eq(orders.groupId, group.id),
            eq(orders.status, 'delivered'),
            gte(orders.updatedAt, since),
            lt(orders.updatedAt, until)
          )
        );

      const [revenueResult] = await db
        .select({
          total: sql<string>`COALESCE(SUM(ABS(${payments.amount})), 0)`,
        })
        .from(payments)
        .where(
          and(
            eq(payments.groupId, group.id),
            eq(payments.type, 'charge'),
            gte(payments.createdAt, since)
          )
        );

      // Grouped by customer id, not by name: two people both saved as "רחל"
      // collapsed into one line with their balances summed, and one's credit
      // could cancel the other's debt and drop the row entirely. Nothing
      // prevents duplicate names, and the dashboard already groups by id.
      const debtors = await db
        .select({
          customerId: payments.customerId,
          customerName: customers.name,
          balance: sql<string>`SUM(${payments.amount})`,
        })
        .from(payments)
        .innerJoin(customers, eq(payments.customerId, customers.id))
        .where(eq(payments.groupId, group.id))
        .groupBy(payments.customerId, customers.name)
        .having(sql`SUM(${payments.amount}) < 0`)
        // Biggest debt first, as on the home screen.
        .orderBy(asc(sql`SUM(${payments.amount})`), asc(customers.name), asc(payments.customerId));

      const result = await notifyWeeklySummary(group.id, {
        delivered: Number(deliveredResult.count),
        turnover: Number(revenueResult.total),
        debtors: debtors.map((d) => ({ name: d.customerName, owed: Number(d.balance) })),
      });
      if (result.failed > 0) {
        console.warn(`[cron/weekly-summary] group ${group.id}: ${result.failed} send(s) failed`);
        stats.partial++;
      } else {
        stats.sent++;
      }
    } catch (err) {
      stats.failed++;
      console.error(`[cron/weekly-summary] group ${group.id} failed:`, err);
    }
  }

  console.log('[cron/weekly-summary] done:', stats);
  return NextResponse.json({ ok: true, ...stats });
}

// POST only. QStash calls these with POST (Upstash-Method: POST in
// scripts/provision-schedules.ts) and there are no Vercel crons — vercel.json
// is empty — so nothing needs GET. Exporting it meant the secret in a URL bar
// was enough to fire the job from a browser tab; the weekly summary messages
// the owner and managers of every group.
export const POST = handler;
