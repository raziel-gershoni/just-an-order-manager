import { db } from '@/db';
import {
  breadTypes,
  breadSizes,
  breadTypeSizes,
  breadAdditions,
  breadSizeTiers,
  breadRecipeIngredients,
  ingredientPrices,
  homeMadeIngredients,
} from '@/db/schema';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { t } from '@/lib/i18n';
import { PRICE_INPUT, canonicalOverridePrice } from '@/lib/pricing';
import { KIND_DISPLAY_ORDER, type IngredientKind, type Recipe } from '@/lib/recipe';
import { isHomeMadeKind, priceKey, type HomeMadeKind } from '@/lib/cost';
import {
  validateRecipe,
  saveRecipe,
  setSizePrice,
  setBreadSizePriceOverride,
  upsertTier,
  deleteTier,
  upsertIngredientPrice,
  deleteIngredientPrice,
  upsertHomeMade,
  deleteHomeMade,
  checkHomeMade,
  saveBreadSteps,
  createSize,
  renameSize,
  addSizeToBread,
  createBreadType,
  renameBread,
  setBreadActive,
  hasControlChars,
  type RecipeInput,
  type WriteResult,
} from '@/lib/catalog-writes';
import { totalHydration, type HydrationSplits } from '@/lib/hydration';
import { validateBreadSteps, type BreadStep } from '@/lib/bread-steps';
import { loadBreadSteps } from '@/lib/bread-steps-db';
import { loadHydrationSplits, loadIngredientsForPricing, loadIngredientsInUse } from '@/lib/ingredient-costs';
import type { KindHandler, Prepared, ProposalInput, ProposalKind } from './types';

/**
 * One handler per kind of change Claude may propose. `prepare` checks a
 * proposal with the mini app's own rules and captures the values it is based
 * on, `readBefore` reads those same values again at approval (the stale
 * check), and `apply` writes through the shared catalogue layer: the same
 * functions the mini app's routes call, so there is one save path.
 *
 * All errors returned here are English: they go back to Claude, not to a
 * person. The Hebrew is the summary, read from i18n.
 */

type Prep = { ok: true; prepared: Prepared } | { ok: false; error: string };
type Of<K extends ProposalKind> = Extract<ProposalInput, { kind: K }>;

