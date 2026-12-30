import {
  pgTable,
  pgEnum,
  serial,
  text,
  integer,
  decimal,
  numeric,
  timestamp,
  date,
  varchar,
  boolean,
  jsonb,
  bigint,
  doublePrecision,
  index,
  uniqueIndex,
  primaryKey,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { StoredShabbatTimes } from '../lib/shabbat-view';
import type { OrderButtonAction } from '../lib/order-buttons';
import type { ChatContent, ChatStatus } from '../lib/wa-chat-types';

// Ordered list controlling section order + visibility on the public site.
export type SectionConfig = { key: string; visible: boolean };

// ---- Enums ----

export const languageEnum = pgEnum('language', ['en', 'he']);

export const memberRoleEnum = pgEnum('member_role', [
  'owner',
  'manager',
  'baker',
  'driver',
]);

export const inviteStatusEnum = pgEnum('invite_status', [
  'pending',
  'accepted',
  'declined',
  'expired',
]);

export const deliveryTypeEnum = pgEnum('delivery_type', [
  'weekly',
  'shabbat',
  'specific_date',
  'asap',
]);

export const orderStatusEnum = pgEnum('order_status', [
  'pending',
  'confirmed',
  'baking',
  'ready',
  'delivered',
  'cancelled',
]);

export const paymentTypeEnum = pgEnum('payment_type', [
  'payment',
  'charge',
  'adjustment',
]);

export const ingredientKindEnum = pgEnum('ingredient_kind', [
  'flour',
  'water',
  'salt',
  'starter',
  'other',
  'tangzhong',
]);

// Bakery MCP proposals (src/lib/proposals). 'applying' is the transient state of
// an approval that has claimed the row and is running the stale check and write.
export const proposalKindEnum = pgEnum('change_proposal_kind', [
  'recipe',
  'size_price',
  'bread_price',
  'deal',
  'ingredient_price',
  'home_made',
  'bread_steps',
  'new_size',
  'size_name',
  'bread_size',
  'new_bread',
  'bread_name',
  'bread_active',
]);

export const proposalStatusEnum = pgEnum('change_proposal_status', [
  'pending',
  'applying',
  'applied',
  'rejected',
  'expired',
  'stale',
  'failed',
]);

export const reminderOccasionEnum = pgEnum('reminder_occasion', [
  'week_start',
  'shabbat',
  // Auto-sent twice a week to customers with an active recurring order.
  'recurring',
]);

export const reminderSendStatusEnum = pgEnum('reminder_send_status', [
  'sent',
  'failed',
]);

// ---- Tables ----

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  telegramId: varchar('telegram_id', { length: 50 }).notNull().unique(),
  name: varchar('name', { length: 255 }).notNull(),
  language: languageEnum('language').notNull().default('he'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const groups = pgTable('groups', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  createdBy: integer('created_by')
    .notNull()
    .references(() => users.id),
  additionsSurcharge: decimal('additions_surcharge', { precision: 10, scale: 2 })
    .notNull()
    .default('0'),
  // Bakery branding (uploaded from bakery settings; reused by the public site).
  logoUrl: varchar('logo_url', { length: 1000 }),
  logoPathname: varchar('logo_pathname', { length: 500 }),
  // Delivery settings (zoned pricing).
  deliveryEnabled: boolean('delivery_enabled').notNull().default(false),
  deliveryHomeCity: varchar('delivery_home_city', { length: 255 }),
  // Where delivery runs start and end, as typed. Geocoded lazily by the route
  // endpoint (never on save): the coordinates are kept with the exact text that
  // was looked up, so an edited address is looked up again. homeGeoQuery set
  // with homeGeoLat null means Google said "no results" for that text.
  deliveryHomeAddress: varchar('delivery_home_address', { length: 500 }),
  homeGeoLat: doublePrecision('home_geo_lat'),
  homeGeoLng: doublePrecision('home_geo_lng'),
  homeGeoQuery: varchar('home_geo_query', { length: 800 }),
  homeGeoRough: boolean('home_geo_rough').notNull().default(false),
  deliveryFee: decimal('delivery_fee', { precision: 10, scale: 2 })
    .notNull()
    .default('0'),
  deliveryFreeOver: decimal('delivery_free_over', { precision: 10, scale: 2 }),
  deliveryCities: jsonb('delivery_cities').$type<string[]>(),
  // Master switch for the automatic twice-weekly recurring-order reminders.
  // Off by default — the feature ships dark until the owner turns it on.
  recurringRemindersEnabled: boolean('recurring_reminders_enabled').notNull().default(false),
  // Unused since 0036 (home_made_ingredients); dropped in a later migration.
  starterFlourName: varchar('starter_flour_name', { length: 100 }),
  starterHydrationPct: integer('starter_hydration_pct').notNull().default(100),
  starterWasteFactor: decimal('starter_waste_factor', { precision: 4, scale: 2 })
    .notNull()
    .default('1.50'),
  // Kitchen screen (src/lib/kitchen-screen.ts). The version is signed into
  // every paired screen's cookie; bumping it disconnects them all. A pairing
  // code is stored only as its SHA-256 and cleared when spent.
  kitchenKeyVersion: integer('kitchen_key_version').notNull().default(0),
  kitchenPairCodeHash: varchar('kitchen_pair_code_hash', { length: 64 }),
  kitchenPairExpiresAt: timestamp('kitchen_pair_expires_at', { withTimezone: true }),
  // groups.asap_in_today is unused and due to be dropped with groups.starter_*.
  // Whether the kitchen screen shows each day's mixing weights (לישה).
  kitchenShowRecipe: boolean('kitchen_show_recipe').notNull().default(true),
  // Kitchen screen Shabbat mode (src/lib/shabbat-times.ts): a famcal city slug,
  // null while the mode is off, and the community whose zmanim and end time it
  // shows. The times themselves live in shabbat_times.
  shabbatCity: varchar('shabbat_city', { length: 64 }),
  shabbatCommunity: varchar('shabbat_community', { length: 16 }).notNull().default('sephardi'),
  // Bakery MCP key (src/lib/mcp/key.ts): only its SHA-256 is stored; the key is
  // shown once when issued. GET /api/groups/:id drops the hash from its reply.
  mcpKeyHash: varchar('mcp_key_hash', { length: 64 }),
  mcpKeyCreatedAt: timestamp('mcp_key_created_at', { withTimezone: true }),
  // The number customers pay by Bit and PayBox, shown in the new-order and
  // weekly-order WhatsApp messages; null until set (src/lib/customer-whatsapp.ts).
  paymentPhone: varchar('payment_phone', { length: 32 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
},
(table) => [uniqueIndex('groups_mcp_key_hash_idx').on(table.mcpKeyHash)]);

export const groupMembers = pgTable(
  'group_members',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    role: memberRoleEnum('role').notNull(),
    joinedAt: timestamp('joined_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('group_members_group_user_idx').on(table.groupId, table.userId),
  ]
);

export const groupInvites = pgTable('group_invites', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  invitedBy: integer('invited_by')
    .notNull()
    .references(() => users.id),
  inviteCode: varchar('invite_code', { length: 20 }).notNull().unique(),
  role: memberRoleEnum('role').notNull(),
  status: inviteStatusEnum('status').notNull().default('pending'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  expiresAt: timestamp('expires_at').notNull(),
});

export const breadTypes = pgTable('bread_types', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  // Public-site fields: owner-set badge + a chosen library image (thumbnail).
  badgeType: varchar('badge_type', { length: 20 }),
  badgeLabel: varchar('badge_label', { length: 40 }),
  badgeIcon: varchar('badge_icon', { length: 20 }),
  imageId: integer('image_id').references(() => mediaAssets.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const breadSizes = pgTable('bread_sizes', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  name: varchar('name', { length: 100 }).notNull(),
  weightGrams: integer('weight_grams'),
  price: decimal('price', { precision: 10, scale: 2 }).notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const breadTypeSizes = pgTable(
  'bread_type_sizes',
  {
    breadTypeId: integer('bread_type_id')
      .notNull()
      .references(() => breadTypes.id),
    breadSizeId: integer('bread_size_id')
      .notNull()
      .references(() => breadSizes.id),
    priceOverride: decimal('price_override', { precision: 10, scale: 2 }),
    sortOrder: integer('sort_order').notNull().default(0),
    // Public-site: a badge can also sit on a specific (type, size) pair.
    badgeType: varchar('badge_type', { length: 20 }),
    badgeLabel: varchar('badge_label', { length: 40 }),
    badgeIcon: varchar('badge_icon', { length: 20 }),
  },
  (table) => [
    primaryKey({ columns: [table.breadTypeId, table.breadSizeId] }),
  ]
);

// Bulk-pricing tiers for a size (e.g. bun: 6 → ₪40, 30 → ₪150). A null
// breadTypeId is the size-wide default; a set breadTypeId overrides the price
// for that one bread — mirroring breadSizes.price (default) + breadTypeSizes
// .priceOverride (per-type) for single prices. The engine (src/lib/pricing.ts)
// charges the cheapest combination of tiers + singles per order.
export const breadSizeTiers = pgTable(
  'bread_size_tiers',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    breadSizeId: integer('bread_size_id')
      .notNull()
      .references(() => breadSizes.id),
    breadTypeId: integer('bread_type_id').references(() => breadTypes.id),
    minQty: integer('min_qty').notNull(),
    price: decimal('price', { precision: 10, scale: 2 }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('bread_size_tiers_uniq').on(
      table.breadSizeId,
      table.breadTypeId,
      table.minQty
    ),
  ]
);

export const breadAdditions = pgTable('bread_additions', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id').notNull().references(() => groups.id),
  name: varchar('name', { length: 100 }).notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const breadTypeAdditions = pgTable(
  'bread_type_additions',
  {
    breadTypeId: integer('bread_type_id')
      .notNull()
      .references(() => breadTypes.id),
    breadAdditionId: integer('bread_addition_id')
      .notNull()
      .references(() => breadAdditions.id),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.breadTypeId, table.breadAdditionId] }),
  ]
);

export const breadRecipes = pgTable('bread_recipes', {
  breadTypeId: integer('bread_type_id')
    .primaryKey()
    .references(() => breadTypes.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const breadRecipeIngredients = pgTable('bread_recipe_ingredients', {
  id: serial('id').primaryKey(),
  breadTypeId: integer('bread_type_id')
    .notNull()
    .references(() => breadRecipes.breadTypeId, { onDelete: 'cascade' }),
  name: varchar('name', { length: 100 }).notNull(),
  kind: ingredientKindEnum('kind').notNull(),
  pctOfFinished: numeric('pct_of_finished', { precision: 7, scale: 4 }).notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

/**
 * The "don't forget" steps of a bread: a short ordered list, each a step and
 * the reason for it, shown to the baker on the kitchen screen. Tenancy comes
 * from the bread type; the list is replaced whole on every save.
 */
export const breadTypeSteps = pgTable(
  'bread_type_steps',
  {
    id: serial('id').primaryKey(),
    breadTypeId: integer('bread_type_id')
      .notNull()
      .references(() => breadTypes.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    step: varchar('step', { length: 120 }).notNull(),
    purpose: varchar('purpose', { length: 200 }).notNull(),
  },
  (t) => [index('bread_type_steps_bread_idx').on(t.breadTypeId)]
);

/**
 * What a kilo of each ingredient costs, per group.
 *
 * Keyed on (name, kind) rather than an ingredient id because recipe rows carry
 * no id — bread_recipe_ingredients.name is free text, and sumScaledByType
 * (src/lib/recipe.ts) already aggregates on that same name|kind pair. Carries
 * group_id directly: unlike the recipe tables it has no bread-type parent to
 * inherit tenancy from, which is also what lets withGroup serve it.
 *
 * No is_active and no sort_order: the list the owner edits is derived from the
 * ingredients actually present in recipes, ordered by KIND_DISPLAY_ORDER.
 */
export const ingredientPrices = pgTable(
  'ingredient_prices',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    name: varchar('name', { length: 100 }).notNull(),
    kind: ingredientKindEnum('kind').notNull(),
    // Shekels per kilogram. Recipes scale to grams, so per-kg divides cleanly.
    pricePerKg: decimal('price_per_kg', { precision: 10, scale: 2 }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('ingredient_prices_group_name_kind_idx').on(
      table.groupId,
      table.name,
      table.kind
    ),
  ]
);

/**
 * How each home-made ingredient (any starter, tangzhong) is made: one flour and
 * one liquid at a hydration, with a waste factor. Its ₪/kg is derived from them
 * (src/lib/cost.ts) and its flour and liquid count in total hydration
 * (src/lib/hydration.ts). Keyed on (name, kind) like ingredient_prices; an
 * `other` ingredient is either typed-price or home-made, never both (the writes
 * in catalog-writes.ts enforce it). Null flour = not set up yet.
 */
export const homeMadeIngredients = pgTable(
  'home_made_ingredients',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    name: varchar('name', { length: 100 }).notNull(),
    kind: ingredientKindEnum('kind').notNull(),
    flourName: varchar('flour_name', { length: 100 }),
    liquidName: varchar('liquid_name', { length: 100 }).notNull(),
    liquidKind: ingredientKindEnum('liquid_kind').notNull(),
    hydrationPct: integer('hydration_pct').notNull(),
    wasteFactor: decimal('waste_factor', { precision: 4, scale: 2 }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('home_made_ingredients_group_name_kind_idx').on(
      table.groupId,
      table.name,
      table.kind
    ),
  ]
);

export const customers = pgTable('customers', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  name: varchar('name', { length: 255 }).notNull(),
  address: varchar('address', { length: 500 }),
  city: varchar('city', { length: 255 }),
  telegramChatId: varchar('telegram_chat_id', { length: 50 }),
  notes: text('notes'),
  deliveryNotes: text('delivery_notes'),
  // Where the address is, for ordering delivery stops. Looked up lazily by the
  // route endpoint, with the exact text that was looked up (geoQuery) so a
  // changed address is looked up again. geoQuery set with geoLat null means
  // Google said "no results" for that text. geoRough: Google could only place
  // it approximately (e.g. the town), so the stop is flagged "check address".
  geoLat: doublePrecision('geo_lat'),
  geoLng: doublePrecision('geo_lng'),
  geoQuery: varchar('geo_query', { length: 800 }),
  geoRough: boolean('geo_rough').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  reminderOptOut: boolean('reminder_opt_out').notNull().default(false),
  // Which staff member works with this customer. Set to the creator on insert,
  // changeable from the customers list. Nullable because the customers that
  // predate this column have no recorded provenance — "unassigned" is a real
  // state, not a gap to be guessed at.
  //
  // NOT a visibility boundary: everyone in the group still sees every customer.
  // It only decides sort order and a mark on the row.
  handlerUserId: integer('handler_user_id').references(() => users.id),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const customerPhones = pgTable('customer_phones', {
  id: serial('id').primaryKey(),
  customerId: integer('customer_id')
    .notNull()
    .references(() => customers.id),
  phone: varchar('phone', { length: 50 }).notNull(),
  name: varchar('name', { length: 255 }),
  sortOrder: integer('sort_order').notNull().default(0),
  // Whether this number receives automatic messages (order updates + reminders).
  // Default on, so a new number behaves like today until the owner unchecks it.
  notify: boolean('notify').notNull().default(true),
  // Whether the number is on WhatsApp at all. Not the same as `notify`: that is
  // the owner choosing not to message a number, this is the number being unable
  // to receive one (a landline, a phone without the app). A number without it
  // gets no automatic sends and no WhatsApp button; flipping it back restores
  // whatever `notify` said.
  hasWhatsapp: boolean('has_whatsapp').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const orders = pgTable('orders', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  customerId: integer('customer_id')
    .notNull()
    .references(() => customers.id),
  deliveryType: deliveryTypeEnum('delivery_type').notNull(),
  deliveryDate: date('delivery_date'),
  status: orderStatusEnum('order_status').notNull().default('pending'),
  notes: text('notes'),
  totalOverride: decimal('total_override', { precision: 10, scale: 2 }),
  paid: boolean('paid').notNull().default(false),
  isDelivery: boolean('is_delivery').notNull().default(false),
  deliveryFee: decimal('delivery_fee', { precision: 10, scale: 2 })
    .notNull()
    .default('0'),
  isRecurring: boolean('is_recurring').notNull().default(false),
  // The "deals off" switch — when false, bulk tiers are ignored and lines
  // charge plain single prices.
  dealsEnabled: boolean('deals_enabled').notNull().default(true),
  // When false, additions are free — the additions surcharge is not added to
  // the total.
  additionsCharged: boolean('additions_charged').notNull().default(true),
  // Frozen computed goods subtotal (before delivery fee / totalOverride) at
  // save time, so a placed order never re-prices if tiers change later.
  goodsSnapshot: decimal('goods_snapshot', { precision: 10, scale: 2 }),
  // Human-readable pricing breakdown rows (Allocation[]) for the detail view.
  pricingBreakdown: jsonb('pricing_breakdown'),
  // On an open recurring order: what the NEXT occurrence should change (a
  // NextChange, parsed in src/lib/order-next-change.ts), applied once when this
  // order is delivered. Null = clone this order as it is.
  nextChange: jsonb('next_change'),
  // בהקדם orders: the day the bakers mix the dough. The baking day is this
  // plus one (bakeDay in src/lib/asap.ts). Null until answered.
  mixingDay: date('mixing_day'),
  mixingAnsweredBy: integer('mixing_answered_by').references(() => users.id, { onDelete: 'set null' }),
  mixingAnsweredAt: timestamp('mixing_answered_at', { withTimezone: true }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const orderItems = pgTable('order_items', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id')
    .notNull()
    .references(() => orders.id),
  breadTypeId: integer('bread_type_id')
    .notNull()
    .references(() => breadTypes.id),
  breadSizeId: integer('bread_size_id').references(() => breadSizes.id),
  quantity: integer('quantity').notNull().default(1),
  pricePerUnit: decimal('price_per_unit', { precision: 10, scale: 2 }),
  // Per-line override of orders.additions_charged. null = inherit the order default.
  additionsCharged: boolean('additions_charged'),
});

export const orderItemAdditions = pgTable(
  'order_item_additions',
  {
    orderItemId: integer('order_item_id')
      .notNull()
      .references(() => orderItems.id),
    breadAdditionId: integer('bread_addition_id')
      .notNull()
      .references(() => breadAdditions.id),
  },
  (table) => [
    primaryKey({ columns: [table.orderItemId, table.breadAdditionId] }),
  ]
);

// An order read from a message (dictated or typed to the bot, or a customer's
// own WhatsApp message), waiting to be opened in the new-order form. Never an order by itself: the owner checks it and saves it as one.
export const orderDrafts = pgTable(
  'order_drafts',
  {
    id: varchar('id', { length: 21 }).primaryKey(),
    groupId: integer('group_id').notNull().references(() => groups.id),
    createdBy: integer('created_by').notNull().references(() => users.id),
    source: varchar('source', { length: 10 }).notNull(),
    // Where the message is: what staff sent the bot (tg_*), or a customer's
    // WhatsApp message (chat_message_id, src/lib/order-from-chat.ts).
    tgChatId: bigint('tg_chat_id', { mode: 'number' }),
    tgMessageId: integer('tg_message_id'),
    chatMessageId: integer('chat_message_id').references((): AnyPgColumn => waChatMessages.id, { onDelete: 'cascade' }),
    replyMessageId: integer('reply_message_id'),
    status: varchar('status', { length: 10 }).notNull().default('pending'),
    transcript: text('transcript'),
    draft: jsonb('draft').$type<unknown>(),
    orderId: integer('order_id').references(() => orders.id),
    error: text('error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('order_drafts_tg_message_uniq').on(table.tgChatId, table.tgMessageId),
    uniqueIndex('order_drafts_chat_message_uniq').on(table.chatMessageId),
    index('order_drafts_created_at_idx').on(table.createdAt),
  ]
);

// WhatsApp messages forwarded to Telegram, keyed by Meta's message id. Claimed
// before the forward so a re-sent webhook is forwarded once; forwarded_at is
// set when the forward is done (NULL = in flight, or the attempt died).
export const whatsappInbound = pgTable('whatsapp_inbound', {
  messageId: varchar('message_id', { length: 128 }).primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  forwardedAt: timestamp('forwarded_at', { withTimezone: true }),
});

// Every Telegram message a forwarded WhatsApp message became (and every copy of
// a staff answer), so a reply to it goes back to the customer
// (src/lib/wa-forward-copies.ts). wa_phone is null when Meta hid the number;
// customer_id only when exactly one customer matched. Kept 30 days.
export const waForwardCopies = pgTable(
  'wa_forward_copies',
  {
    id: serial('id').primaryKey(),
    chatId: varchar('chat_id', { length: 50 }).notNull(),
    messageId: integer('message_id').notNull(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    inboundMessageId: varchar('inbound_message_id', { length: 128 }).notNull(),
    waPhone: varchar('wa_phone', { length: 32 }),
    customerId: integer('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    senderLine: text('sender_line').notNull(),
    // This copy carries the create-order button, until an order is made from the message.
    orderButton: boolean('order_button').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wa_forward_copies_tg_message_uniq').on(table.chatId, table.messageId),
    index('wa_forward_copies_inbound_idx').on(table.inboundMessageId),
  ]
);

// Each staff reply sent to a customer from Telegram (src/lib/wa-replies.ts).
// Claimed by (chat_id, tg_message_id) before the send, so a re-delivered update
// sends once; wa_message_id is Meta's id once it accepted the text.
export const waReplies = pgTable(
  'wa_replies',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    inboundMessageId: varchar('inbound_message_id', { length: 128 }).notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    chatId: varchar('chat_id', { length: 50 }).notNull(),
    tgMessageId: integer('tg_message_id').notNull(),
    toPhone: varchar('to_phone', { length: 32 }).notNull(),
    text: text('text').notNull(),
    waMessageId: varchar('wa_message_id', { length: 128 }),
    status: varchar('status', { length: 16 }).$type<'sending' | 'sent' | 'refused' | 'failed'>().notNull(),
    errorCode: integer('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wa_replies_tg_message_uniq').on(table.chatId, table.tgMessageId),
    uniqueIndex('wa_replies_wa_message_uniq').on(table.waMessageId),
  ]
);

// One WhatsApp conversation per customer number per bakery (src/lib/wa-chat-store.ts).
// phone is Meta's form (digits, no +); bsuid is Meta's id for a customer whose
// number it hides. waiting_since is the time of the customer's earliest message
// nobody has answered yet (derived from the messages, see refreshWaiting).
export const waChats = pgTable(
  'wa_chats',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    phone: varchar('phone', { length: 32 }),
    bsuid: varchar('bsuid', { length: 128 }),
    profileName: text('profile_name'),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    lastInboundAt: timestamp('last_inbound_at', { withTimezone: true }),
    waitingSince: timestamp('waiting_since', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wa_chats_group_phone_uniq').on(table.groupId, table.phone),
    uniqueIndex('wa_chats_group_bsuid_uniq').on(table.groupId, table.bsuid),
    index('wa_chats_group_last_message_idx').on(table.groupId, table.lastMessageAt),
  ]
);

// Every message of a conversation: the customer's, the bakery's (app, Telegram
// reply, automatic template) and internal notes.
export const waChatMessages = pgTable(
  'wa_chat_messages',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .notNull()
      .references(() => waChats.id, { onDelete: 'cascade' }),
    direction: varchar('direction', { length: 4 }).$type<'in' | 'out' | 'note'>().notNull(),
    source: varchar('source', { length: 10 }).$type<'customer' | 'auto' | 'app' | 'telegram'>().notNull(),
    sentBy: integer('sent_by').references(() => users.id, { onDelete: 'set null' }),
    content: jsonb('content').$type<ChatContent>().notNull(),
    tgFileId: varchar('tg_file_id', { length: 256 }),
    waMessageId: varchar('wa_message_id', { length: 128 }),
    status: varchar('status', { length: 12 }).$type<ChatStatus>(),
    errorCode: integer('error_code'),
    // WhatsApp reported this message both delivered and failed: it reached the
    // customer, but not every device they use. Not a failure (see applyStatus).
    missedDevice: boolean('missed_device').notNull().default(false),
    // The id of the customer's latest message this row answers: set on staff
    // sends, notes and the confirmation of an order made from a message; null on
    // other automatic messages, bulk invitations and inbound rows.
    answersThroughId: integer('answers_through_id'),
    markedReadAt: timestamp('marked_read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wa_chat_messages_chat_wamid_uniq').on(table.chatId, table.waMessageId),
    index('wa_chat_messages_wamid_idx').on(table.waMessageId),
    index('wa_chat_messages_chat_id_idx').on(table.chatId, table.id),
  ]
);

// Who has a conversation open: last_seen_at within seconds means "here",
// typing_at "writing"; seen_through_* is how far that person has read.
export const waChatViews = pgTable(
  'wa_chat_views',
  {
    chatId: integer('chat_id')
      .notNull()
      .references(() => waChats.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    typingAt: timestamp('typing_at', { withTimezone: true }),
    seenThroughId: integer('seen_through_id'),
    seenThroughAt: timestamp('seen_through_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.chatId, table.userId] })]
);

// The order buttons the bot has sent, one row per button on each message
// (src/lib/order-buttons.ts). `position` is the button's row in the keyboard.
// A row goes when its button is taken off the message, or after 30 days.
export const tgOrderButtons = pgTable(
  'tg_order_buttons',
  {
    id: serial('id').primaryKey(),
    chatId: varchar('chat_id', { length: 50 }).notNull(),
    messageId: integer('message_id').notNull(),
    position: integer('position').notNull(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 16 }).$type<OrderButtonAction>().notNull(),
    label: text('label').notNull(),
    callbackData: varchar('callback_data', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tg_order_buttons_order_idx').on(table.orderId),
    index('tg_order_buttons_message_idx').on(table.chatId, table.messageId),
  ]
);

// The 📦 delivered message, one row per staff chat it went to
// (src/lib/order-buttons.ts). Its payment line and שולם button are rewritten
// whenever the order's payment changes; `content` is what the copy shows now,
// so an unchanged order costs no edit. Rows older than 30 days are dropped.
export const tgDeliveredMessages = pgTable(
  'tg_delivered_messages',
  {
    id: serial('id').primaryKey(),
    chatId: varchar('chat_id', { length: 50 }).notNull(),
    messageId: integer('message_id').notNull(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    language: languageEnum('language').notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tg_delivered_messages_order_idx').on(table.orderId),
    index('tg_delivered_messages_message_idx').on(table.chatId, table.messageId),
  ]
);

// The Shabbat and Yom Tov times fetched from famcal for the kitchen screen, one
// row per bakery (src/lib/shabbat-times.ts). Its own table because GET
// /api/groups/:id sends the whole groups row to the mini app. The reader uses
// a row only when its city and community still match the groups row.
export const shabbatTimes = pgTable('shabbat_times', {
  groupId: integer('group_id').primaryKey().references(() => groups.id),
  data: jsonb('data').$type<StoredShabbatTimes>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// Changes Claude proposed through the bakery MCP, and the change log: what was
// proposed, the values it was made from (before), what it would set (after), the
// Hebrew text the owner approved, and who decided when. Never pruned.
export const changeProposals = pgTable(
  'change_proposals',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .notNull()
      .references(() => groups.id),
    kind: proposalKindEnum('kind').notNull(),
    target: jsonb('target').$type<unknown>().notNull(),
    // Null = the row did not exist (before) or is removed (after).
    before: jsonb('before').$type<unknown>(),
    after: jsonb('after').$type<unknown>(),
    summaryHe: text('summary_he').notNull(),
    status: proposalStatusEnum('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedByUserId: integer('decided_by_user_id').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    error: text('error'),
  },
  (table) => [index('change_proposals_group_status_idx').on(table.groupId, table.status)]
);

export const payments = pgTable('payments', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  customerId: integer('customer_id')
    .notNull()
    .references(() => customers.id),
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  type: paymentTypeEnum('payment_type').notNull(),
  orderId: integer('order_id').references(() => orders.id),
  description: text('description'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const reminderTemplates = pgTable('reminder_templates', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  label: varchar('label', { length: 255 }).notNull(),
  metaTemplateName: varchar('meta_template_name', { length: 255 }).notNull(),
  occasion: reminderOccasionEnum('occasion').notNull(),
  bodyPreview: text('body_preview'),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const reminderSends = pgTable('reminder_sends', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  customerId: integer('customer_id')
    .notNull()
    .references(() => customers.id),
  phoneId: integer('phone_id')
    .notNull()
    .references(() => customerPhones.id),
  // The manual send's template row. Null for the automatic recurring reminder,
  // whose template is fixed in code (src/lib/customer-whatsapp.ts).
  templateId: integer('template_id').references(() => reminderTemplates.id),
  occasion: reminderOccasionEnum('occasion').notNull(),
  status: reminderSendStatusEnum('status').notNull(),
  sentAt: timestamp('sent_at').notNull().defaultNow(),
});

// ---- Public site (landing page / pricelist) ----

// Shared media library. One upload is reusable as a bread thumbnail, the hero
// image, and/or a gallery image. Backed by Vercel Blob.
export const mediaAssets = pgTable('media_assets', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .references(() => groups.id),
  blobUrl: varchar('blob_url', { length: 1000 }).notNull(),
  blobPathname: varchar('blob_pathname', { length: 500 }).notNull(),
  alt: varchar('alt', { length: 255 }),
  width: integer('width'),
  height: integer('height'),
  showInGallery: boolean('show_in_gallery').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// Owner-editable marketing content for the public site. One row per group.
export const bakeryProfile = pgTable('bakery_profile', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .notNull()
    .unique()
    .references(() => groups.id),
  // Reserved for future per-bakery public URLs (/[slug]); unused for now.
  slug: varchar('slug', { length: 80 }).unique(),
  isPublished: boolean('is_published').notNull().default(false),
  displayName: varchar('display_name', { length: 255 }),
  tagline: varchar('tagline', { length: 255 }),
  heroHeadline: varchar('hero_headline', { length: 255 }),
  eyebrow: varchar('eyebrow', { length: 120 }),
  story: text('story'),
  // Array of short strings, e.g. ["תסיסה 24 שעות", "קמח מקומי"].
  trustItems: jsonb('trust_items').$type<string[]>(),
  heroImageId: integer('hero_image_id').references(() => mediaAssets.id, {
    onDelete: 'set null',
  }),
  logoImageId: integer('logo_image_id').references(() => mediaAssets.id, {
    onDelete: 'set null',
  }),
  whatsappPhone: varchar('whatsapp_phone', { length: 32 }),
  contactPhone: varchar('contact_phone', { length: 32 }),
  instagram: varchar('instagram', { length: 64 }),
  address: varchar('address', { length: 255 }),
  mapUrl: varchar('map_url', { length: 1000 }),
  // Surfaced to customers as "ימי הזמנות". The column keeps its original
  // bake_days name on purpose: migrations run at the start of the Vercel build,
  // so renaming it would break the live site for the minutes until the new
  // deploy takes over — a cosmetic rename isn't worth that window.
  orderDays: varchar('bake_days', { length: 64 }),
  pickupArea: varchar('pickup_area', { length: 120 }),
  // Ordered list of { key, visible } controlling section order + visibility.
  sections: jsonb('sections').$type<SectionConfig[]>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});
