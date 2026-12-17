import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  orders,
  orderItems,
  customers,
  breadTypes,
  breadSizes,
  breadAdditions,
  orderItemAdditions,
} from '@/db/schema';
import { t, type Lang } from '@/lib/i18n';
import { escapeHtml } from '@/lib/telegram-html';
import { formatStaffItemLabel } from '@/lib/order-display';
import { aggregateRecipesForOrders, buildRecipeBlockForOrders } from '@/lib/order-recipe';
import { loadHomeMade } from '@/lib/ingredient-costs';
import { priceKey, type HomeMadeSettings } from '@/lib/cost';
import { KIND_DISPLAY_ORDER, type ScaledRecipe } from '@/lib/recipe';
import { formatWeekdayShort } from '@/lib/date-utils';
import { asapFirst, bakeDay, bakeDayText, bakesOn, unansweredAsap } from '@/lib/asap';

/**
 * The Telegram texts that list a day's orders: /today, /week and the morning
 * baking message. The bot route and the morning cron are thin callers, so the
 * baking day (src/lib/asap.ts) is applied here once: a day holds every order
 * baking on it, dated or a בהקדם order answered for it, and the בהקדם orders
 * nobody has answered yet stay in a block of their own.
 */

export interface BakeLine {
  customerName: string;
  breadTypeName: string;
  quantity: number;
  /** An answered בהקדם order: the morning message tags it. */
  isAsap?: boolean;
}

type ItemsMap = Record<number, { breadTypeName: string; quantity: number }[]>;

/** Each order's lines as staff read them (type, size, additions), by order id. */
async function getOrderItemsSummaries(orderIds: number[]): Promise<ItemsMap> {
  if (orderIds.length === 0) return {};
  const allItems = await db
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      typeName: breadTypes.name,
      sizeName: breadSizes.name,
      weightGrams: breadSizes.weightGrams,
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

  const map: ItemsMap = {};
  for (const item of allItems) {
    if (!map[item.orderId]) map[item.orderId] = [];
    map[item.orderId].push({
      breadTypeName: formatStaffItemLabel(item.typeName, item.sizeName, item.weightGrams, additionsByItem[item.id] ?? []),
      quantity: item.quantity,
    });
  }
  return map;
}

interface DigestOrder {
  id: number;
  status: string;
  deliveryDate: string | null;
  /** The day it bakes (delivery date, or mixing day + 1); null while a בהקדם order is unanswered. */
  bakeDay?: string | null;
  /** A בהקדם order that has a baking day: tagged in the day's lines. Unanswered ones sit in their own block. */
  isAsap?: boolean;
  customerName: string;
  notes?: string | null;
}

const loafCount = (rows: DigestOrder[], itemsMap: ItemsMap) =>
  rows.reduce((s, o) => s + (itemsMap[o.id] ?? []).reduce((ss, i) => ss + i.quantity, 0), 0);

