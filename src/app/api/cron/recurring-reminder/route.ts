import { NextResponse } from 'next/server';
import { db } from '@/db';
import { groups, orders, customers, reminderSends } from '@/db/schema';
import { and, eq, ne, gte, lte, asc } from 'drizzle-orm';
import { addDaysStr, formatWeekdayShort, israelMidnight, todayStr, weekdayIndex } from '@/lib/date-utils';
import { sendWhatsAppTemplate } from '@/lib/whatsapp';
import { getNotifiablePhoneRows } from '@/lib/customer-phones';
import { buildOrderItemsSummary } from '@/lib/order-summary';
import { totalMessageSend, paymentPhoneOf, orderTotalText } from '@/lib/customer-whatsapp';

export const maxDuration = 60;

/** yyyy-MM-dd `offset` days from today on the bakery's calendar. */
function dayStr(offset: number): string {
  return addDaysStr(todayStr(), offset);
}

/**
 * The delivery-date window a given weekday's run reminds. Two runs a week:
 *   Sunday (0)    → deliveries Mon–Wed  (today+1 .. today+3)
 *   Wednesday (3) → deliveries Thu–Sun  (today+1 .. today+4)
 * Each run covers tomorrow through the day before the next run, so every
 * delivery day is reminded exactly once and no one is reminded the same
 * morning as delivery. Any other weekday is a no-op.
 *
 * QStash fires this at ~10:00 Asia/Jerusalem. "Today" and the weekday are the
 * bakery's (todayStr), not the server's, so a manual run or retry after
 * midnight Israel time still picks the right window.
 */
function runWindow(weekday: number): { start: string; end: string } | null {
  if (weekday === 0) return { start: dayStr(1), end: dayStr(3) };
  if (weekday === 3) return { start: dayStr(1), end: dayStr(4) };
  return null;
}

