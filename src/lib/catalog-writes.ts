import { db } from '@/db';
import {
  breadTypes,
  breadSizes,
  breadTypeSizes,
  breadSizeTiers,
  breadRecipes,
  ingredientPrices,
  homeMadeIngredients,
} from '@/db/schema';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { isHomeMadeKind, priceKey, type HomeMadeSettings, type HomeMadeKind } from '@/lib/cost';
import { hasControlChars } from '@/lib/text-checks';
import { homeMadeConflict } from '@/lib/home-made-drafts';
import { z } from 'zod/v4';
import { validateBreadSteps, type BreadStep } from '@/lib/bread-steps';
import { revalidatePublicSite } from '@/lib/public-site';
import {
  recipeFromEntries,
  entryGrams,
  type Recipe,
  type RecipeEntry,
  type IngredientKind,
} from '@/lib/recipe';

/**
 * The catalogue writes that both the mini-app routes and an approved MCP
 * proposal perform. One copy of each, so a rule added here holds on both paths.
 * Every function takes the groupId and scopes by it itself: a caller that
 * checked membership still cannot reach another bakery's rows by passing a
 * foreign id.
 */

export type WriteResult = { ok: true } | { ok: false; status: 400 | 404; error: string };

// ---- Recipe ----

const ingredientKindSchema = z.enum(['flour', 'water', 'salt', 'starter', 'tangzhong', 'other']);

export const recipeInputSchema = z.object({
  referenceFinishedGrams: z.number().int().positive(),
  ingredients: z
    .array(
      z
        .object({
          name: z.string().min(1).max(100),
          kind: ingredientKindSchema,
          sortOrder: z.number().int().nonnegative().default(0),
          grams: z.number().positive().optional(),
          pctOfFinished: z.number().positive().optional(),
        })
        // Exactly one: a row is either something the baker typed in grams, or a
        // percentage carried over untouched. Accepting both would leave the
        // server picking which one is the truth.
        .refine((r) => (r.grams === undefined) !== (r.pctOfFinished === undefined), {
          message: 'Each ingredient needs exactly one of grams or pctOfFinished',
        })
    )
    .min(1),
});
export type RecipeInput = z.infer<typeof recipeInputSchema>;

/** The recipe rules, pure: nothing here touches the database. */
export function validateRecipe(
  input: RecipeInput
): { ok: true; recipe: Recipe } | { ok: false; error: string } {
  const { referenceFinishedGrams } = input;
  const entries = input.ingredients as RecipeEntry[];

  // At least one flour
  if (!entries.some((i) => i.kind === 'flour')) {
    return { ok: false, error: 'Recipe must include at least one flour ingredient' };
  }

  // Two rows with the same name silently merge in sumScaledByType, which keys
  // on name|kind — so the daily aggregate would quietly under-report.
  const names = entries.map((i) => i.name.trim());
  const duplicate = names.find((n, i) => names.indexOf(n) !== i);
  if (duplicate) {
    return { ok: false, error: `Ingredient "${duplicate}" appears twice` };
  }

  // Percentage rows have to be resolved to grams before this comparison, or a
  // mixed payload would weigh a partial sum against the whole loaf.
  const totalGrams = entries.reduce((sum, i) => sum + entryGrams(referenceFinishedGrams, i), 0);
  if (totalGrams < referenceFinishedGrams) {
    return {
      ok: false,
      error: `Total ingredient weight (${Math.round(totalGrams)}g) is less than finished loaf weight (${referenceFinishedGrams}g) — bread can't bake heavier than its dough`,
    };
  }

  return { ok: true, recipe: recipeFromEntries(referenceFinishedGrams, entries) };
}