/** The בהקדם orders still waiting for a mixing day, oldest first. */
function loadUnansweredAsap(groupId: number): Promise<DigestOrder[]> {
  return db
    .select({
      id: orders.id,
      status: orders.status,
      deliveryDate: orders.deliveryDate,
      customerName: customers.name,
      notes: orders.notes,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(eq(orders.groupId, groupId), unansweredAsap()))
    .orderBy(asc(orders.id));
}

/** The /today reply (HTML), or null when there is nothing today and nothing בהקדם. */
export async function todayDigestText(groupId: number, today: string, lang: Lang): Promise<string | null> {
  const todayOrders: DigestOrder[] = await db
    .select({
      id: orders.id,
      status: orders.status,
      deliveryDate: orders.deliveryDate,
      isAsap: sql<boolean>`${orders.deliveryType} = 'asap'`,
      customerName: customers.name,
      notes: orders.notes,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(eq(orders.groupId, groupId), bakesOn(today), ne(orders.status, 'cancelled')))
    // בהקדם rows first, oldest first; the others keep the customer-name order.
    .orderBy(asc(asapFirst), sql`(case when ${orders.deliveryType} = 'asap' then ${orders.id} end) asc`, asc(customers.name), asc(orders.id));

  // Not answered yet: no baking day, so not in today's rows.
  const asapOrders = await loadUnansweredAsap(groupId);

  if (todayOrders.length === 0 && asapOrders.length === 0) return null;

  const itemsMap = await getOrderItemsSummaries([...asapOrders, ...todayOrders].map((o) => o.id));

  const orderLine = (o: DigestOrder) => {
    const items = itemsMap[o.id] || [];
    // parse_mode is HTML: a name, a bread or a note carrying & or < would
    // make Telegram reject the whole digest, and the catch only warns.
    const summary = items.map((i) => `${i.quantity} ${escapeHtml(i.breadTypeName)}`).join(', ');
    const statusEmoji = o.status === 'ready' ? '✅' : o.status === 'baking' ? '🔥' : '⏳';
    const tag = o.isAsap ? ` · ${t('delivery.asap', lang)}` : '';
    const out = [`${statusEmoji} ${escapeHtml(o.customerName)} — ${summary}${tag}`];
    if (o.notes) out.push(`   💬 ${escapeHtml(o.notes)}`);
    return out;
  };

  const lines = [`<b>📋 ${t('notify.morning_summary', lang)}</b>`, ''];

  if (asapOrders.length > 0) {
    lines.push(`<b>${t('delivery.asap', lang)}</b>`);
    for (const o of asapOrders) lines.push(...orderLine(o));
    lines.push('');
    lines.push(`<b>${t('notify.total_asap', lang)}:</b> ${loafCount(asapOrders, itemsMap)} ${t('notify.loaves', lang)}`);
    lines.push('');
    lines.push(`<b>${t('dash.today', lang)}</b>`);
  }

  if (todayOrders.length === 0) {
    lines.push(t('notify.no_orders_today', lang));
  } else {
    for (const o of todayOrders) lines.push(...orderLine(o));
    lines.push('');
    lines.push(`<b>${t('notify.total_today', lang)}:</b> ${loafCount(todayOrders, itemsMap)} ${t('notify.loaves', lang)}`);

    const recipeBlock = await buildRecipeBlockForOrders(todayOrders.map((o) => o.id));
    if (recipeBlock) lines.push('', recipeBlock);
  }

  return lines.join('\n');
}

/** The /week reply (HTML), or null when there is nothing. */
export async function weekDigestText(
  groupId: number,
  today: string,
  weekEnd: string,
  lang: Lang
): Promise<string | null> {
  const weekOrders: DigestOrder[] = await db
    .select({
      id: orders.id,
      deliveryDate: orders.deliveryDate,
      bakeDay: bakeDayText,
      isAsap: sql<boolean>`${orders.deliveryType} = 'asap'`,
      status: orders.status,
      customerName: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(
      and(
        eq(orders.groupId, groupId),
        sql`${bakeDay} >= ${today}::date`,
        sql`${bakeDay} <= ${weekEnd}::date`,
        ne(orders.status, 'cancelled')
      )
    )
    .orderBy(asc(bakeDay), asc(asapFirst), asc(customers.name), asc(orders.id));
  const asapOrders = await loadUnansweredAsap(groupId);

  if (weekOrders.length === 0 && asapOrders.length === 0) return null;

  // Buckets in reading order: the unanswered בהקדם orders in a bucket of their
  // own, first, then one per baking day.
  const buckets: { heading: string; rows: DigestOrder[] }[] = [];
  const todayHeading = `${t('dash.today', lang)} · ${formatWeekdayShort(today)}`;
  if (asapOrders.length > 0) {
    buckets.push({ heading: t('delivery.asap', lang), rows: asapOrders });
  }
  for (const o of weekOrders) {
    const heading = o.bakeDay === today ? todayHeading : formatWeekdayShort(o.bakeDay!);
    const last = buckets[buckets.length - 1];
    if (last && last.heading === heading) last.rows.push(o);
    else buckets.push({ heading, rows: [o] });
  }

  const itemsMap = await getOrderItemsSummaries([...asapOrders, ...weekOrders].map((o) => o.id));

  const out = [`<b>📅 ${t('notify.weekly_summary', lang)}</b>`, ''];
  for (const b of buckets) {
    out.push(`<b>${b.heading}</b> (${loafCount(b.rows, itemsMap)} ${t('notify.loaves', lang)})`);
    for (const o of b.rows) {
      const items = itemsMap[o.id] || [];
      const summary = items.map((i) => `${i.quantity} ${escapeHtml(i.breadTypeName)}`).join(', ');
      const tag = o.isAsap ? ` · ${t('delivery.asap', lang)}` : '';
      out.push(`  • ${escapeHtml(o.customerName)} — ${summary}${tag}`);
    }
    out.push('');
  }

  // Mixing weights cover every order with a baking day; the unanswered ones have none yet.
  const recipeBlock = await buildRecipeBlockForOrders(weekOrders.map((o) => o.id));
  if (recipeBlock) out.push(recipeBlock);

  return out.join('\n');
}

/** Bake lines for orders, one per order item. */
async function bakeLines(rows: { id: number; customerName: string; isAsap?: boolean }[]): Promise<BakeLine[]> {
  const itemsMap = await getOrderItemsSummaries(rows.map((o) => o.id));
  const lines: BakeLine[] = [];
  for (const o of rows) {
    for (const item of itemsMap[o.id] ?? []) {
      lines.push({
        customerName: o.customerName,
        breadTypeName: item.breadTypeName,
        quantity: item.quantity,
        ...(o.isAsap ? { isAsap: true } : {}),
      });
    }
  }
  return lines;
}

/**
 * What bakes today, for the bakers' day message: the lines of every order
 * baking today (answered בהקדם orders included, tagged) and today's recipe
 * block. The unanswered בהקדם orders are not here: the question sent at the
 * same slot lists them. Null when nothing bakes today. `withRecipe: false`
 * skips building the block, for a bakery whose screen carries the weights.
 */
export async function todayBake(
  groupId: number,
  today: string,
  { withRecipe = true }: { withRecipe?: boolean } = {}
): Promise<{ lines: BakeLine[]; recipeBlock?: string } | null> {
  const todayOrders = await db
    .select({ id: orders.id, customerName: customers.name, isAsap: sql<boolean>`${orders.deliveryType} = 'asap'` })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(eq(orders.groupId, groupId), bakesOn(today), stillToBake()))
    .orderBy(asc(asapFirst), asc(orders.id));

  const lines = await bakeLines(todayOrders);
  if (lines.length === 0) return null;

  // The bread list still goes out when the recipes can't be read.
  let recipeBlock: string | undefined;
  try {
    if (withRecipe) recipeBlock = (await buildRecipeBlockForOrders(todayOrders.map((o) => o.id))) || undefined;
  } catch (err) {
    console.error(`[day-digest] recipe block failed for group ${groupId}:`, err);
  }

  return { lines, recipeBlock };
}

/** Orders that still need baking: the day message's today and tomorrow parts' shared status filter. */
function stillToBake() {
  return and(ne(orders.status, 'cancelled'), ne(orders.status, 'delivered'));
}

export type PrepLine = {
  name: string;
  kind: 'starter' | 'tangzhong';
  grams: number;
  /** What the amount is made of; null when the ingredient has no flour set up. */
  split: { flourName: string; flourGrams: number; liquidName: string; liquidGrams: number } | null;
};

/**
 * Every starter and tangzhong across the day's scaled recipes, summed by name
 * and kind, in recipe kind order (starters, then tangzhong; first-seen order
 * within a kind, which is menu order), each with its flour/liquid split from its own
 * hydration: flour = total x 100/(100+h), liquid = total x h/(100+h).
 */
export function prepLinesFrom(
  byType: { recipe: ScaledRecipe | null }[],
  homeMade: HomeMadeSettings[]
): PrepLine[] {
  const totals = new Map<string, { name: string; kind: 'starter' | 'tangzhong'; grams: number }>();
  for (const entry of byType) {
    for (const ing of entry.recipe?.ingredients ?? []) {
      if (ing.kind !== 'starter' && ing.kind !== 'tangzhong') continue;
      const key = priceKey(ing.name, ing.kind);
      const prev = totals.get(key);
      if (prev) prev.grams += ing.grams;
      else totals.set(key, { name: ing.name, kind: ing.kind, grams: ing.grams });
    }
  }
  const settings = new Map(homeMade.map((h) => [priceKey(h.name, h.kind), h]));
  // Array.prototype.sort is stable, so first-seen order holds within a kind.
  const ordered = Array.from(totals.entries()).sort(
    ([, a], [, b]) => KIND_DISPLAY_ORDER.indexOf(a.kind) - KIND_DISPLAY_ORDER.indexOf(b.kind)
  );
  return ordered.map(([key, tot]) => {
    const h = settings.get(key);
    const split =
      h && h.flourName
        ? {
            flourName: h.flourName,
            flourGrams: (tot.grams * 100) / (100 + h.hydrationPct),
            liquidName: h.liquidName,
            liquidGrams: (tot.grams * h.hydrationPct) / (100 + h.hydrationPct),
          }
        : null;
    return { ...tot, split };
  });
}

/**
 * Bread lines and how much of each starter and tangzhong to prepare for these
 * orders: the body of the prep reminder, and of the reply a baker gets after
 * answering a בהקדם order. Null when the orders have no bread lines.
 */
export async function bakeForOrders(
  groupId: number,
  rows: { id: number; customerName: string }[]
): Promise<{ lines: BakeLine[]; prep: PrepLine[] } | null> {
  const lines = await bakeLines(rows);
  if (lines.length === 0) return null;

  // The bread list still goes out when the recipes can't be read, the same as
  // the bakers' day message's recipe block; only the להכין part is lost.
  let prep: PrepLine[] = [];
  try {
    const [{ byType }, homeMade] = await Promise.all([
      aggregateRecipesForOrders(rows.map((o) => o.id)),
      loadHomeMade(groupId),
    ]);
    prep = prepLinesFrom(byType, homeMade);
  } catch (err) {
    console.error(`[day-digest] prep block failed for group ${groupId}:`, err);
  }
  return { lines, prep };
}

/**
 * Tomorrow's bake for the day-before prep reminder: bread lines and how much of
 * each starter and tangzhong to prepare. Everything baking that day: dated
 * orders and בהקדם orders answered for it. Unanswered בהקדם orders are asked
 * about instead (src/lib/asap-question.ts). Null when nothing is ordered.
 */
export async function prepBake(
  groupId: number,
  tomorrow: string
): Promise<{ lines: BakeLine[]; prep: PrepLine[] } | null> {
  const rows = await db
    .select({ id: orders.id, customerName: customers.name })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(eq(orders.groupId, groupId), bakesOn(tomorrow), stillToBake()))
    .orderBy(asc(orders.id));

  return bakeForOrders(groupId, rows);
}
