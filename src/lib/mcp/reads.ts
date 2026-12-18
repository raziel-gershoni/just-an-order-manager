import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import {
  breadAdditions,
  breadRecipes,
  breadSizeTiers,
  breadSizes,
  breadTypeAdditions,
  breadTypeSizes,
  breadTypes,
  groups,
} from '@/db/schema';
import { addDaysStr, israelToday, todayStr } from '@/lib/date-utils';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { bakingDays, buildPrintSheet, type PrintOrder } from '@/lib/print-sheet';
import {
  loadBreadsForCosting,
  loadHydrationSplits,
  loadIngredientsForPricing,
  loadIngredientsInUse,
  loadPriceBook,
  loadPriceRows,
} from '@/lib/ingredient-costs';
import { costScaledRecipe, homeMadePricePerKg, isHomeMadeKind, priceKey } from '@/lib/cost';
import { buildIncomeReport } from '@/lib/income-report';
import { KIND_DISPLAY_ORDER, scaleRecipe, withBakersPercents, type IngredientKind } from '@/lib/recipe';
import { totalHydration } from '@/lib/hydration';
import type { BreadStep } from '@/lib/bread-steps';
import { loadBreadSteps } from '@/lib/bread-steps-db';

/**
 * What the bakery MCP lets Claude read. Every function is scoped to one bakery
 * and returns plain JSON-able objects: money as "12.50" strings, every list in
 * a fixed order. The numbers come from the same loaders and maths as the mini
 * app's screens, so Claude sees what the owner sees.
 */

/** A bad argument Claude can fix: its message is passed back as the tool's error. */
export class ToolInputError extends Error {}

const money = (n: number) => n.toFixed(2);
const kindRank = (kind: IngredientKind) => KIND_DISPLAY_ORDER.indexOf(kind);
const byName = (a: string, b: string) => a.localeCompare(b, 'he');

// ---- list_breads ----

export interface BreadSizeView {
  sizeId: number;
  name: string;
  weightGrams: number | null;
  sizeActive: boolean;
  /** The size's own price: what every bread without its own price charges. */
  sizePrice: string;
  /** This bread's own price for the size, when it has one. */
  override: string | null;
  /** The price that applies to this bread at this size. */
  price: string;
}

export interface BreadView {
  id: number;
  name: string;
  description: string | null;
  active: boolean;
  sizes: BreadSizeView[];
  /** Size-wide deals for the sizes this bread offers, then the bread's own deals. */
  deals: { dealScope: 'size' | 'bread'; breadSizeId: number; minQty: number; price: string }[];
  additions: { id: number; name: string }[];
  /** The don't-forget steps, in order; [] when the bread has none. */
  steps: BreadStep[];
}

export interface SizeView {
  id: number;
  name: string;
  weightGrams: number | null;
  price: string;
  active: boolean;
  /** Every new bread gets this size on its own (the app's "default" switch). */
  isDefault: boolean;
}