const NOT_FOUND = 'No bread/size/link with that id in this bakery';
const ALREADY = 'Already the current value';
const NO_DEAL = 'No such deal';
const MISSING = { missing: true } as const;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Values compared for staleness are plain JSON: keys sorted, so key order never matters. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export function sameBefore(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

// ---- Formatting ----

// One pass with a function replacer: a name that itself contains "{to}" or "$&"
// (names come from Claude) must show on the card exactly as typed, not get
// substituted into by a later variable or by replace()'s special patterns.
function fill(key: string, vars: Record<string, string | number>): string {
  return t(key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Every price column is numeric(10,2): a bigger value would only fail at approval. */
const OVER_MAX = 'Price is too large (the maximum is 99999999.99)';
const tooBig = (s: string) => Number(s) >= 1e8;
const MAX_QTY = 2147483647;

/** The numeric(10,2) shape the database holds, and the shape stored in proposals. */
const priceStr = (s: string | number) => Number(s).toFixed(2);

/** Money on the card: 30 stays "30", 35.5 reads "35.50". */
const money = (s: string | number) => priceStr(s).replace(/\.00$/, '');

const pct1 = (n: number | string) => Number(n).toFixed(1);

// ---- Lookups (all scoped to the bakery) ----

async function findSize(groupId: number, breadSizeId: number) {
  const [row] = await db
    .select({ id: breadSizes.id, name: breadSizes.name, price: breadSizes.price })
    .from(breadSizes)
    .where(and(eq(breadSizes.id, breadSizeId), eq(breadSizes.groupId, groupId)))
    .limit(1);
  return row;
}

async function findBread(groupId: number, breadTypeId: number) {
  const [row] = await db
    .select({ id: breadTypes.id, name: breadTypes.name })
    .from(breadTypes)
    .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
    .limit(1);
  return row;
}

async function findLink(groupId: number, breadTypeId: number, breadSizeId: number) {
  const [row] = await db
    .select({
      breadName: breadTypes.name,
      sizeName: breadSizes.name,
      basePrice: breadSizes.price,
      priceOverride: breadTypeSizes.priceOverride,
    })
    .from(breadTypeSizes)
    .innerJoin(breadTypes, eq(breadTypes.id, breadTypeSizes.breadTypeId))
    .innerJoin(breadSizes, eq(breadSizes.id, breadTypeSizes.breadSizeId))
    .where(
      and(
        eq(breadTypeSizes.breadTypeId, breadTypeId),
        eq(breadTypeSizes.breadSizeId, breadSizeId),
        eq(breadTypes.groupId, groupId),
        eq(breadSizes.groupId, groupId)
      )
    )
    .limit(1);
  return row;
}

// ---- recipe ----

type CanonIngredient = { name: string; kind: IngredientKind; pct: string };

/**
 * A recipe as compared and shown: names trimmed (old rows can carry stray
 * spaces that the save trims anyway), percentages to the stored 4 dp, sorted by
 * name|kind. Row order and sortOrder do not count, and an untouched recipe
 * always reads back the same. No rows is `null`, the same as "no recipe".
 */
function canonRecipe(rows: { name: string; kind: IngredientKind; pct: number | string }[]): CanonIngredient[] | null {
  if (rows.length === 0) return null;
  return rows
    .map((r) => ({ name: r.name.trim(), kind: r.kind, pct: Number(r.pct).toFixed(4) }))
    .sort((a, b) => {
      const ka = `${a.name}|${a.kind}`;
      const kb = `${b.name}|${b.kind}`;
      return ka < kb ? -1 : ka > kb ? 1 : a.pct < b.pct ? -1 : a.pct > b.pct ? 1 : 0;
    });
}

async function readRecipe(groupId: number, breadTypeId: number) {
  if (!(await findBread(groupId, breadTypeId))) return MISSING;
  const rows = await db
    .select({
      name: breadRecipeIngredients.name,
      kind: breadRecipeIngredients.kind,
      pct: breadRecipeIngredients.pctOfFinished,
    })
    .from(breadRecipeIngredients)
    .where(eq(breadRecipeIngredients.breadTypeId, breadTypeId))
    .orderBy(asc(breadRecipeIngredients.sortOrder), asc(breadRecipeIngredients.id));
  return canonRecipe(rows);
}

function recipeSummary(
  breadName: string,
  before: CanonIngredient[] | null,
  after: { name: string; kind: IngredientKind; pct: string; sortOrder: number }[],
  splits: HydrationSplits
): string {
  const beforeByKey = new Map((before ?? []).map((b) => [`${b.name}|${b.kind}`, b]));
  const afterKeys = new Set(after.map((a) => `${a.name}|${a.kind}`));

  // Changed and added rows in the new recipe's own order, then removed ones in
  // the old order; a stable sort by kind then groups them the way every recipe
  // surface does. Unchanged rows say nothing.
  const lines: { kind: IngredientKind; text: string }[] = [];
  for (const a of [...after].sort((x, y) => x.sortOrder - y.sortOrder)) {
    const prev = beforeByKey.get(`${a.name}|${a.kind}`);
    if (!prev) {
      lines.push({ kind: a.kind, text: fill('proposal.recipe_added', { name: a.name, to: pct1(a.pct) }) });
    } else if (prev.pct !== a.pct) {
      lines.push({
        kind: a.kind,
        text: fill('proposal.recipe_changed', { name: a.name, from: pct1(prev.pct), to: pct1(a.pct) }),
      });
    }
  }
  for (const b of before ?? []) {
    if (!afterKeys.has(`${b.name}|${b.kind}`)) {
      lines.push({ kind: b.kind, text: fill('proposal.recipe_removed', { name: b.name }) });
    }
  }
  lines.sort((x, y) => KIND_DISPLAY_ORDER.indexOf(x.kind) - KIND_DISPLAY_ORDER.indexOf(y.kind));

  const out = [fill('proposal.recipe_title', { bread: breadName }), ...lines.map((l) => l.text)];
  if (before) {
    // Total hydration: the flour and liquid inside home-made rows count.
    const total = (rows: { name: string; kind: IngredientKind; pct: string }[]) =>
      totalHydration(rows.map((r) => ({ name: r.name, kind: r.kind, pct: Number(r.pct) })), splits);
    const afterTotal = total(after);
    const from = pct1(total(before).pct ?? 0);
    const to = pct1(afterTotal.pct ?? 0);
    if (from !== to) {
      // A starter with no settings is left out of the figure; say which.
      const leavesOut = afterTotal.leavesOut.length
        ? fill('proposal.recipe_hydration_leaves_out', { names: afterTotal.leavesOut.join(', ') })
        : '';
      out.push(fill('proposal.recipe_hydration', { from, to }) + leavesOut);
    }
  }
  return out.join('\n');
}

async function prepareRecipe(groupId: number, input: Of<'recipe'>): Promise<Prep> {
  const bread = await findBread(groupId, input.breadTypeId);
  if (!bread) return fail(NOT_FOUND);

  const rows = input.ingredients.map((r, i) => ({ ...r, name: r.name.trim(), sortOrder: r.sortOrder ?? i }));
  if (rows.some((r) => r.name === '')) return fail('Ingredient names cannot be blank');
  if (rows.some((r) => hasControlChars(r.name))) return fail('Ingredient names cannot contain line breaks or control characters');
  const checked = validateRecipe({
    referenceFinishedGrams: input.referenceFinishedGrams,
    ingredients: rows,
  } as RecipeInput);
  if (!checked.ok) return fail(checked.error);

  const after = checked.recipe.ingredients.map((i) => ({
    name: i.name,
    kind: i.kind,
    pct: i.pctOfFinished.toFixed(4),
    sortOrder: i.sortOrder,
  }));
  // pct_of_finished is numeric(7,4): a bigger value would fail at approval.
  if (after.some((i) => Number(i.pct) >= 1000)) return fail('An ingredient is over 1000% of the finished loaf');

  const [before, splits] = await Promise.all([readRecipe(groupId, input.breadTypeId), loadHydrationSplits(groupId)]);
  if (!Array.isArray(before) && before !== null) return fail(NOT_FOUND);
  if (sameBefore(before, canonRecipe(after))) return fail(ALREADY);

  return {
    ok: true,
    prepared: {
      target: { breadTypeId: input.breadTypeId },
      before,
      after: {
        ingredients: checked.recipe.ingredients.map((i) => ({
          name: i.name,
          kind: i.kind,
          pctOfFinished: i.pctOfFinished,
          sortOrder: i.sortOrder,
        })),
      },
      summaryHe: recipeSummary(bread.name, before, after, splits),
    },
  };
}

// ---- size_price ----

async function readSizePrice(groupId: number, target: Record<string, unknown>) {
  const size = await findSize(groupId, Number(target.breadSizeId));
  return size ? { price: priceStr(size.price) } : MISSING;
}

async function prepareSizePrice(groupId: number, input: Of<'size_price'>): Promise<Prep> {
  if (!PRICE_INPUT.test(input.price)) return fail('Price must look like 35 or 35.50');
  if (tooBig(input.price)) return fail(OVER_MAX);
  const size = await findSize(groupId, input.breadSizeId);
  if (!size) return fail(NOT_FOUND);

  const before = { price: priceStr(size.price) };
  const after = { price: priceStr(input.price) };
  if (sameBefore(before, after)) return fail(ALREADY);
  return {
    ok: true,
    prepared: {
      target: { breadSizeId: input.breadSizeId },
      before,
      after,
      summaryHe: fill('proposal.size_price', {
        size: size.name,
        from: money(before.price),
        to: money(after.price),
      }),
    },
  };
}

// ---- bread_price ----

async function readBreadPrice(groupId: number, target: Record<string, unknown>) {
  const link = await findLink(groupId, Number(target.breadTypeId), Number(target.breadSizeId));
  return link ? breadPriceBefore(link) : MISSING;
}

// The size's own price is part of what the card shows (as the "from" price, or
// as the price a reset falls back to), so it is part of the snapshot: if it
// changes before approval, the card no longer describes the result.
function breadPriceBefore(link: { priceOverride: string | null; basePrice: string }) {
  return {
    priceOverride: link.priceOverride === null ? null : priceStr(link.priceOverride),
    basePrice: priceStr(link.basePrice),
  };
}

async function prepareBreadPrice(groupId: number, input: Of<'bread_price'>): Promise<Prep> {
  if (input.price !== null && !PRICE_INPUT.test(input.price)) return fail('Price must look like 35 or 35.50');
  if (input.price !== null && tooBig(input.price)) return fail(OVER_MAX);
  const link = await findLink(groupId, input.breadTypeId, input.breadSizeId);
  if (!link) return fail(NOT_FOUND);

  const before = breadPriceBefore(link);
  // A price equal to the size's own is not an override: it is stored as none.
  const canon = input.price === null ? '' : canonicalOverridePrice(input.price, link.basePrice);
  const after = { priceOverride: canon === '' ? null : canon };
  if (before.priceOverride === after.priceOverride) return fail(ALREADY);

  const names = { bread: link.breadName, size: link.sizeName };
  const to = after.priceOverride ?? link.basePrice;
  return {
    ok: true,
    prepared: {
      target: { breadTypeId: input.breadTypeId, breadSizeId: input.breadSizeId },
      before,
      after,
      summaryHe:
        after.priceOverride === null
          ? fill('proposal.bread_price_reset', { ...names, to: money(to) })
          : fill('proposal.bread_price', {
              ...names,
              from: money(before.priceOverride ?? link.basePrice),
              to: money(to),
            }),
    },
  };
}

// ---- deal ----

type DealTarget = { breadSizeId: number; breadTypeId: number | null; minQty: number };

async function readDeal(groupId: number, target: Record<string, unknown>) {
  const { breadSizeId, breadTypeId, minQty } = target as DealTarget;
  if (!(await findSize(groupId, breadSizeId))) return MISSING;
  if (breadTypeId !== null && !(await findBread(groupId, breadTypeId))) return MISSING;
  const [tier] = await db
    .select({ price: breadSizeTiers.price })
    .from(breadSizeTiers)
    .where(
      and(
        eq(breadSizeTiers.groupId, groupId),
        eq(breadSizeTiers.breadSizeId, breadSizeId),
        breadTypeId === null ? sql`${breadSizeTiers.breadTypeId} IS NULL` : eq(breadSizeTiers.breadTypeId, breadTypeId),
        eq(breadSizeTiers.minQty, minQty)
      )
    )
    .orderBy(asc(breadSizeTiers.id))
    .limit(1);
  return { price: tier ? priceStr(tier.price) : null };
}

async function prepareDeal(groupId: number, input: Of<'deal'>): Promise<Prep> {
  if (input.price !== null && !PRICE_INPUT.test(input.price)) return fail('Price must look like 35 or 35.50');
  if (input.price !== null && tooBig(input.price)) return fail(OVER_MAX);
  if (!Number.isInteger(input.minQty) || input.minQty < 2 || input.minQty > MAX_QTY) {
    return fail('A deal needs a quantity of at least 2');
  }
  const size = await findSize(groupId, input.breadSizeId);
  if (!size) return fail(NOT_FOUND);
  const bread = input.breadTypeId === null ? null : await findBread(groupId, input.breadTypeId);
  if (input.breadTypeId !== null && !bread) return fail(NOT_FOUND);

  const target: DealTarget = { breadSizeId: input.breadSizeId, breadTypeId: input.breadTypeId, minQty: input.minQty };
  const before = (await readDeal(groupId, target)) as { price: string | null };
  const after = { price: input.price === null ? null : priceStr(input.price) };
  if (after.price === null && before.price === null) return fail(NO_DEAL);
  if (sameBefore(before, after)) return fail(ALREADY);

  const vars = {
    size: size.name,
    forBread: bread ? fill('proposal.deal_for_bread', { bread: bread.name }) : '',
    qty: input.minQty,
  };
  const summaryHe =
    after.price === null
      ? fill('proposal.deal_removed', { ...vars, from: money(before.price!) })
      : fill('proposal.deal_set', { ...vars, to: money(after.price) }) +
        (before.price === null ? '' : fill('proposal.deal_was', { from: money(before.price) }));
  return { ok: true, prepared: { target, before, after, summaryHe } };
}

async function applyDeal(groupId: number, target: Record<string, unknown>, after: unknown): Promise<WriteResult> {
  const { breadSizeId, breadTypeId, minQty } = target as DealTarget;
  const { price } = after as { price: string | null };
  if (price === null) return deleteTier(groupId, { breadSizeId, breadTypeId, minQty });
  const saved = await upsertTier(groupId, { breadSizeId, breadTypeId, minQty, price });
  return saved.ok ? { ok: true } : saved;
}

// ---- ingredient_price ----

/** The breads (or home-made entries) that use an ingredient now: the same rule as the prices screen. */
async function priceUsers(groupId: number, name: string, kind: IngredientKind): Promise<string[]> {
  const list = await loadIngredientsForPricing(groupId);
  const key = priceKey(name, kind);
  // Sorted so the stored and re-read lists compare equal whatever order the loaders give.
  return [...(list.find((i) => priceKey(i.name, i.kind) === key)?.usedBy ?? [])].sort();
}

async function readIngredientPrice(groupId: number, target: Record<string, unknown>) {
  const [row] = await db
    .select({ pricePerKg: ingredientPrices.pricePerKg })
    .from(ingredientPrices)
    .where(
      and(
        eq(ingredientPrices.groupId, groupId),
        eq(ingredientPrices.name, String(target.name)),
        eq(ingredientPrices.kind, target.ingredientKind as IngredientKind)
      )
    )
    .limit(1);
  const pricePerKg = row ? priceStr(row.pricePerKg) : null;
  // A removal also stores who uses it, so a recipe adopting it before approval makes it stale.
  if (target.remove === true) {
    return { pricePerKg, usedBy: await priceUsers(groupId, String(target.name), target.ingredientKind as IngredientKind) };
  }
  return { pricePerKg };
}

async function prepareIngredientPriceRemoval(groupId: number, name: string, kind: IngredientKind): Promise<Prep> {
  const target = { name, ingredientKind: kind, remove: true };
  const before = (await readIngredientPrice(groupId, target)) as { pricePerKg: string | null; usedBy: string[] };
  if (before.pricePerKg === null) return fail(`No price saved for ${name} (${kind})`);
  if (before.usedBy.length > 0) {
    return fail(`${name} is used by ${before.usedBy.join(', ')}: only a price nothing uses can be removed`);
  }
  return {
    ok: true,
    prepared: {
      target,
      before,
      after: null,
      summaryHe: fill('proposal.ingredient_price_removed', { name, from: money(before.pricePerKg) }),
    },
  };
}

async function prepareIngredientPrice(groupId: number, input: Of<'ingredient_price'>): Promise<Prep> {
  const name = input.name.trim();
  if (name === '') return fail('Ingredient name cannot be blank');
  if (hasControlChars(name)) return fail('Ingredient name cannot contain line breaks or control characters');
  if (isHomeMadeKind(input.ingredientKind)) {
    return fail(
      `The ${input.ingredientKind} price is derived from its settings and cannot be proposed: propose_home_made_ingredient sets it`
    );
  }
  if (input.pricePerKg === null) return prepareIngredientPriceRemoval(groupId, name, input.ingredientKind);
  if (!PRICE_INPUT.test(input.pricePerKg)) return fail('Price must look like 35 or 35.50');
  if (tooBig(input.pricePerKg)) return fail(OVER_MAX);

  const target = { name, ingredientKind: input.ingredientKind };
  const before = (await readIngredientPrice(groupId, target)) as { pricePerKg: string | null };
  const after = { pricePerKg: priceStr(input.pricePerKg) };
  if (sameBefore(before, after)) return fail(ALREADY);
  return {
    ok: true,
    prepared: {
      target,
      before,
      after,
      summaryHe:
        before.pricePerKg === null
          ? fill('proposal.ingredient_price_new', { name, to: money(after.pricePerKg) })
          : fill('proposal.ingredient_price', { name, from: money(before.pricePerKg), to: money(after.pricePerKg) }),
    },
  };
}

// ---- home_made ----

type HomeMadeSettingsBefore = {
  settings: {
    flourName: string | null;
    liquidName: string;
    liquidKind: 'water' | 'other';
    hydrationPct: number;
    wasteFactor: string;
  } | null;
};

async function findHomeMade(groupId: number, name: string, kind: IngredientKind) {
  const [row] = await db
    .select({
      flourName: homeMadeIngredients.flourName,
      liquidName: homeMadeIngredients.liquidName,
      liquidKind: homeMadeIngredients.liquidKind,
      hydrationPct: homeMadeIngredients.hydrationPct,
      wasteFactor: homeMadeIngredients.wasteFactor,
    })
    .from(homeMadeIngredients)
    .where(
      and(
        eq(homeMadeIngredients.groupId, groupId),
        eq(homeMadeIngredients.name, name),
        eq(homeMadeIngredients.kind, kind)
      )
    )
    .limit(1);
  return row;
}

async function readHomeMade(
  groupId: number,
  target: { name: string; ingredientKind: IngredientKind; remove?: boolean }
): Promise<HomeMadeSettingsBefore & { usedBy?: string[] }> {
  const row = await findHomeMade(groupId, target.name, target.ingredientKind);
  const settings: HomeMadeSettingsBefore['settings'] = row
      ? {
          flourName: row.flourName,
          liquidName: row.liquidName,
          liquidKind: row.liquidKind as 'water' | 'other',
          hydrationPct: row.hydrationPct,
          wasteFactor: Number(row.wasteFactor).toFixed(2),
        }
      : null;
  if (target.remove === true) {
    const inUse = await loadIngredientsInUse(groupId);
    const key = priceKey(target.name, target.ingredientKind);
    return { settings, usedBy: [...(inUse.find((i) => priceKey(i.name, i.kind) === key)?.usedBy ?? [])].sort() };
  }
  return { settings };
}

async function prepareHomeMadeRemoval(groupId: number, input: Of<'home_made'> & { remove: true }): Promise<Prep> {
  const name = input.name.trim();
  if (name === '') return fail('Ingredient name cannot be blank');
  const target = { name, ingredientKind: input.ingredientKind, remove: true };
  const before = await readHomeMade(groupId, target);
  if (!before.settings) return fail(`No home-made ${input.ingredientKind} named ${name}`);
  if (before.usedBy && before.usedBy.length > 0) {
    return fail(
      `${name} is used by ${before.usedBy.join(', ')}: only an entry no recipe uses can be removed here (the catalogue screen can remove a used one)`
    );
  }
  return {
    ok: true,
    prepared: { target, before, after: null, summaryHe: fill('proposal.home_made_removed', { name }) },
  };
}

async function prepareHomeMade(groupId: number, input: Of<'home_made'>): Promise<Prep> {
  if ('remove' in input && input.remove === true) return prepareHomeMadeRemoval(groupId, input);
  if ('remove' in input) return fail('Unsupported home-made proposal');
  const name = input.name.trim();
  const flourName = input.flourName.trim();
  const liquidName = input.liquidName.trim();
  const refusal = await checkHomeMade(groupId, {
    name,
    kind: input.ingredientKind,
    flourName,
    liquidName,
    liquidKind: input.liquidKind,
    hydrationPct: input.hydrationPct,
    wasteFactor: input.wasteFactor,
  });
  if (refusal) return fail(refusal.error);

  const target = { name, ingredientKind: input.ingredientKind };
  const before = await readHomeMade(groupId, target);
  const after = {
    flourName,
    liquidName,
    liquidKind: input.liquidKind,
    hydrationPct: input.hydrationPct,
    wasteFactor: input.wasteFactor.toFixed(2),
  };
  if (before.settings && sameBefore(before.settings, after)) return fail(ALREADY);

  const fields: { label: string; from: string | null; to: string; changed: boolean }[] = [
    { label: t('proposal.home_made_flour'), from: before.settings?.flourName ?? null, to: flourName, changed: before.settings?.flourName !== flourName },
    { label: t('proposal.home_made_liquid'), from: before.settings?.liquidName ?? null, to: liquidName, changed: before.settings?.liquidName !== liquidName },
    {
      label: t('proposal.home_made_hydration'),
      from: before.settings ? `${before.settings.hydrationPct}%` : null,
      to: `${after.hydrationPct}%`,
      changed: before.settings?.hydrationPct !== after.hydrationPct,
    },
    {
      label: t('proposal.home_made_waste'),
      from: before.settings?.wasteFactor ?? null,
      to: after.wasteFactor,
      changed: before.settings?.wasteFactor !== after.wasteFactor,
    },
  ];
  const lines = fields
    .filter((f) => f.changed)
    .map((f) =>
      before.settings && f.from !== null
        ? fill('proposal.home_made_field', { label: f.label, from: f.from, to: f.to })
        : fill('proposal.home_made_field_new', { label: f.label, to: f.to })
    );
  // A new row (or an unset flour) lists every field, so the card says the whole setup.
  const out = [fill('proposal.home_made_title', { name }), ...lines];

  return {
    ok: true,
    prepared: { target, before, after, summaryHe: out.join('\n') },
  };
}

// ---- bread steps ----

/** The bread's steps in order, trimmed; [] when it has none. Order counts here, unlike a recipe. */
async function readBreadSteps(groupId: number, breadTypeId: number): Promise<BreadStep[] | typeof MISSING> {
  if (!(await findBread(groupId, breadTypeId))) return MISSING;
  const found = (await loadBreadSteps(groupId, [breadTypeId])).get(breadTypeId) ?? [];
  return found.map((s) => ({ step: s.step.trim(), purpose: s.purpose.trim() }));
}

function breadStepsSummary(breadName: string, steps: BreadStep[]): string {
  const lines =
    steps.length === 0
      ? [t('proposal.steps_cleared')]
      : steps.map((s, i) => fill('proposal.steps_line', { n: i + 1, step: s.step, purpose: s.purpose }));
  return [fill('proposal.steps_title', { bread: breadName }), ...lines].join('\n');
}

async function prepareBreadSteps(groupId: number, input: Of<'bread_steps'>): Promise<Prep> {
  const bread = await findBread(groupId, input.breadTypeId);
  if (!bread) return fail(NOT_FOUND);
  const checked = validateBreadSteps(input.steps);
  if (!checked.ok) return fail(checked.message);
  const before = await readBreadSteps(groupId, input.breadTypeId);
  if (sameBefore(before, checked.steps)) return fail(ALREADY);
  return {
    ok: true,
    prepared: {
      target: { breadTypeId: input.breadTypeId },
      before,
      after: { steps: checked.steps },
      summaryHe: breadStepsSummary(bread.name, checked.steps),
    },
  };
}

// ---- new_size, size_name, bread_size ----

const NAME_TAKEN = 'A size with that name already exists';
const BAD_PRICE = 'Price must look like 35 or 35.50';

/** Another size of the bakery (not `exceptId`) whose name is the same, trimmed and case-insensitive. */
async function sizeNameTaken(groupId: number, name: string, exceptId?: number): Promise<boolean> {
  const [row] = await db
    .select({ id: breadSizes.id })
    .from(breadSizes)
    .where(
      and(
        eq(breadSizes.groupId, groupId),
        sql`lower(trim(${breadSizes.name})) = ${name.trim().toLowerCase()}`,
        exceptId === undefined ? undefined : ne(breadSizes.id, exceptId)
      )
    )
    .limit(1);
  return !!row;
}

async function existingBreadIds(groupId: number, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: breadTypes.id })
    .from(breadTypes)
    .where(and(eq(breadTypes.groupId, groupId), inArray(breadTypes.id, ids)));
  return new Set(rows.map((r) => r.id));
}

async function readNewSize(groupId: number, target: Record<string, unknown>) {
  const ids = (target.breadTypeIds as number[] | undefined) ?? [];
  const have = await existingBreadIds(groupId, ids);
  return {
    nameTaken: await sizeNameTaken(groupId, String(target.name)),
    breads: ids.map((id) => ({ id, exists: have.has(id) })),
  };
}

async function prepareNewSize(groupId: number, input: Of<'new_size'>): Promise<Prep> {
  if (hasControlChars(input.name)) return fail('Size name cannot contain line breaks or control characters');
  const listed = input.breads ?? [];
  for (const p of [input.price, ...listed.map((b) => b.price).filter((p): p is string => p !== undefined)]) {
    if (!PRICE_INPUT.test(p)) return fail(BAD_PRICE);
    if (tooBig(p)) return fail(OVER_MAX);
  }
  const ids = listed.map((b) => b.breadTypeId);
  if (new Set(ids).size !== ids.length) return fail('The same bread is listed twice');
  const names = new Map<number, string>();
  if (ids.length > 0) {
    const rows = await db
      .select({ id: breadTypes.id, name: breadTypes.name })
      .from(breadTypes)
      .where(and(eq(breadTypes.groupId, groupId), inArray(breadTypes.id, ids)));
    for (const r of rows) names.set(r.id, r.name);
    if (names.size !== ids.length) return fail(NOT_FOUND);
  }
  if (await sizeNameTaken(groupId, input.name)) return fail(NAME_TAKEN);

  const price = priceStr(input.price);
  const breads = listed.map((b) => {
    const canon = b.price === undefined ? '' : canonicalOverridePrice(b.price, price);
    return { breadTypeId: b.breadTypeId, priceOverride: canon === '' ? null : canon };
  });
  const lines = [fill('proposal.new_size', { name: input.name, weight: input.weightGrams, price: money(price) })];
  if (breads.length > 0) {
    const list = breads
      .map((b) => {
        const n = names.get(b.breadTypeId) ?? '';
        return b.priceOverride === null ? n : `${n} (₪${money(b.priceOverride)})`;
      })
      .join(', ');
    lines.push(fill(breads.length === 1 ? 'proposal.new_size_bread_one' : 'proposal.new_size_breads', { breads: list }));
  }
  return {
    ok: true,
    prepared: {
      target: { name: input.name, breadTypeIds: ids },
      before: { nameTaken: false, breads: ids.map((id) => ({ id, exists: true })) },
      after: { name: input.name, weightGrams: input.weightGrams, price, breads },
      summaryHe: lines.join('\n'),
    },
  };
}

async function applyNewSize(groupId: number, _target: Record<string, unknown>, after: unknown) {
  const a = after as {
    name: string;
    weightGrams: number;
    price: string;
    breads: { breadTypeId: number; priceOverride: string | null }[];
  };
  const r = await createSize(groupId, { name: a.name, weightGrams: a.weightGrams, price: a.price }, a.breads);
  return r.ok ? { ok: true as const } : r;
}

async function readSizeName(groupId: number, target: Record<string, unknown>) {
  const size = await findSize(groupId, Number(target.breadSizeId));
  if (!size) return MISSING;
  return { name: size.name, nameTaken: await sizeNameTaken(groupId, String(target.name), size.id) };
}

async function prepareSizeName(groupId: number, input: Of<'size_name'>): Promise<Prep> {
  if (hasControlChars(input.name)) return fail('Size name cannot contain line breaks or control characters');
  const size = await findSize(groupId, input.breadSizeId);
  if (!size) return fail(NOT_FOUND);
  if (size.name === input.name) return fail(ALREADY);
  if (await sizeNameTaken(groupId, input.name, size.id)) return fail(NAME_TAKEN);
  return {
    ok: true,
    prepared: {
      target: { breadSizeId: input.breadSizeId, name: input.name },
      before: { name: size.name, nameTaken: false },
      after: { name: input.name },
      summaryHe: fill('proposal.size_name', { from: size.name, to: input.name }),
    },
  };
}

async function readBreadSize(groupId: number, target: Record<string, unknown>) {
  const breadTypeId = Number(target.breadTypeId);
  const breadSizeId = Number(target.breadSizeId);
  const [size] = await db
    .select({
      name: breadSizes.name,
      price: breadSizes.price,
      weightGrams: breadSizes.weightGrams,
      active: breadSizes.isActive,
    })
    .from(breadSizes)
    .where(and(eq(breadSizes.id, breadSizeId), eq(breadSizes.groupId, groupId)))
    .limit(1);
  if (!size || !(await findBread(groupId, breadTypeId))) return MISSING;
  const [link] = await db
    .select({ id: breadTypeSizes.breadSizeId })
    .from(breadTypeSizes)
    .where(and(eq(breadTypeSizes.breadTypeId, breadTypeId), eq(breadTypeSizes.breadSizeId, breadSizeId)))
    .limit(1);
  return { linked: !!link, name: size.name, price: priceStr(size.price), weightGrams: size.weightGrams, active: size.active };
}

async function prepareBreadSize(groupId: number, input: Of<'bread_size'>): Promise<Prep> {
  if (input.price !== undefined) {
    if (!PRICE_INPUT.test(input.price)) return fail(BAD_PRICE);
    if (tooBig(input.price)) return fail(OVER_MAX);
  }
  const bread = await findBread(groupId, input.breadTypeId);
  const before = await readBreadSize(groupId, { breadTypeId: input.breadTypeId, breadSizeId: input.breadSizeId });
  if (!bread || 'missing' in before) return fail(NOT_FOUND);
  if (!before.active) return fail('That size is turned off in the app; turn it on there first');
  if (before.linked) return fail('That bread already offers this size');

  const canon = input.price === undefined ? '' : canonicalOverridePrice(input.price, before.price);
  const priceOverride = canon === '' ? null : canon;
  const to = money(priceOverride ?? before.price);
  const head =
    before.weightGrams === null
      ? fill('proposal.bread_size_no_weight', { size: before.name, bread: bread.name, to })
      : fill('proposal.bread_size', { size: before.name, weight: before.weightGrams, bread: bread.name, to });
  return {
    ok: true,
    prepared: {
      target: { breadTypeId: input.breadTypeId, breadSizeId: input.breadSizeId },
      before,
      after: { priceOverride },
      summaryHe: head + (priceOverride === null ? '' : fill('proposal.bread_size_own', { base: money(before.price) })),
    },
  };
}

async function applyBreadSize(groupId: number, target: Record<string, unknown>, after: unknown) {
  const r = await addSizeToBread(
    groupId,
    Number(target.breadTypeId),
    Number(target.breadSizeId),
    (after as { priceOverride: string | null }).priceOverride
  );
  if (!r.ok) return r;
  return r.alreadyEnabled ? { ok: false as const, status: 400 as const, error: 'Already offered' } : { ok: true as const };
}

// ---- new_bread, bread_name, bread_active ----

const BREAD_NAME_TAKEN =
  'A bread with that name already exists (if it is turned off, propose_bread_active can turn it back on)';
const BAD_BREAD_NAME = 'Bread name cannot contain line breaks or control characters';
const SIZE_OFF = 'That size is turned off in the app; turn it on there first';

/** Another bread of the bakery (on or off, not `exceptId`) whose name is the same, trimmed and case-insensitive. */
async function breadNameTaken(groupId: number, name: string, exceptId?: number): Promise<boolean> {
  const [row] = await db
    .select({ id: breadTypes.id })
    .from(breadTypes)
    .where(
      and(
        eq(breadTypes.groupId, groupId),
        sql`lower(trim(${breadTypes.name})) = ${name.trim().toLowerCase()}`,
        exceptId === undefined ? undefined : ne(breadTypes.id, exceptId)
      )
    )
    .limit(1);
  return !!row;
}

type NewBreadBefore = {
  nameTaken: boolean;
  listed: ({ id: number; name: string; price: string; active: boolean } | { id: number; missing: true })[];
  defaultSizes: { id: number; name: string; price: string }[];
  defaultAdditions: { id: number; name: string }[];
};

async function readNewBread(groupId: number, target: Record<string, unknown>): Promise<NewBreadBefore> {
  const ids = (target.breadSizeIds as number[] | undefined) ?? [];
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({ id: breadSizes.id, name: breadSizes.name, price: breadSizes.price, active: breadSizes.isActive })
          .from(breadSizes)
          .where(and(eq(breadSizes.groupId, groupId), inArray(breadSizes.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const defaultSizes = await db
    .select({ id: breadSizes.id, name: breadSizes.name, price: breadSizes.price })
    .from(breadSizes)
    .where(and(eq(breadSizes.groupId, groupId), eq(breadSizes.isDefault, true), eq(breadSizes.isActive, true)))
    .orderBy(asc(breadSizes.sortOrder), asc(breadSizes.id));
  const defaultAdditions = await db
    .select({ id: breadAdditions.id, name: breadAdditions.name })
    .from(breadAdditions)
    .where(and(eq(breadAdditions.groupId, groupId), eq(breadAdditions.isDefault, true), eq(breadAdditions.isActive, true)))
    .orderBy(asc(breadAdditions.sortOrder), asc(breadAdditions.id));
  return {
    nameTaken: await breadNameTaken(groupId, String(target.name)),
    listed: ids.map((id) => {
      const r = byId.get(id);
      return r ? { id, name: r.name, price: priceStr(r.price), active: r.active } : { id, missing: true as const };
    }),
    defaultSizes: defaultSizes.map((d) => ({ ...d, price: priceStr(d.price) })),
    defaultAdditions,
  };
}

async function prepareNewBread(groupId: number, input: Of<'new_bread'>): Promise<Prep> {
  if (hasControlChars(input.name)) return fail(BAD_BREAD_NAME);
  const listed = input.sizes ?? [];
  for (const p of listed.map((s) => s.price).filter((p): p is string => p !== undefined)) {
    if (!PRICE_INPUT.test(p)) return fail(BAD_PRICE);
    if (tooBig(p)) return fail(OVER_MAX);
  }
  const ids = listed.map((s) => s.breadSizeId);
  if (new Set(ids).size !== ids.length) return fail('The same size is listed twice');
  if (await breadNameTaken(groupId, input.name)) return fail(BREAD_NAME_TAKEN);

  const target = { name: input.name, breadSizeIds: ids };
  const before = await readNewBread(groupId, target);
  if (before.listed.some((l) => 'missing' in l)) return fail(NOT_FOUND);
  if (before.listed.some((l) => 'active' in l && !l.active)) return fail(SIZE_OFF);

  const sizes = listed.map((s, i) => {
    const l = before.listed[i] as { price: string };
    const canon = s.price === undefined ? '' : canonicalOverridePrice(s.price, l.price);
    return { breadSizeId: s.breadSizeId, priceOverride: canon === '' ? null : canon };
  });
  return {
    ok: true,
    prepared: {
      target,
      before,
      after: { name: input.name, sizes },
      summaryHe: newBreadSummary(input.name, before, sizes),
    },
  };
}

/** The card: every size the bread gets (defaults, then listed non-defaults) at the price that applies. */
function newBreadSummary(
  name: string,
  before: NewBreadBefore,
  sizes: { breadSizeId: number; priceOverride: string | null }[]
): string {
  const own = new Map(sizes.map((s) => [s.breadSizeId, s.priceOverride]));
  const final: { id: number; name: string; price: string }[] = [...before.defaultSizes];
  for (const l of before.listed) {
    if ('missing' in l || final.some((f) => f.id === l.id)) continue;
    final.push({ id: l.id, name: l.name, price: l.price });
  }
  const lines = [fill('proposal.new_bread', { name })];
  if (final.length === 0) {
    lines.push(t('proposal.new_bread_no_sizes'));
  } else {
    const list = final
      .map((f) => {
        const o = own.get(f.id) ?? null;
        return `${f.name} ₪${money(o ?? f.price)}` + (o === null ? '' : fill('proposal.bread_size_own', { base: money(f.price) }));
      })
      .join(', ');
    lines.push(fill('proposal.new_bread_sizes', { sizes: list }));
  }
  if (before.defaultAdditions.length > 0) {
    lines.push(fill('proposal.new_bread_additions', { names: before.defaultAdditions.map((a) => a.name).join(', ') }));
  }
  return lines.join('\n');
}

async function applyNewBread(groupId: number, _target: Record<string, unknown>, after: unknown) {
  const a = after as { name: string; sizes: { breadSizeId: number; priceOverride: string | null }[] };
  const r = await createBreadType(groupId, { name: a.name }, a.sizes);
  return r.ok ? { ok: true as const } : r;
}

async function readBreadName(groupId: number, target: Record<string, unknown>) {
  const bread = await findBread(groupId, Number(target.breadTypeId));
  if (!bread) return MISSING;
  return { name: bread.name, nameTaken: await breadNameTaken(groupId, String(target.name), bread.id) };
}

async function prepareBreadName(groupId: number, input: Of<'bread_name'>): Promise<Prep> {
  if (hasControlChars(input.name)) return fail(BAD_BREAD_NAME);
  const bread = await findBread(groupId, input.breadTypeId);
  if (!bread) return fail(NOT_FOUND);
  if (bread.name === input.name) return fail(ALREADY);
  if (await breadNameTaken(groupId, input.name, bread.id)) return fail(BREAD_NAME_TAKEN);
  return {
    ok: true,
    prepared: {
      target: { breadTypeId: bread.id, name: input.name },
      before: { name: bread.name, nameTaken: false },
      after: { name: input.name },
      summaryHe: fill('proposal.bread_name', { from: bread.name, to: input.name }),
    },
  };
}

async function readBreadActive(groupId: number, target: Record<string, unknown>) {
  const [row] = await db
    .select({ name: breadTypes.name, active: breadTypes.isActive })
    .from(breadTypes)
    .where(and(eq(breadTypes.id, Number(target.breadTypeId)), eq(breadTypes.groupId, groupId)))
    .limit(1);
  return row ?? MISSING;
}

async function prepareBreadActive(groupId: number, input: Of<'bread_active'>): Promise<Prep> {
  const target = { breadTypeId: input.breadTypeId };
  const before = await readBreadActive(groupId, target);
  if ('missing' in before) return fail(NOT_FOUND);
  if (before.active === input.active) return fail(`That bread is already turned ${input.active ? 'on' : 'off'}`);
  return {
    ok: true,
    prepared: {
      target,
      before,
      after: { active: input.active },
      summaryHe: fill(input.active ? 'proposal.bread_on' : 'proposal.bread_off', { bread: before.name }),
    },
  };
}

// ---- The table ----

export const KINDS: Record<ProposalKind, KindHandler> = {
  recipe: {
    prepare: (g, i) => prepareRecipe(g, i as Of<'recipe'>),
    readBefore: (g, target) => readRecipe(g, Number(target.breadTypeId)),
    apply: (g, target, after) => saveRecipe(g, Number(target.breadTypeId), after as Recipe),
  },
  size_price: {
    prepare: (g, i) => prepareSizePrice(g, i as Of<'size_price'>),
    readBefore: readSizePrice,
    apply: (g, target, after) => setSizePrice(g, Number(target.breadSizeId), (after as { price: string }).price),
  },
  bread_price: {
    prepare: (g, i) => prepareBreadPrice(g, i as Of<'bread_price'>),
    readBefore: readBreadPrice,
    apply: (g, target, after) =>
      setBreadSizePriceOverride(
        g,
        Number(target.breadTypeId),
        Number(target.breadSizeId),
        (after as { priceOverride: string | null }).priceOverride
      ),
  },
  deal: {
    prepare: (g, i) => prepareDeal(g, i as Of<'deal'>),
    readBefore: readDeal,
    apply: applyDeal,
  },
  ingredient_price: {
    prepare: (g, i) => prepareIngredientPrice(g, i as Of<'ingredient_price'>),
    readBefore: readIngredientPrice,
    apply: (g, target, after) =>
      target.remove === true
        ? deleteIngredientPrice(g, String(target.name), target.ingredientKind as IngredientKind)
        : upsertIngredientPrice(g, {
            name: String(target.name),
            kind: target.ingredientKind as IngredientKind,
            pricePerKg: (after as { pricePerKg: string }).pricePerKg,
          }),
  },
  home_made: {
    prepare: (g, i) => prepareHomeMade(g, i as Of<'home_made'>),
    readBefore: (g, target) =>
      readHomeMade(g, {
        name: String(target.name),
        ingredientKind: target.ingredientKind as IngredientKind,
        remove: target.remove === true,
      }),
    apply: (g, target, after) => {
      if (target.remove === true) return deleteHomeMade(g, String(target.name), target.ingredientKind as HomeMadeKind);
      const a = after as NonNullable<HomeMadeSettingsBefore['settings']>;
      return upsertHomeMade(g, {
        name: String(target.name),
        kind: target.ingredientKind as HomeMadeKind,
        flourName: a.flourName,
        liquidName: a.liquidName,
        liquidKind: a.liquidKind,
        hydrationPct: a.hydrationPct,
        wasteFactor: Number(a.wasteFactor),
      });
    },
  },
  bread_steps: {
    prepare: (g, i) => prepareBreadSteps(g, i as Of<'bread_steps'>),
    readBefore: (g, target) => readBreadSteps(g, Number(target.breadTypeId)),
    apply: (g, target, after) => saveBreadSteps(g, Number(target.breadTypeId), (after as { steps: BreadStep[] }).steps),
  },
  new_size: {
    prepare: (g, i) => prepareNewSize(g, i as Of<'new_size'>),
    readBefore: readNewSize,
    apply: applyNewSize,
  },
  size_name: {
    prepare: (g, i) => prepareSizeName(g, i as Of<'size_name'>),
    readBefore: readSizeName,
    apply: (g, target, after) => renameSize(g, Number(target.breadSizeId), (after as { name: string }).name),
  },
  bread_size: {
    prepare: (g, i) => prepareBreadSize(g, i as Of<'bread_size'>),
    readBefore: readBreadSize,
    apply: applyBreadSize,
  },
  new_bread: {
    prepare: (g, i) => prepareNewBread(g, i as Of<'new_bread'>),
    readBefore: readNewBread,
    apply: applyNewBread,
  },
  bread_name: {
    prepare: (g, i) => prepareBreadName(g, i as Of<'bread_name'>),
    readBefore: readBreadName,
    apply: (g, target, after) => renameBread(g, Number(target.breadTypeId), (after as { name: string }).name),
  },
  bread_active: {
    prepare: (g, i) => prepareBreadActive(g, i as Of<'bread_active'>),
    readBefore: readBreadActive,
    apply: (g, target, after) => setBreadActive(g, Number(target.breadTypeId), (after as { active: boolean }).active),
  },
};