export async function saveRecipe(
  groupId: number,
  breadTypeId: number,
  recipe: Recipe
): Promise<WriteResult> {
  const [owned] = await db
    .select({ id: breadTypes.id })
    .from(breadTypes)
    .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
    .limit(1);
  if (!owned) return { ok: false, status: 404, error: 'Bread type not found' };

  // The parent row first: it carries no ingredient data and is idempotent, and
  // "recipe row with no ingredients" is a state we already tolerate before the
  // first save.
  const [existing] = await db
    .select()
    .from(breadRecipes)
    .where(eq(breadRecipes.breadTypeId, breadTypeId))
    .limit(1);

  if (existing) {
    await db
      .update(breadRecipes)
      .set({ updatedAt: new Date() })
      .where(eq(breadRecipes.breadTypeId, breadTypeId));
  } else {
    await db.insert(breadRecipes).values({ breadTypeId });
  }

  // Delete + insert as ONE statement. neon-http has no interactive
  // transactions, so a two-statement swap can strand a bread that looks
  // configured with zero ingredients — which every read surface renders as
  // "no recipe", silently.
  const values = recipe.ingredients.map(
    (i) =>
      sql`(${breadTypeId}, ${i.name.trim()}, ${i.kind}::ingredient_kind, ${i.pctOfFinished.toFixed(4)}, ${i.sortOrder})`
  );
  await db.execute(sql`
    WITH cleared AS (
      DELETE FROM bread_recipe_ingredients WHERE bread_type_id = ${breadTypeId}
    )
    INSERT INTO bread_recipe_ingredients (bread_type_id, name, kind, pct_of_finished, sort_order)
    VALUES ${sql.join(values, sql`, `)}
  `);

  return { ok: true };
}

// ---- Bread steps ----

/**
 * Replaces a bread's "don't forget" steps whole. Validates itself, so the
 * mini-app route and an approved MCP proposal hold the same rules.
 */
export async function saveBreadSteps(
  groupId: number,
  breadTypeId: number,
  steps: BreadStep[]
): Promise<WriteResult> {
  const checked = validateBreadSteps(steps);
  if (!checked.ok) return { ok: false, status: 400, error: checked.message };

  const [owned] = await db
    .select({ id: breadTypes.id })
    .from(breadTypes)
    .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
    .limit(1);
  if (!owned) return { ok: false, status: 404, error: 'Bread type not found' };

  if (checked.steps.length === 0) {
    await db.execute(sql`DELETE FROM bread_type_steps WHERE bread_type_id = ${breadTypeId}`);
    return { ok: true };
  }

  // Delete + insert as ONE statement (neon-http has no interactive
  // transactions), so a failed insert cannot leave the bread with no steps.
  const values = checked.steps.map(
    (s, i) => sql`(${breadTypeId}, ${i}, ${s.step}, ${s.purpose})`
  );
  await db.execute(sql`
    WITH cleared AS (
      DELETE FROM bread_type_steps WHERE bread_type_id = ${breadTypeId}
    )
    INSERT INTO bread_type_steps (bread_type_id, sort_order, step, purpose)
    VALUES ${sql.join(values, sql`, `)}
  `);
  return { ok: true };
}

// ---- Prices ----

/** A bread size's default price (`bread_sizes.price`). */
export async function setSizePrice(
  groupId: number,
  breadSizeId: number,
  price: string
): Promise<WriteResult> {
  const updated = await db
    .update(breadSizes)
    .set({ price })
    .where(and(eq(breadSizes.id, breadSizeId), eq(breadSizes.groupId, groupId)))
    .returning({ id: breadSizes.id });
  if (updated.length === 0) return { ok: false, status: 404, error: 'Bread size not found' };

  // Price edits flow to the public pricelist — purge its cache.
  revalidatePublicSite(groupId);
  return { ok: true };
}

/**
 * One bread's price for one size (`bread_type_sizes.price_override`), or null to
 * remove the override. Only updates an existing link, never adds one: whether a
 * bread offers a size is not a price decision.
 */
export async function setBreadSizePriceOverride(
  groupId: number,
  breadTypeId: number,
  breadSizeId: number,
  price: string | null
): Promise<WriteResult> {
  const updated = await db
    .update(breadTypeSizes)
    .set({ priceOverride: price })
    .where(
      and(
        eq(breadTypeSizes.breadTypeId, breadTypeId),
        eq(breadTypeSizes.breadSizeId, breadSizeId),
        inArray(
          breadTypeSizes.breadTypeId,
          db.select({ id: breadTypes.id }).from(breadTypes).where(eq(breadTypes.groupId, groupId))
        ),
        inArray(
          breadTypeSizes.breadSizeId,
          db.select({ id: breadSizes.id }).from(breadSizes).where(eq(breadSizes.groupId, groupId))
        )
      )
    )
    .returning({ id: breadTypeSizes.breadTypeId });
  if (updated.length === 0) return { ok: false, status: 404, error: 'Bread size link not found' };

  revalidatePublicSite(groupId);
  return { ok: true };
}

// ---- Sizes ----