export async function listBreads(
  groupId: number
): Promise<{ additionsSurcharge: string; sizes: SizeView[]; breads: BreadView[] }> {
  const sizeRows = await db
    .select({
      id: breadSizes.id,
      name: breadSizes.name,
      weightGrams: breadSizes.weightGrams,
      price: breadSizes.price,
      active: breadSizes.isActive,
      isDefault: breadSizes.isDefault,
    })
    .from(breadSizes)
    .where(eq(breadSizes.groupId, groupId))
    .orderBy(asc(breadSizes.sortOrder), asc(breadSizes.id));
  const sizes: SizeView[] = sizeRows.map((s) => ({ ...s, price: money(Number(s.price)) }));
  const types = await db
    .select()
    .from(breadTypes)
    .where(eq(breadTypes.groupId, groupId))
    .orderBy(asc(breadTypes.sortOrder), asc(breadTypes.id));
  const [group] = await db
    .select({ additionsSurcharge: groups.additionsSurcharge })
    .from(groups)
    .where(eq(groups.id, groupId));
  const additionsSurcharge = Number(group?.additionsSurcharge ?? 0).toFixed(2);
  if (types.length === 0) return { additionsSurcharge, sizes, breads: [] };

  const typeIds = types.map((t) => t.id);
  const [links, tiers, additions, stepsByBread] = await Promise.all([
    db
      .select({
        breadTypeId: breadTypeSizes.breadTypeId,
        sizeId: breadSizes.id,
        name: breadSizes.name,
        weightGrams: breadSizes.weightGrams,
        sizeActive: breadSizes.isActive,
        sizePrice: breadSizes.price,
        override: breadTypeSizes.priceOverride,
      })
      .from(breadTypeSizes)
      .innerJoin(breadSizes, eq(breadSizes.id, breadTypeSizes.breadSizeId))
      .where(and(inArray(breadTypeSizes.breadTypeId, typeIds), eq(breadSizes.groupId, groupId)))
      .orderBy(asc(breadTypeSizes.sortOrder), asc(breadSizes.sortOrder), asc(breadSizes.id)),
    db
      .select()
      .from(breadSizeTiers)
      .where(eq(breadSizeTiers.groupId, groupId))
      .orderBy(asc(breadSizeTiers.breadSizeId), asc(breadSizeTiers.minQty), asc(breadSizeTiers.id)),
    db
      .select({
        breadTypeId: breadTypeAdditions.breadTypeId,
        id: breadAdditions.id,
        name: breadAdditions.name,
      })
      .from(breadTypeAdditions)
      .innerJoin(breadAdditions, eq(breadAdditions.id, breadTypeAdditions.breadAdditionId))
      .where(
        and(
          inArray(breadTypeAdditions.breadTypeId, typeIds),
          eq(breadAdditions.groupId, groupId),
          eq(breadAdditions.isActive, true)
        )
      )
      .orderBy(asc(breadTypeAdditions.sortOrder), asc(breadAdditions.sortOrder), asc(breadAdditions.id)),
    loadBreadSteps(groupId, typeIds),
  ]);

  const breads = types.map((type): BreadView => {
    const sizes = links
      .filter((l) => l.breadTypeId === type.id)
      .map((l) => ({
        sizeId: l.sizeId,
        name: l.name,
        weightGrams: l.weightGrams,
        sizeActive: l.sizeActive,
        sizePrice: money(Number(l.sizePrice)),
        override: l.override === null ? null : money(Number(l.override)),
        price: money(Number(l.override ?? l.sizePrice)),
      }));
    const offered = new Set(sizes.map((s) => s.sizeId));
    const deal = (scope: 'size' | 'bread') => (tier: (typeof tiers)[number]) => ({
      dealScope: scope,
      breadSizeId: tier.breadSizeId,
      minQty: tier.minQty,
      price: money(Number(tier.price)),
    });
    return {
      id: type.id,
      name: type.name,
      description: type.description,
      active: type.isActive,
      sizes,
      deals: [
        ...tiers.filter((x) => x.breadTypeId === null && offered.has(x.breadSizeId)).map(deal('size')),
        ...tiers.filter((x) => x.breadTypeId === type.id).map(deal('bread')),
      ],
      additions: additions.filter((a) => a.breadTypeId === type.id).map((a) => ({ id: a.id, name: a.name })),
      steps: stepsByBread.get(type.id) ?? [],
    };
  });
  return { additionsSurcharge, sizes, breads };
}

// ---- get_recipes ----