async function handler(request: Request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    console.warn('[cron/recurring-reminder] unauthorized request');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const weekday = weekdayIndex(todayStr());
  const win = runWindow(weekday);
  if (!win) {
    return NextResponse.json({ ok: true, skipped: 'not a run day', weekday });
  }
  console.log(`[cron/recurring-reminder] window ${win.start}..${win.end}`);

  let allGroups: { id: number; enabled: boolean }[];
  try {
    allGroups = await db
      .select({ id: groups.id, enabled: groups.recurringRemindersEnabled })
      .from(groups);
  } catch (err) {
    console.error('[cron/recurring-reminder] failed to load groups:', err);
    // 200 so QStash doesn't retry-storm; the failure is in the logs.
    return NextResponse.json({ ok: false, error: 'load-groups-failed' });
  }

  const stats = { sent: 0, failed: 0, errored: 0, skippedOptOut: 0, skippedDup: 0, skippedNoPhone: 0 };
  // sent_at is a stored timestamp, so "today" starts at the bakery's midnight.
  const startOfToday = israelMidnight(dayStr(0));

  for (const group of allGroups) {
    if (!group.enabled) continue;
    try {
      // Active recurring orders due in this run's window, with their customer.
      const candidates = await db
        .select({
          orderId: orders.id,
          deliveryDate: orders.deliveryDate,
          paid: orders.paid,
          customerId: customers.id,
          optOut: customers.reminderOptOut,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .where(
          and(
            eq(orders.groupId, group.id),
            eq(orders.isRecurring, true),
            ne(orders.status, 'delivered'),
            ne(orders.status, 'cancelled'),
            gte(orders.deliveryDate, win.start),
            lte(orders.deliveryDate, win.end)
          )
        )
        .orderBy(asc(orders.deliveryDate), asc(orders.id));

      // Read once per group: where these messages tell customers to pay.
      const paymentPhone = await paymentPhoneOf(group.id);

      // One reminder per customer per run — a customer with two orders in the
      // same window is reminded once, for the soonest. Cross-run/retry duplicates are
      // caught by the reminderSends check below.
      const seen = new Set<number>();

      for (const c of candidates) {
        if (seen.has(c.customerId)) continue;
        seen.add(c.customerId);

        // Per customer, so one bad query cannot mute the rest of the run. The
        // only try used to wrap this whole loop: a throw on the third customer
        // skipped the fourth, fifth and sixth, and the route still answered ok
        // so QStash never retried — and the Sun/Wed windows are disjoint, so
        // nothing else would ever cover those deliveries. The morning cron
        // already isolates per recipient for exactly this reason.
        try {
          if (c.optOut) {
            stats.skippedOptOut++;
            continue;
          }

          // Dedup: skip if this customer already got a recurring reminder today.
          // This serializes SEQUENTIAL re-deliveries (the realistic QStash retry).
          // Two genuinely-overlapping deliveries could both pass this check before
          // either inserts — accepted here: runs are tiny (a few recurring
          // customers) and finish in seconds, far under maxDuration, so QStash
          // never times out to trigger an overlapping redelivery in the first place.
          const [dup] = await db
            .select({ id: reminderSends.id })
            .from(reminderSends)
            .where(
              and(
                eq(reminderSends.customerId, c.customerId),
                eq(reminderSends.occasion, 'recurring'),
                gte(reminderSends.sentAt, startOfToday)
              )
            )
            .limit(1);
          if (dup) {
            stats.skippedDup++;
            continue;
          }

          // Notifiable phones (id + number) — the per-phone notify flag, and
          // only numbers that are on WhatsApp.
          const phones = await getNotifiablePhoneRows(c.customerId);
          if (phones.length === 0) {
            stats.skippedNoPhone++;
            continue;
          }

          // {{2}} = this order's items, single comma-joined line (no newline).
          const summary = await buildOrderItemsSummary(c.orderId);
          if (!summary) {
            // A recurring order should always have items; guard so a malformed one
            // never sends a blank {{2}} (which Meta would reject anyway).
            console.warn(`[cron/recurring-reminder] order ${c.orderId} has no items — skipping`);
            continue;
          }
          // The delivery day ("יום ה׳ 24/12"; the window query only returns
          // dated orders), the items and the total, and where to pay unless the
          // order is already paid.
          const send = totalMessageSend(
            { kind: 'reminder', day: formatWeekdayShort(c.deliveryDate!), items: summary, total: await orderTotalText(c.orderId), paid: c.paid },
            paymentPhone
          );

          for (const ph of phones) {
            // A utility template, so the plain messages endpoint. Not the
            // marketing one: if Meta ever refiles it as marketing, the sends
            // should fail where the morning health check sees them, not turn
            // into marketing messages unnoticed (spec 2026-12-21).
            const ok = await sendWhatsAppTemplate(ph.phone, send.template, 'he', send.params, undefined, {
              chat: { groupId: group.id, source: 'auto', sentBy: null, answers: false },
            });
            // The template is fixed in code, so the send names no template row.
            await db.insert(reminderSends).values({
              groupId: group.id,
              customerId: c.customerId,
              phoneId: ph.id,
              templateId: null,
              occasion: 'recurring',
              status: ok ? 'sent' : 'failed',
            });
            if (ok) stats.sent++;
            else stats.failed++;
          }
        } catch (err) {
          stats.errored++;
          console.error(
            `[cron/recurring-reminder] customer ${c.customerId} failed:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    } catch (err) {
      console.error(`[cron/recurring-reminder] group ${group.id} failed:`, err);
    }
  }

  console.log('[cron/recurring-reminder] done:', stats);
  return NextResponse.json({ ok: true, window: win, ...stats });
}

// POST only. QStash calls these with POST (Upstash-Method: POST in
// scripts/provision-schedules.ts) and there are no Vercel crons — vercel.json
// is empty — so nothing needs GET. Exporting it meant the secret in a URL bar
// was enough to fire the job from a browser tab; the weekly summary messages
// the owner and managers of every group.
export const POST = handler;