export type NewSizeBread = { breadTypeId: number; priceOverride: string | null };

/**
 * A new size at the end of the bakery's size list, active, optionally offered on
 * some breads (each at the end of that bread's sizes, with an optional own
 * price). The size and every link are ONE statement (neon-http has no
 * transactions): the size is inserted only when every listed bread is the
 * bakery's, and a failing link insert rolls the whole statement back.
 */
export async function createSize(
  groupId: number,
  size: { name: string; weightGrams: number | null; price: string; isDefault?: boolean },
  breads: NewSizeBread[] = []
): Promise<{ ok: true; sizeId: number } | { ok: false; status: 400 | 404; error: string }> {
  const breadIds = breads.map((b) => b.breadTypeId);
  const ownedOk =
    breadIds.length === 0
      ? sql`true`
      : sql`(SELECT count(*) FROM bread_types WHERE group_id = ${groupId} AND id IN (${sql.join(
          breadIds.map((id) => sql`${id}`),
          sql`, `
        )})) = ${new Set(breadIds).size}`;
  const links =
    breads.length === 0
      ? sql``
      : sql`, links AS (
          INSERT INTO bread_type_sizes (bread_type_id, bread_size_id, price_override, sort_order)
          SELECT v.bread_type_id, (SELECT id FROM new_size), v.price_override::numeric,
                 coalesce((SELECT max(sort_order) FROM bread_type_sizes WHERE bread_type_id = v.bread_type_id), -1) + 1
          FROM (VALUES ${sql.join(
            breads.map((b) => sql`(${b.breadTypeId}::int, ${b.priceOverride}::text)`),
            sql`, `
          )}) AS v(bread_type_id, price_override)
          WHERE EXISTS (SELECT 1 FROM new_size)
        )`;
  const result = await db.execute(sql`
    WITH new_size AS (
      INSERT INTO bread_sizes (group_id, name, weight_grams, price, is_default, is_active, sort_order)
      SELECT ${groupId}, ${size.name}, ${size.weightGrams}, ${size.price}, ${size.isDefault ?? false}, true,
             coalesce((SELECT max(sort_order) FROM bread_sizes WHERE group_id = ${groupId}), -1) + 1
      WHERE ${ownedOk}
      RETURNING id
    )${links}
    SELECT id FROM new_size
  `);
  const out = ((result as unknown as { rows?: { id: number }[] }).rows ?? (result as unknown as { id: number }[]));
  if (out.length === 0) return { ok: false, status: 404, error: 'Bread type not found' };

  // A bare size isn't on the public pricelist until it is linked to a bread.
  if (breads.length > 0) revalidatePublicSite(groupId);
  return { ok: true, sizeId: Number(out[0].id) };
}

/** A size's name. Duplicates are not checked here (the app allows them). */
export async function renameSize(
  groupId: number,
  breadSizeId: number,
  name: string
): Promise<WriteResult> {
  const updated = await db
    .update(breadSizes)
    .set({ name })
    .where(and(eq(breadSizes.id, breadSizeId), eq(breadSizes.groupId, groupId)))
    .returning({ id: breadSizes.id });
  if (updated.length === 0) return { ok: false, status: 404, error: 'Bread size not found' };

  revalidatePublicSite(groupId);
  return { ok: true };
}

/**
 * Offers one size on one bread, appended at the end of the bread's sizes.
 * Additive: other sizes and their prices are untouched. An existing link is left
 * as it is and answered `alreadyEnabled`.
 */
export async function addSizeToBread(
  groupId: number,
  breadTypeId: number,
  breadSizeId: number,
  priceOverride: string | null
): Promise<{ ok: true; alreadyEnabled: boolean } | { ok: false; status: 400 | 404; error: string }> {
  const [breadType] = await db
    .select({ id: breadTypes.id })
    .from(breadTypes)
    .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
    .limit(1);
  if (!breadType) return { ok: false, status: 404, error: 'Bread type not found' };

  const [size] = await db
    .select({ id: breadSizes.id })
    .from(breadSizes)
    .where(and(eq(breadSizes.id, breadSizeId), eq(breadSizes.groupId, groupId)))
    .limit(1);
  if (!size) return { ok: false, status: 400, error: 'Size does not belong to this group' };

  const [existing] = await db
    .select({ breadSizeId: breadTypeSizes.breadSizeId })
    .from(breadTypeSizes)
    .where(and(eq(breadTypeSizes.breadTypeId, breadTypeId), eq(breadTypeSizes.breadSizeId, breadSizeId)))
    .limit(1);
  if (existing) return { ok: true, alreadyEnabled: true };

  const [{ maxSort }] = await db
    .select({ maxSort: sql<number>`coalesce(max(${breadTypeSizes.sortOrder}), -1)` })
    .from(breadTypeSizes)
    .where(eq(breadTypeSizes.breadTypeId, breadTypeId));

  await db.insert(breadTypeSizes).values({ breadTypeId, breadSizeId, priceOverride, sortOrder: maxSort + 1 });

  revalidatePublicSite(groupId);
  return { ok: true, alreadyEnabled: false };
}