export interface RecipeView {
  breadTypeId: number;
  name: string;
  updatedAt: string;
  /** Total hydration: counts the flour and liquid inside home-made ingredients. */
  /** Null when the recipe has no flour, so there is nothing to divide by. */
  hydrationPct: number | null;
  /** Starters with no settings yet, which the hydration leaves out. */
  hydrationLeavesOut: string[];
  ingredients: { name: string; kind: IngredientKind; pctOfFinished: number; bakersPct: number }[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export async function getRecipes(groupId: number, breadTypeId?: number): Promise<RecipeView[]> {
  const [breads, splits, stamps] = await Promise.all([
    loadBreadsForCosting(groupId),
    loadHydrationSplits(groupId),
    db
      .select({ breadTypeId: breadRecipes.breadTypeId, updatedAt: breadRecipes.updatedAt })
      .from(breadRecipes)
      .innerJoin(breadTypes, eq(breadTypes.id, breadRecipes.breadTypeId))
      .where(eq(breadTypes.groupId, groupId)),
  ]);
  const updated = new Map(stamps.map((s) => [s.breadTypeId, s.updatedAt]));
  const out: RecipeView[] = [];
  for (const bread of breads) {
    if (breadTypeId !== undefined && bread.breadTypeId !== breadTypeId) continue;
    if (bread.ingredients.length === 0) continue;
    const withBakers = withBakersPercents({ ingredients: bread.ingredients });
    const hydration = totalHydration(
      bread.ingredients.map((i) => ({ name: i.name, kind: i.kind, pct: i.pctOfFinished })),
      splits
    );
    out.push({
      breadTypeId: bread.breadTypeId,
      name: bread.breadTypeName,
      updatedAt: (updated.get(bread.breadTypeId) ?? new Date(0)).toISOString(),
      hydrationPct: hydration.pct === null ? null : round1(hydration.pct),
      hydrationLeavesOut: hydration.leavesOut,
      ingredients: withBakers.ingredients.map((i) => ({
        name: i.name,
        kind: i.kind,
        pctOfFinished: Number(i.pctOfFinished.toFixed(4)),
        bakersPct: round1(i.pctOfFlour),
      })),
    });
  }
  return out;
}

// ---- get_ingredient_prices ----

export async function getIngredientPrices(groupId: number) {
  const [rows, book, inUse, forPricing] = await Promise.all([
    loadPriceRows(groupId),
    loadPriceBook(groupId),
    loadIngredientsInUse(groupId),
    loadIngredientsForPricing(groupId),
  ]);
  // Who uses what: recipes (and home-made entries' flours and liquids) for prices, recipes only for home-made entries.
  const priceUsers = new Map(forPricing.map((i) => [priceKey(i.name, i.kind), i.usedBy]));
  const recipeUsers = new Map(inUse.map((i) => [priceKey(i.name, i.kind), i.usedBy]));
  const prices = rows
    .map((r) => ({
      name: r.name,
      kind: r.kind,
      pricePerKg: money(Number(r.pricePerKg)),
      usedBy: priceUsers.get(priceKey(r.name, r.kind)) ?? [],
    }))
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || byName(a.name, b.name));

  // Saved rows, plus every starter or tangzhong in a recipe that has none yet (not set up).
  const saved = Object.values(book.homeMade).map((h) => {
    const derived = homeMadePricePerKg(h, book);
    return {
      name: h.name,
      kind: h.kind as IngredientKind,
      setUp: h.flourName !== null,
      flourName: h.flourName,
      liquidName: h.liquidName as string | null,
      liquidKind: h.liquidKind as string | null,
      hydrationPct: h.hydrationPct as number | null,
      wasteFactor: h.wasteFactor as number | null,
      derivedPricePerKg: derived === null ? null : money(derived),
      usedBy: recipeUsers.get(priceKey(h.name, h.kind as IngredientKind)) ?? [],
    };
  });
  const missing = inUse
    .filter((i) => isHomeMadeKind(i.kind) && !(priceKey(i.name, i.kind) in book.homeMade))
    .map((i) => ({
      name: i.name,
      kind: i.kind,
      setUp: false,
      flourName: null as string | null,
      liquidName: null as string | null,
      liquidKind: null as string | null,
      hydrationPct: null as number | null,
      wasteFactor: null as number | null,
      derivedPricePerKg: null as string | null,
      usedBy: i.usedBy,
    }));
  const homeMade = [...saved, ...missing].sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || byName(a.name, b.name));

