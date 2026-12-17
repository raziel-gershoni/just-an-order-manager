import { NextResponse } from 'next/server';
import { db } from '@/db';
import { groups } from '@/db/schema';
import { todayStr } from '@/lib/date-utils';
import { sendPendingApprovalNudge } from '@/lib/order-nudges';
import { isRestDay } from '@/lib/rest-days';

export const maxDuration = 60;

// Noon: the second look at orders nobody has approved, this time to the bakers
// (the 06:00 morning run sends the same list to the office). Approving is how
// the owner knows a baker saw an order. Skipped on a rest day.
async function handler(request: Request) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    console.warn('[cron/approval-reminder] unauthorized request');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const today = todayStr();
  let allGroups: { id: number }[];
  try {
    allGroups = await db.select({ id: groups.id }).from(groups).orderBy(groups.id);
  } catch (err) {
    console.error('[cron/approval-reminder] failed to load groups:', err);
    // 200 so QStash doesn't retry-storm; the log says what happened.
    return NextResponse.json({ ok: false, error: 'load-groups-failed' });
  }

  const stats = { total: allGroups.length, nudged: 0, restDay: 0, notified: 0, notifyFailed: 0, failed: 0 };
  for (const { id } of allGroups) {
    try {
      try {
        if (await isRestDay(id, today)) {
          stats.restDay++;
          continue;
        }
      } catch (err) {
        // Unknown is not a rest day, as in the morning run: send rather than lose the noon list.
        console.error(`[cron/approval-reminder] rest-day check failed for group ${id}:`, err);
      }
      const result = await sendPendingApprovalNudge(id, 'kitchen');
      if (result) {
        stats.nudged++;
        stats.notified += result.sent;
        stats.notifyFailed += result.failed;
      }
    } catch (err) {
      stats.failed++;
      console.error(`[cron/approval-reminder] group ${id} failed:`, err);
    }
  }

  console.log(`[cron/approval-reminder] done for ${today}:`, stats);
  return NextResponse.json({ ok: true, ...stats });
}

// POST only, like the other crons: QStash calls with POST (scripts/provision-schedules.ts).
export const POST = handler;