// ---- Breads ----

export type NewBreadSize = { breadSizeId: number; priceOverride: string | null };

/**
 * A new bread at the end of the bakery's bread list, active, with the app's
 * defaults: every active default size and every active default addition, each in
 * its own list's order. The listed sizes go on top, after the defaults, in the
 * order given; a listed size that is already a default keeps its default place
 * and takes the listed own price. The bread and every link are ONE statement
 * (neon-http has no transactions): nothing is written unless every listed size
 * is the bakery's and active.
 */
export async function createBreadType(
  groupId: number,
  bread: { name: string; description?: string | null },
  sizes: NewBreadSize[] = []
): Promise<{ ok: true; breadTypeId: number } | { ok: false; status: 400 | 404; error: string }> {
  const listed: NewBreadSize[] = [];
  for (const s of sizes) if (!listed.some((l) => l.breadSizeId === s.breadSizeId)) listed.push(s);

  const listedValues =
    listed.length === 0
      ? sql`SELECT NULL::int AS size_id, NULL::text AS price_override, NULL::int AS ord WHERE false`
      : sql`SELECT * FROM (VALUES ${sql.join(
          listed.map((s, i) => sql`(${s.breadSizeId}::int, ${s.priceOverride}::text, ${i}::int)`),
          sql`, `
        )}) AS lv(size_id, price_override, ord)`;
  const sizesOk =
    listed.length === 0
      ? sql`true`
      : sql`(SELECT count(*) FROM bread_sizes WHERE group_id = ${groupId} AND is_active
              AND id IN (${sql.join(
                listed.map((s) => sql`${s.breadSizeId}`),
                sql`, `
              )})) = ${listed.length}`;

  const result = await db.execute(sql`
    WITH new_bread AS (
      INSERT INTO bread_types (group_id, name, description, sort_order, is_active)
      SELECT ${groupId}, ${bread.name}, ${bread.description ?? null},
             coalesce((SELECT max(sort_order) FROM bread_types WHERE group_id = ${groupId}), -1) + 1, true
      WHERE ${sizesOk}
      RETURNING id
    ),
    listed AS (${listedValues}),
    wanted AS (
      SELECT s.id AS size_id, 0 AS grp, s.sort_order AS k1, s.id AS k2
      FROM bread_sizes s
      WHERE s.group_id = ${groupId} AND s.is_default AND s.is_active
      UNION ALL
      SELECT l.size_id, 1, l.ord, 0
      FROM listed l
      WHERE NOT EXISTS (
        SELECT 1 FROM bread_sizes d
        WHERE d.id = l.size_id AND d.group_id = ${groupId} AND d.is_default AND d.is_active
      )
    ),
    size_links AS (
      INSERT INTO bread_type_sizes (bread_type_id, bread_size_id, price_override, sort_order)
      SELECT (SELECT id FROM new_bread), w.size_id, l.price_override::numeric,
             (row_number() OVER (ORDER BY w.grp, w.k1, w.k2) - 1)::int
      FROM wanted w LEFT JOIN listed l ON l.size_id = w.size_id
      WHERE EXISTS (SELECT 1 FROM new_bread)
    ),
    addition_links AS (
      INSERT INTO bread_type_additions (bread_type_id, bread_addition_id, sort_order)
      SELECT (SELECT id FROM new_bread), a.id,
             (row_number() OVER (ORDER BY a.sort_order, a.id) - 1)::int
      FROM bread_additions a
      WHERE a.group_id = ${groupId} AND a.is_default AND a.is_active AND EXISTS (SELECT 1 FROM new_bread)
    )
    SELECT id FROM new_bread
  `);
  const out = ((result as unknown as { rows?: { id: number }[] }).rows ?? (result as unknown as { id: number }[]));
  if (out.length === 0) return { ok: false, status: 400, error: 'Size not found or turned off' };

  revalidatePublicSite(groupId);
  return { ok: true, breadTypeId: Number(out[0].id) };
}