  // costScaledRecipe's own rule: a home-made kind (starter, tangzhong) is priced
  // from its settings (and unpriced when they cannot price it); anything else
  // needs a typed price.
  const unpricedInUse = inUse
    .filter((i) => {
      const settings = book.homeMade[priceKey(i.name, i.kind)];
      if (isHomeMadeKind(i.kind)) {
        return settings === undefined || homeMadePricePerKg(settings, book) === null;
      }
      return book.pricePerKg[priceKey(i.name, i.kind)] === undefined;
    })
    .map((i) => ({ name: i.name, kind: i.kind, usedBy: i.usedBy }))
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || byName(a.name, b.name));
  return { prices, homeMade, unpricedInUse };
}

// ---- get_loaf_costs ----

export interface LoafCostView {
  breadTypeId: number;
  bread: string;
  breadSizeId: number;
  size: string;
  weightGrams: number;
  /** Ingredient cost of one loaf. With `complete: false` it is only the priced part, never the full cost. */
  cost: string;
  costPerKg: string;
  price: string;
  /** price - cost, and as a percentage of price; null while the cost is incomplete or the price is 0. */
  margin: string | null;
  marginPct: number | null;
  complete: boolean;
  unpriced: { name: string; kind: IngredientKind }[];
}

export async function getLoafCosts(groupId: number): Promise<LoafCostView[]> {
  const [costing, menu, book] = await Promise.all([
    loadBreadsForCosting(groupId),
    listBreads(groupId),
    loadPriceBook(groupId),
  ]);
  const prices = new Map<string, string>();
  for (const bread of menu.breads) for (const s of bread.sizes) prices.set(`${bread.id}:${s.sizeId}`, s.price);

  const out: LoafCostView[] = [];
  for (const bread of costing) {
    if (bread.ingredients.length === 0) continue;
    for (const size of bread.sizes) {
      const price = prices.get(`${bread.breadTypeId}:${size.sizeId}`);
      if (size.weightGrams === null || size.weightGrams <= 0 || price === undefined) continue;
      const cost = costScaledRecipe(scaleRecipe({ ingredients: bread.ingredients }, size.weightGrams), book);
      const margin = cost.complete ? Number(price) - cost.total : null;
      out.push({
        breadTypeId: bread.breadTypeId,
        bread: bread.breadTypeName,
        breadSizeId: size.sizeId,
        size: size.sizeName,
        weightGrams: size.weightGrams,
        cost: money(cost.total),
        costPerKg: money(cost.perKg),
        price,
        margin: margin === null ? null : money(margin),
        marginPct: margin === null || Number(price) <= 0 ? null : round1((margin / Number(price)) * 100),
        complete: cost.complete,
        unpriced: cost.unpriced,
      });
    }
  }
  return out;
}

// ---- get_sales ----

export async function getSales(groupId: number, year?: number) {
  const current = israelToday().year;
  const y = year ?? current;
  if (!Number.isInteger(y) || y < 2020 || y > current) {
    throw new ToolInputError(`year must be a whole year from 2020 to ${current}`);
  }
  const report = await buildIncomeReport(groupId, y);
  return {
    year: y,
    breads: report.breads.map((b) => ({
      breadTypeId: b.breadTypeId,
      bread: b.breadTypeName,
      breadSizeId: b.breadSizeId,
      size: b.sizeName,
      unitsByMonth: b.byMonth,
      total: b.total,
    })),
    months: report.months.map((m) => ({
      month: m.month,
      orders: m.orders,
      units: m.units,
      billed: money(m.billed / 100),
    })),
  };
}

// ---- get_orders ----

