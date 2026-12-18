import { createMcpHandler } from 'mcp-handler';
import { z } from 'zod/v4';
import { MAX_BREAD_STEPS, MAX_PURPOSE_LENGTH, MAX_STEP_LENGTH } from '@/lib/bread-steps';
import { createProposal } from '@/lib/proposals/engine';
import {
  breadActiveProposalSchema,
  breadNameProposalSchema,
  breadPriceProposalSchema,
  breadStepsProposalSchema,
  dealProposalSchema,
  homeMadeProposalSchema,
  breadSizeProposalSchema,
  homeMadeRemovalProposalSchema,
  ingredientPriceProposalSchema,
  newBreadProposalSchema,
  newSizeProposalSchema,
  recipeProposalSchema,
  sizeNameProposalSchema,
  sizePriceProposalSchema,
  type ProposalInput,
} from '@/lib/proposals/types';
import {
  ToolInputError,
  getIngredientPrices,
  getLoafCosts,
  getOrders,
  getRecipes,
  getSales,
  listBreads,
} from './reads';

/**
 * The bakery MCP server: six read tools and fourteen propose tools, bound to one
 * bakery. A propose tool stores a pending proposal and changes nothing; only the
 * owner's approval on the chat's card applies it (see the decision route), and
 * there is deliberately no tool that approves or rejects.
 *
 * The handler is built per request around the bakery the bearer key resolved
 * to, so no tool ever takes a bakery id from Claude.
 */

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

const ok = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

const IDS = 'Ids come from list_breads, get_recipes or get_ingredient_prices.';
const MONEY = 'Money is a decimal string such as "32" or "32.50", in shekels.';
const PROPOSES =
  'This only proposes: nothing changes until the owner approves it on the card in the chat. ' +
  'Propose only what the user asked for or agreed to, and one change per proposal.';