/** A bread's name. Duplicates are not checked here (the app allows them). */
export async function renameBread(groupId: number, breadTypeId: number, name: string): Promise<WriteResult> {
  const updated = await db
    .update(breadTypes)
    .set({ name })
    .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
    .returning({ id: breadTypes.id });
  if (updated.length === 0) return { ok: false, status: 404, error: 'Bread type not found' };

  revalidatePublicSite(groupId);
  return { ok: true };
}

/** Turns a bread on or off (the `is_active` flag the order form and the site follow). */
export async function setBreadActive(groupId: number, breadTypeId: number, active: boolean): Promise<WriteResult> {
  const updated = await db
    .update(breadTypes)
    .set({ isActive: active })
    .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
    .returning({ id: breadTypes.id });
  if (updated.length === 0) return { ok: false, status: 404, error: 'Bread type not found' };

  revalidatePublicSite(groupId);
  return { ok: true };
}

// ---- Bulk tiers ----

export async function upsertTier(
  groupId: number,
  t: { breadSizeId: number; breadTypeId: number | null; minQty: number; price: string }
): Promise<
  | { ok: true; tier: typeof breadSizeTiers.$inferSelect }
  | { ok: false; status: 404; error: string }
> {
  const { breadSizeId, breadTypeId, minQty, price } = t;

  const [size] = await db
    .select({ id: breadSizes.id })
    .from(breadSizes)
    .where(and(eq(breadSizes.id, breadSizeId), eq(breadSizes.groupId, groupId)))
    .limit(1);
  if (!size) return { ok: false, status: 404, error: 'Size not found' };

  if (breadTypeId != null) {
    const [type] = await db
      .select({ id: breadTypes.id })
      .from(breadTypes)
      .where(and(eq(breadTypes.id, breadTypeId), eq(breadTypes.groupId, groupId)))
      .limit(1);
    if (!type) return { ok: false, status: 404, error: 'Type not found' };
  }

  // Idempotent upsert: clear any existing row for this exact tuple, then insert.
  // Handles the null-breadTypeId "default" case, which a unique index can't
  // dedupe because SQL treats NULLs as distinct.
  const typeCond =
    breadTypeId == null
      ? sql`${breadSizeTiers.breadTypeId} IS NULL`
      : eq(breadSizeTiers.breadTypeId, breadTypeId);
  await db
    .delete(breadSizeTiers)
    .where(
      and(
        eq(breadSizeTiers.groupId, groupId),
        eq(breadSizeTiers.breadSizeId, breadSizeId),
        typeCond,
        eq(breadSizeTiers.minQty, minQty)
      )
    );
  const [row] = await db
    .insert(breadSizeTiers)
    .values({ groupId, breadSizeId, breadTypeId, minQty, price })
    .returning();

  // Tiers drive the public "deals" — purge the cached pricelist.
  revalidatePublicSite(groupId);
  return { ok: true, tier: row };
}

export async function deleteTier(
  groupId: number,
  ref: { id: number } | { breadSizeId: number; breadTypeId: number | null; minQty: number }
): Promise<WriteResult> {
  if ('id' in ref) {
    // The route's long-standing behaviour: deleting a tier that is already gone
    // is not an error.
    await db
      .delete(breadSizeTiers)
      .where(and(eq(breadSizeTiers.id, ref.id), eq(breadSizeTiers.groupId, groupId)));
    revalidatePublicSite(groupId);
    return { ok: true };
  }

  const typeCond =
    ref.breadTypeId == null
      ? sql`${breadSizeTiers.breadTypeId} IS NULL`
      : eq(breadSizeTiers.breadTypeId, ref.breadTypeId);
  const deleted = await db
    .delete(breadSizeTiers)
    .where(
      and(
        eq(breadSizeTiers.groupId, groupId),
        eq(breadSizeTiers.breadSizeId, ref.breadSizeId),
        typeCond,
        eq(breadSizeTiers.minQty, ref.minQty)
      )
    )
    .returning({ id: breadSizeTiers.id });
  if (deleted.length === 0) return { ok: false, status: 404, error: 'Tier not found' };

  revalidatePublicSite(groupId);
  return { ok: true };
}