export interface OrderView {
  id: number;
  customer: string;
  bakeDay: string | null;
  deliveryDate: string | null;
  asap: boolean;
  delivery: boolean;
  status: string;
  recurring: boolean;
  paid: boolean;
  total: string;
  /** What is still to collect: "0.00" when paid, else the total less anything paid in advance. */
  owed: string;
  notes: string | null;
  items: { item: string; qty: number }[];
}

const MAX_ORDER_RANGE_DAYS = 31;
// A range loads its days a few at a time: each day's sheet is several reads plus
// one per order for its total, so all 31 at once could start hundreds of queries.
const DAYS_AT_ONCE = 4;

/**
 * A real calendar date in YYYY-MM-DD, else a refusal (never a quiet fallback to
 * today). Only `day` takes the today/tomorrow/yesterday words, so the refusal
 * offers them only there.
 */
function realDate(value: string, what: 'day' | 'from' | 'to'): string {
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = ok ? parseISO(value) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || format(parsed, 'yyyy-MM-dd') !== value) {
    throw new ToolInputError(
      what === 'day'
        ? `day must be today, tomorrow, yesterday or a real date as YYYY-MM-DD, got "${value}".`
        : `${what} must be a real date as YYYY-MM-DD (today, tomorrow and yesterday work only with day), got "${value}".`
    );
  }
  return value;
}

// Copies each field by name, never the whole sheet order, so a field the print
// sheet has or gains later (phone, address) cannot reach Claude unasked.
function orderView(o: PrintOrder): OrderView {
  return {
    id: o.id,
    customer: o.customerName,
    bakeDay: o.bakeDay,
    deliveryDate: o.deliveryDate,
    asap: o.isAsap,
    delivery: o.isDelivery,
    status: o.status,
    recurring: o.isRecurring,
    paid: o.paid,
    total: money(o.total),
    owed: money(o.paid ? 0 : o.due),
    notes: o.notes,
    items: o.items.map((l) => ({ item: l.label, qty: l.qty })),
  };
}

export async function getOrders(
  groupId: number,
  args: { day?: string; from?: string; to?: string; open?: boolean }
): Promise<{ from: string | null; to: string | null; orders: OrderView[] }> {
  const { day, from, to, open } = args;
  const ways = [day !== undefined, from !== undefined || to !== undefined, open !== undefined].filter(Boolean).length;
  if (ways > 1) throw new ToolInputError('Use one way at a time: day, or from with to, or open: true.');
  if (open !== undefined && open !== true) throw new ToolInputError('open can only be true. Leave it out to read a day.');
  if ((from === undefined) !== (to === undefined)) throw new ToolInputError('from and to go together: pass both.');

  if (open) {
    const sheet = await buildPrintSheet(groupId, null);
    return { from: null, to: null, orders: sheet.orders.map(orderView) };
  }

  let first: string;
  let last: string;
  let days: string[];
  if (from !== undefined && to !== undefined) {
    first = realDate(from, 'from');
    last = realDate(to, 'to');
    const span = differenceInCalendarDays(parseISO(last), parseISO(first));
    if (span < 0) throw new ToolInputError('to is before from.');
    if (span + 1 > MAX_ORDER_RANGE_DAYS) throw new ToolInputError(`The range is at most ${MAX_ORDER_RANGE_DAYS} days.`);
    days = await bakingDays(groupId, first, last);
  } else {
    const d = day ?? 'today';
    first = last =
      d === 'today' ? todayStr()
      : d === 'tomorrow' ? addDaysStr(todayStr(), 1)
      : d === 'yesterday' ? addDaysStr(todayStr(), -1)
      : realDate(d, 'day');
    days = [first];
  }

  const out: OrderView[] = [];
  for (let i = 0; i < days.length; i += DAYS_AT_ONCE) {
    // Promise.all keeps the days in order.
    const sheets = await Promise.all(days.slice(i, i + DAYS_AT_ONCE).map((date) => buildPrintSheet(groupId, date)));
    for (const sheet of sheets) for (const o of sheet.orders) out.push(orderView(o));
  }
  return { from: first, to: last, orders: out };
}
