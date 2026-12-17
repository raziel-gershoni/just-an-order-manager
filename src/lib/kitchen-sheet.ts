import { unstable_cache } from 'next/cache';
import { and, eq, ne, sql } from 'drizzle-orm';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import { db } from '@/db';
import { orders } from '@/db/schema';
import { buildPrintSheet, headingFor, type PrintSheet } from './print-sheet';
import { t } from './i18n';
import { addDaysStr, israelTodayStr } from './date-utils';
import { bakeDay, bakeDayText, getKitchenShowRecipe } from './asap';
import { awaitingApproval, overdue } from './order-attention';
import { DATA_TAG } from './cache-tags';
import { cacheEpoch, SAFETY_REVALIDATE_SECONDS } from './kitchen-screen';
import { kitchenShabbat, readShabbatTimes } from './shabbat-times';
import type { KitchenShabbat } from './shabbat-view';
import { stepsForSheets, type KitchenBreadSteps } from './kitchen-steps';

export type { KitchenBreadSteps };

/**
 * What the kitchen screen shows: the print sheet of every coming day, built by
 * buildPrintSheet itself so the screen and a printout can never disagree.
 * One card per baking day from today on that has orders, dated or answered
 * (a בהקדם order with a mixing day sits on its baking day, first, with a
 * badge); a day with no orders gets none, today included (the screen says
 * "no orders today" in one line at the top instead). The בהקדם orders
 * nobody has answered yet keep a card of their own before the days, with no
 * mixing weights. Past days are left out; open orders still on one are only
 * counted (`overdue`), and so are the orders nobody approved yet
 * (`awaitingApproval`), so the screen can point to the app.
 *
 * The recipe switch rides along as `showRecipe` so the screen can hide the
 * לישה section. The coming Shabbat and Yom Tov stretches ride along too
 * (`shabbat`); the screen picks the active one by its own clock.
 */

export type KitchenDayKind = 'asap' | 'today' | 'tomorrow' | 'later';
export interface KitchenDay {
  key: string;
  kind: KitchenDayKind;
  /** Null for the בהקדם card. */
  date: string | null;
  /** The heading, built here because this module can't be imported by the client component that shows it. */
  title: string;
  sheet: PrintSheet;
  /** The "don't forget" steps of the breads on this day's orders (src/lib/kitchen-steps.ts); empty when none have steps. */
  steps: KitchenBreadSteps[];
}
export interface KitchenData {
  today: string;
  builtAt: string;
  /** Whether the לישה (mixing weights) section is shown on the cards. */
  showRecipe: boolean;
  days: KitchenDay[];
  /** Counts only, by the rules the Telegram nudges use (src/lib/order-attention.ts). The Orders tab lists them. */
  overdue: number;
  awaitingApproval: number;
  /** Shabbat mode's coming stretches (src/lib/shabbat-times.ts); null while the mode is off. The screen picks the active one by its own clock. */
  shabbat: KitchenShabbat | null;
}

/** How far off a day is: היום / מחר / מחרתיים / בעוד N ימים. Takes both days, so it never reads the device clock. */
export function relativeDayLabel(date: string, today: string): string {
  const n = differenceInCalendarDays(parseISO(date), parseISO(today));
  if (n <= 0) return t('kitchen.today');
  if (n === 1) return t('kitchen.tomorrow');
  if (n === 2) return t('kitchen.day_after');
  return t('kitchen.in_days').replace('{n}', String(n));
}

function dayTitle(kind: KitchenDayKind, date: string | null, today: string): string {
  if (kind === 'asap' || !date) return t('delivery.asap');
  return `${relativeDayLabel(date, today)} · ${headingFor(date)}`;
}

async function countAttention(groupId: number, today: string): Promise<{ overdue: number; awaitingApproval: number }> {
  const [row] = await db
    .select({
      overdue: sql<number>`count(*) filter (where ${overdue(today)})::int`,
      awaitingApproval: sql<number>`count(*) filter (where ${awaitingApproval(today)})::int`,
    })
    .from(orders)
    .where(eq(orders.groupId, groupId));
  return { overdue: row?.overdue ?? 0, awaitingApproval: row?.awaitingApproval ?? 0 };
}

export async function loadKitchenData(groupId: number, today: string): Promise<KitchenData> {
  const showRecipe = await getKitchenShowRecipe(groupId);
  const shabbatTimes = await readShabbatTimes(groupId);
  // Ordered by the text form: a DISTINCT query may only sort by what it selects.
  const baking = await db
    .selectDistinct({ date: bakeDayText })
    .from(orders)
    .where(and(eq(orders.groupId, groupId), sql`${bakeDay} >= ${today}::date`, ne(orders.status, 'cancelled')))
    .orderBy(bakeDayText);
  const dates = baking.map((r) => r.date).filter((d): d is string => !!d);
  const tomorrow = addDaysStr(today, 1);

  const [attention, asapSheet, ...sheets] = await Promise.all([
    countAttention(groupId, today),
    buildPrintSheet(groupId, null, { unansweredOnly: true }),
    ...dates.map((d) => buildPrintSheet(groupId, d)),
  ]);

  const showAsap = asapSheet.orders.length > 0;
  const stepsPerSheet = await stepsForSheets(groupId, showAsap ? [asapSheet, ...sheets] : sheets);
  const asapSteps = showAsap ? stepsPerSheet.shift()! : [];

  const days = dates.map((date, i): KitchenDay => {
    const kind: KitchenDayKind = date === today ? 'today' : date === tomorrow ? 'tomorrow' : 'later';
    return { key: date, kind, date, title: dayTitle(kind, date, today), sheet: sheets[i], steps: stepsPerSheet[i] };
  });
  if (showAsap) {
    days.unshift({ key: 'asap', kind: 'asap', date: null, title: dayTitle('asap', null, today), sheet: asapSheet, steps: asapSteps });
  }
  return { today, builtAt: new Date().toISOString(), showRecipe, days, ...attention, shabbat: kitchenShabbat(shabbatTimes, today) };
}

/** The Israel date is in the key, so the first check after midnight builds the new day. */
export function kitchenCacheKey(groupId: number, now: Date = new Date()): string[] {
  return ['kitchen-sheet', String(groupId), israelTodayStr(now), cacheEpoch()];
}

/** The saved copy; read again only after a save (or the two-hour safety re-read). */
export function getKitchenData(groupId: number, now: Date = new Date()): Promise<KitchenData> {
  const today = israelTodayStr(now);
  return unstable_cache(() => loadKitchenData(groupId, today), kitchenCacheKey(groupId, now), {
    tags: [DATA_TAG],
    revalidate: SAFETY_REVALIDATE_SECONDS,
  })();
}

export function kitchenStamp(data: KitchenData): string {
  return `${data.today}|${data.builtAt}`;
}

/** The answer to a screen's check. `data` is there only when the copy differs from the one it holds. */
export interface KitchenState {
  stamp: string;
  epoch: string;
  data?: KitchenData;
}

/**
 * The answer to a check from a screen holding the copy stamped `have`: the
 * bare stamp when nothing changed, the data with it when something did. Shared
 * by the paired screens' check (/api/kitchen/state) and the app's preview
 * (/api/groups/[id]/kitchen), so the two can't answer differently.
 */
export function kitchenState(data: KitchenData, have: string | null): KitchenState {
  const stamp = kitchenStamp(data);
  const epoch = cacheEpoch();
  return stamp === have ? { stamp, epoch } : { stamp, epoch, data };
}