// ---- Ingredient prices ----

/** One home-made ingredient's settings (starter, tangzhong). */
export const homeMadeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['starter', 'tangzhong']),
  flourName: z.string().trim().min(1).max(100).nullable(),
  liquidName: z.string().trim().min(1).max(100),
  liquidKind: z.enum(['water', 'other']),
  hydrationPct: z.number().int().min(1).max(1000),
  wasteFactor: z.number().min(1).max(10),
});

type PriceInput = { name: string; kind: IngredientKind; pricePerKg: string };

/**
 * The rules for a prices body, pure: no typed price for a home-made kind
 * (starter, tangzhong: derived from its settings) and no key twice. Readable
 * messages, because the unique index would answer with a Postgres error.
 */
export function validateIngredientBook(prices: PriceInput[]): { ok: true } | { ok: false; error: string } {
  const nameOf = (key: string) => key.slice(0, key.lastIndexOf('|'));
  const priceKeys = prices.map((p) => priceKey(p.name, p.kind));

  const homeMadeTyped = prices.find((p) => isHomeMadeKind(p.kind));
  if (homeMadeTyped) {
    return { ok: false, error: `The ${homeMadeTyped.kind} price is derived from its settings` };
  }
  const dupPrice = priceKeys.find((k, i) => priceKeys.indexOf(k) !== i);
  if (dupPrice) return { ok: false, error: `Ingredient "${nameOf(dupPrice)}" appears twice` };
  return { ok: true };
}

export { hasControlChars };

/**
 * The settings rules both the catalogue editor and an MCP proposal enforce:
 * names present and clean (the shared homeMadeConflict), and, when creating, a
 * name and kind not already saved. A liquid is water or a bought `other`, so it
 * can never be home-made. A coded refusal with an English message, or null when
 * fine. A null flour is allowed (not set up yet); a blank one is not.
 */
export async function checkHomeMade(
  groupId: number,
  s: HomeMadeSettings,
  opts: { create?: boolean } = {}
): Promise<{ code: 'blank' | 'control_chars' | 'exists'; error: string } | null> {
  const name = s.name.trim();
  const flourName = s.flourName === null ? null : s.flourName.trim();
  const liquidName = s.liquidName.trim();
  if (flourName === '' || liquidName === '') return { code: 'blank', error: 'Names cannot be blank' };
  if ([flourName ?? '', liquidName].some(hasControlChars)) {
    return { code: 'control_chars', error: 'Names cannot contain line breaks or control characters' };
  }
  const saved = opts.create
    ? await db
        .select({ name: homeMadeIngredients.name, kind: homeMadeIngredients.kind })
        .from(homeMadeIngredients)
        .where(eq(homeMadeIngredients.groupId, groupId))
        .orderBy(asc(homeMadeIngredients.kind), asc(homeMadeIngredients.name))
    : [];
  const conflict = homeMadeConflict({ name, kind: s.kind }, saved, opts);
  if (!conflict) return null;
  const error =
    conflict.code === 'blank'
      ? 'Names cannot be blank'
      : conflict.code === 'control_chars'
        ? 'Names cannot contain line breaks or control characters'
        : `"${name}" already exists as a ${s.kind}`;
  return { code: conflict.code, error };
}

/**
 * Replace the group's whole price book in ONE statement (neon-http has no
 * interactive transactions, so a two-statement swap can strand a half-saved
 * book). Prices only: it never touches home_made_ingredients. A typed price for
 * a home-made kind is refused earlier, by validateIngredientBook.
 *
 * Upsert-then-prune rather than delete-then-insert. Every statement inside a
 * WITH sees the same snapshot, so a DELETE in one CTE does not clear the way
 * for an INSERT in another: the unique index still sees the old rows and
 * rejects the new ones. The prune and the upsert touch disjoint keys, so
 * sharing a snapshot is safe. The list arrives as JSON through
 * jsonb_to_recordset so an empty list stays a valid statement.
 */