/** Runs one tool call with the [mcp] timing line; an expected input error goes back to Claude as its text. */
async function run(groupId: number, tool: string, work: () => Promise<ToolResult>): Promise<ToolResult> {
  const started = Date.now();
  let outcome = 'ok';
  try {
    const result = await work();
    if (result.isError) outcome = 'err';
    return result;
  } catch (e) {
    outcome = 'err';
    if (e instanceof ToolInputError) return fail(e.message);
    // Drizzle's message embeds the query parameters (prices, recipe numbers):
    // log only the underlying cause.
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
    console.error(`[mcp] ${tool} failed group=${groupId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    return fail('Internal error. Nothing was changed. Try again later.');
  } finally {
    console.log(`[mcp] group=${groupId} tool=${tool} ms=${Date.now() - started} ${outcome}`);
  }
}

export function mcpHandlerForGroup(groupId: number): (req: Request) => Promise<Response> {
  return createMcpHandler(
    (server) => {
      const read = (
        name: string,
        title: string,
        description: string,
        inputSchema: z.ZodObject,
        work: (args: never) => Promise<unknown>
      ) =>
        server.registerTool(
          name,
          { title, description, inputSchema, annotations: { readOnlyHint: true } },
          ((args: never) => run(groupId, name, async () => ok(await work(args)))) as never
        );

      const propose = (
        name: string,
        title: string,
        description: string,
        inputSchema: z.ZodObject,
        toInput: (args: never) => ProposalInput
      ) =>
        server.registerTool(
          name,
          { title, description: `${description} ${PROPOSES}`, inputSchema, annotations: { readOnlyHint: false, destructiveHint: false } },
          ((args: never) =>
            run(groupId, name, async () => {
              const res = await createProposal(groupId, toInput(args));
              if (!res.ok) return fail(res.error);
              const p = res.proposal;
              return ok({ proposalId: p.id, status: 'pending', summary: p.summaryHe, expiresAt: p.expiresAt });
            })) as never
        );

      read(
        'list_breads',
        'List breads',
        'Every bread of the bakery, inactive ones included (marked active:false), with its sizes (id, weight, the size\'s own price, ' +
          'this bread\'s own price override if any, and the price that applies), its quantity deals (dealScope "size" is the size-wide deal ' +
          'for a size this bread offers, "bread" is a deal for this bread alone and wins over the size-wide one at the same quantity), ' +
          'its additions, and its don\'t-forget steps (step + purpose, in order). Also the additions surcharge, and a top-level sizes list: every size of the bakery (id, name, weight, price, active, isDefault: the sizes every new bread gets on its own), including sizes on no bread and sizes that are turned off. Ids are used by the propose tools. ' + MONEY,
        z.object({}),
        () => listBreads(groupId)
      );
      read(
        'get_recipes',
        'Get recipes',
        'Recipes of the breads that have one: ingredients with name, kind (flour, water, salt, starter, tangzhong, other), pctOfFinished ' +
          '(grams per 100 g of finished loaf, bake loss included, so a recipe sums to a little over 100) and bakersPct (percent of the flour), ' +
          'the total hydration and when the recipe last changed. Hydration counts the flour and liquid inside home-made ingredients ' +
          '(starters, tangzhong) by their own hydration; hydrationLeavesOut names starters and tangzhong with no settings, which it cannot count. ' +
          'Pass breadTypeId for one bread.',
        z.object({ breadTypeId: z.number().int().positive().optional() }),
        (args: { breadTypeId?: number }) => getRecipes(groupId, args.breadTypeId)
      );
      read(
        'get_ingredient_prices',
        'Get ingredient prices',
        'Price per kg of each priced ingredient (name and kind); homeMade, the ingredients the bakery makes itself (every starter and tangzhong) with their flour, liquid, hydration (liquid per 100 g flour), waste factor and derived ' +
          'price per kg (setUp false: no flour chosen yet, so unpriced); and the ingredients used in recipes that have no price yet. ' +
          'Tangzhong is its own kind (recipe rows use kind "tangzhong"); only starter and tangzhong are home-made. Both are priced from their flour, liquid, hydration and waste, not typed. ' +
          'usedBy lists the breads (or, for a flour or liquid a home-made entry is made from, the entries) that use each price and each home-made entry; only entries with an empty usedBy can be removed. ' + MONEY,
        z.object({}),
        () => getIngredientPrices(groupId)
      );
      read(
        'get_loaf_costs',
        'Get loaf costs',
        'Per bread and size with a weight: ingredient cost of one loaf, cost per kg, the selling price that applies and the margin. ' +
          'When complete is false some ingredients have no price: cost is then only the priced part, margin is null, and unpriced lists what is missing. ' +
          'Never treat an incomplete cost as the real one.',
        z.object({}),
        () => getLoafCosts(groupId)
      );
      read(
        'get_sales',
        'Get sales',
        'Units sold per bread and size per month, and per month the orders, units and amount billed, for orders delivered in a year ' +
          '(Israel calendar). year defaults to the current one.',
        z.object({ year: z.number().int().optional() }),
        (args: { year?: number }) => getSales(groupId, args.year)
      );
      read(
        'get_orders',
        'Get orders',
        'Orders with the customer\'s name, lines, status and payment, one way at a time: day ("today", "tomorrow", "yesterday" or YYYY-MM-DD) ' +
          'for the orders baked that day; from and to (YYYY-MM-DD, both included, at most 31 days) for the orders baked on those days; ' +
          'or open: true for every order not yet delivered or cancelled. With nothing passed it returns today. ' +
          'A day means the baking day (a בהקדם order is on its baking day once the bakers have answered); delivered orders are kept, cancelled ones are left out. ' +
          'open also includes בהקדם orders nobody has given a mixing day yet (bakeDay null). Dates are Israel calendar days. ' +
          'status: pending = waiting for approval, then confirmed, baking, ready, delivered. delivery true is a delivery, false a pickup. ' +
          'paid and owed: owed is what is still to collect ("0.00" when paid, else the total less any payment made in advance). ' +
          'items are in the staff\'s Hebrew wording (bread, size, additions) with qty. Phones and addresses are not available. ' +
          'Returns { from, to, orders } (from and to are null for open). A day or a range is in baking-day order; open lists the בהקדם orders with no day yet first, then by baking day. ' + MONEY,
        z.object({
          day: z.string().optional(),
          from: z.string().optional(),
          to: z.string().optional(),
          open: z.boolean().optional(),
        }),
        (args: { day?: string; from?: string; to?: string; open?: boolean }) => getOrders(groupId, args)
      );

      propose(
        'propose_recipe',
        'Propose a recipe change',
        'Replace one bread\'s whole ingredient list. Send every ingredient the recipe should have afterwards: rows missing from the list are removed. ' +
          'Give each row exactly one of pctOfFinished (grams per 100 g of finished loaf) or grams (then referenceFinishedGrams is the finished loaf weight those grams are for). ' +
          'Names are free text; keep the existing spelling of an ingredient so its price still applies. ' + IDS,
        recipeProposalSchema,
        (args: z.infer<typeof recipeProposalSchema>) => ({ kind: 'recipe', ...args })
      );
      propose(
        'propose_size_price',
        'Propose a size price',
        'Change the price of a size, which applies to every bread of that size that has no price of its own. ' + IDS + ' ' + MONEY,
        sizePriceProposalSchema,
        (args: z.infer<typeof sizePriceProposalSchema>) => ({ kind: 'size_price', ...args })
      );
      propose(
        'propose_bread_price',
        'Propose a bread price',
        'Set one bread\'s own price for a size it already offers, or pass price null to remove it so the size\'s price applies again. ' +
          'It never adds a size to a bread. ' + IDS + ' ' + MONEY,
        breadPriceProposalSchema,
        (args: z.infer<typeof breadPriceProposalSchema>) => ({ kind: 'bread_price', ...args })
      );
      propose(
        'propose_deal',
        'Propose a quantity deal',
        'Set, change or remove (price null) a quantity deal: minQty units of a size for the given total price. ' +
          'breadTypeId null is the size-wide deal, a bread id makes it that bread\'s own deal. ' + IDS + ' ' + MONEY,
        dealProposalSchema,
        (args: z.infer<typeof dealProposalSchema>) => ({ kind: 'deal', ...args })
      );
      propose(
        'propose_ingredient_price',
        'Propose an ingredient price',
        'Set the price per kg of one ingredient, by its name and kind exactly as get_ingredient_prices shows them. ' +
          'Pass pricePerKg null to remove the price of an ingredient nothing uses (usedBy empty in get_ingredient_prices). Only that ingredient changes. Starter and tangzhong prices cannot be set here (use propose_home_made_ingredient). ' + MONEY,
        ingredientPriceProposalSchema,
        (args: z.infer<typeof ingredientPriceProposalSchema>) => ({ kind: 'ingredient_price', ...args })
      );
      propose(
        'propose_home_made_ingredient',
        'Propose home-made ingredient settings',
        'Set how one home-made ingredient is made: one flour, one liquid, hydration (liquid per 100 g of flour) and a waste factor (1 or more), ' +
          'by its name and kind (starter or tangzhong) as get_ingredient_prices shows them. Its price per kg is then derived from them. ' +
          'Home-made means starter or tangzhong only; an "other" ingredient is always bought and priced with propose_ingredient_price. ' +
          'Usual hydration: regular starter 100, stiff starter 50-60, tangzhong 500 (1:5). ' +
          'Names are free text; keep the existing spelling of an ingredient so recipes and prices still match it.',
        homeMadeProposalSchema,
        (args: z.infer<typeof homeMadeProposalSchema>) => ({ kind: 'home_made', ...args })
      );
      propose(
        'propose_remove_home_made_ingredient',
        'Propose removing a home-made ingredient',
        'Remove a home-made ingredient (starter or tangzhong, by its name and kind as get_ingredient_prices shows them) that no recipe uses ' +
          '(usedBy empty). One a recipe uses cannot be removed here.',
        homeMadeRemovalProposalSchema,
        (args: z.infer<typeof homeMadeRemovalProposalSchema>) => ({ kind: 'home_made', remove: true, ...args })
      );
      propose(
        'propose_bread_steps',
        'Propose don\'t-forget steps',
        'Replace one bread\'s whole list of don\'t-forget steps, in order. Each step is what to do plus why it matters (both required). ' +
          `An empty list removes all of them. Up to ${MAX_BREAD_STEPS} steps; step up to ${MAX_STEP_LENGTH} characters, purpose up to ${MAX_PURPOSE_LENGTH}, no line breaks. ` + IDS,
        breadStepsProposalSchema,
        (args: z.infer<typeof breadStepsProposalSchema>) => ({ kind: 'bread_steps', ...args })
      );
      propose(
        'propose_new_size',
        'Propose a new size',
        'Add a new size (name, weight in grams, price), optionally offered on some breads at once through breads: [{ breadTypeId, price? }]. ' +
          'The weight is required. The size is created active and not the default; a name another size already has (turned-off ones included, case-insensitive) is refused. A bread\'s price is optional: leaving it out means the size\'s price applies to that bread. ' +
          'Do not list the same bread twice. Changing a size\'s weight, turning a size on or off, deleting a size, removing it from a bread and reordering are not available here. ' + IDS + ' ' + MONEY,
        newSizeProposalSchema,
        (args: z.infer<typeof newSizeProposalSchema>) => ({ kind: 'new_size', ...args })
      );
      propose(
        'propose_size_name',
        'Propose a size name',
        'Rename a size. The new name shows everywhere the size appears, past orders included. ' +
          'Changing a size\'s weight, turning a size on or off, deleting a size, removing it from a bread and reordering are not available here. ' + IDS,
        sizeNameProposalSchema,
        (args: z.infer<typeof sizeNameProposalSchema>) => ({ kind: 'size_name', ...args })
      );
      propose(
        'propose_bread_size',
        'Propose adding a size to a bread',
        'Offer an existing size (see sizes in list_breads) on a bread. The bread price is optional: leaving it out means the size\'s price applies. ' +
          'A size that is turned off can\'t be added. Changing a size\'s weight, turning a size on or off, deleting a size, removing it from a bread and reordering are not available here. ' + IDS + ' ' + MONEY,
        breadSizeProposalSchema,
        (args: z.infer<typeof breadSizeProposalSchema>) => ({ kind: 'bread_size', ...args })
      );
      const BREAD_NOT_HERE =
        'Deleting a bread, removing a size from a bread, a bread\'s additions, the website badge and photo, the order of breads and the description are not available here. ';
      propose(
        'propose_new_bread',
        'Propose a new bread',
        'Add a new bread (name). It is created on, so it shows on the order form and the website at once, at the end of the bread list, ' +
          'with every active default size (isDefault in the sizes of list_breads) and the bakery\'s default additions. ' +
          'sizes: [{ breadSizeId, price? }] adds more sizes, each with an optional own price; leaving the price out means the size\'s price applies. ' +
          'A listed size that is already a default keeps its place; turned-off sizes can\'t be listed. Do not list the same size twice. ' +
          'A name another bread has is refused, turned-off breads included (a turned-off bread can be turned back on with propose_bread_active). ' +
          'After approval, use propose_recipe, propose_bread_steps and propose_deal for the new bread. ' +
          BREAD_NOT_HERE + IDS + ' ' + MONEY,
        newBreadProposalSchema,
        (args: z.infer<typeof newBreadProposalSchema>) => ({ kind: 'new_bread', ...args })
      );
      propose(
        'propose_bread_name',
        'Propose a bread name',
        'Rename a bread. The new name shows everywhere the bread appears, past orders included. A name another bread has is refused. ' +
          BREAD_NOT_HERE + IDS,
        breadNameProposalSchema,
        (args: z.infer<typeof breadNameProposalSchema>) => ({ kind: 'bread_name', ...args })
      );
      propose(
        'propose_bread_active',
        'Propose turning a bread off or on',
        'Turn a bread off (active false) or back on (active true). Off removes the bread from the order form and the website and keeps its orders, recipe, sizes and prices; on brings it back as it was. ' +
          BREAD_NOT_HERE + IDS,
        breadActiveProposalSchema,
        (args: z.infer<typeof breadActiveProposalSchema>) => ({ kind: 'bread_active', ...args })
      );
    },
    { serverInfo: { name: 'bakery', version: '1.0.0' } }
  );
}