export async function saveIngredientBook(groupId: number, prices: PriceInput[]): Promise<WriteResult> {
  const pricesJson = JSON.stringify(prices.map((p) => ({ name: p.name.trim(), kind: p.kind, price: p.pricePerKg })));
  await db.execute(sql`
    WITH p_in AS (
           SELECT name, kind, price::numeric AS price_per_kg
           FROM jsonb_to_recordset(${pricesJson}::jsonb) AS x(name varchar, kind ingredient_kind, price text)
         ),
         p_up AS (
           INSERT INTO ingredient_prices (group_id, name, kind, price_per_kg, created_at, updated_at)
           SELECT ${groupId}, name, kind, price_per_kg, now(), now() FROM p_in
           ON CONFLICT (group_id, name, kind)
           DO UPDATE SET price_per_kg = EXCLUDED.price_per_kg, updated_at = now()
         )
    DELETE FROM ingredient_prices
    WHERE group_id = ${groupId} AND (name, kind) NOT IN (SELECT name, kind FROM p_in)
  `);
  return { ok: true };
}

/** Removes one home-made ingredient's settings. A recipe row using the name stays; it reads as not set up. */
export async function deleteHomeMade(
  groupId: number,
  name: string,
  kind: HomeMadeKind
): Promise<WriteResult> {
  const deleted = await db
    .delete(homeMadeIngredients)
    .where(
      and(
        eq(homeMadeIngredients.groupId, groupId),
        eq(homeMadeIngredients.name, name.trim()),
        eq(homeMadeIngredients.kind, kind)
      )
    )
    .returning({ id: homeMadeIngredients.id });
  if (deleted.length === 0) return { ok: false, status: 404, error: 'Home-made ingredient not found' };
  return { ok: true };
}

/**
 * One home-made ingredient's settings: a single upsert, pruning nothing. The
 * kinds cannot overlap with bought ones, so no typed price needs dropping.
 */
export async function upsertHomeMade(groupId: number, s: HomeMadeSettings): Promise<WriteResult> {
  const name = s.name.trim();
  await db.execute(sql`
    INSERT INTO home_made_ingredients
        (group_id, name, kind, flour_name, liquid_name, liquid_kind, hydration_pct, waste_factor, created_at, updated_at)
      VALUES (${groupId}, ${name}, ${s.kind}::ingredient_kind, ${s.flourName?.trim() ?? null},
              ${s.liquidName.trim()}, ${s.liquidKind}::ingredient_kind, ${s.hydrationPct},
              ${s.wasteFactor.toFixed(2)}::numeric, now(), now())
      ON CONFLICT (group_id, name, kind)
      DO UPDATE SET flour_name = EXCLUDED.flour_name, liquid_name = EXCLUDED.liquid_name,
                    liquid_kind = EXCLUDED.liquid_kind, hydration_pct = EXCLUDED.hydration_pct,
                    waste_factor = EXCLUDED.waste_factor, updated_at = now()
  `);
  return { ok: true };
}

/** Removes one ingredient price; a home-made kind has none stored. */
export async function deleteIngredientPrice(
  groupId: number,
  name: string,
  kind: IngredientKind
): Promise<WriteResult> {
  if (isHomeMadeKind(kind)) {
    return { ok: false, status: 400, error: `The ${kind} price is derived from its settings` };
  }
  const deleted = await db
    .delete(ingredientPrices)
    .where(
      and(eq(ingredientPrices.groupId, groupId), eq(ingredientPrices.name, name.trim()), eq(ingredientPrices.kind, kind))
    )
    .returning({ id: ingredientPrices.id });
  if (deleted.length === 0) return { ok: false, status: 404, error: 'Ingredient price not found' };
  return { ok: true };
}

/**
 * One ingredient's price per kilo. A single upsert: unlike the price-book save
 * it prunes nothing, so a proposal for one ingredient cannot drop the others.
 * A home-made kind's price is derived from its settings, never stored here.
 */
export async function upsertIngredientPrice(
  groupId: number,
  p: { name: string; kind: IngredientKind; pricePerKg: string }
): Promise<WriteResult> {
  if (isHomeMadeKind(p.kind)) {
    return { ok: false, status: 400, error: `The ${p.kind} price is derived from its settings` };
  }
  const name = p.name.trim();
  await db
    .insert(ingredientPrices)
    .values({ groupId, name, kind: p.kind, pricePerKg: p.pricePerKg })
    .onConflictDoUpdate({
      target: [ingredientPrices.groupId, ingredientPrices.name, ingredientPrices.kind],
      set: { pricePerKg: p.pricePerKg, updatedAt: sql`now()` },
    });
  return { ok: true };
}
