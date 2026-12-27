import { db } from '@/db';
import { customerPhones, customers } from '@/db/schema';
import { parseChatNumber, waDigits } from './wa-chat-types';
import { eq, and, asc, sql, type SQL, type AnyColumn } from 'drizzle-orm';

/**
 * Clean a phone number as it comes in from a form/paste, before storing it.
 * Strips invisible marks that get baked in when a number is typed or pasted
 * into an RTL/Hebrew field — bidi-control (U+202A–202E), isolates (U+2066–2069),
 * LRM/RLM (U+200E/200F), and zero-width chars (U+200B–200D, U+FEFF) — then trims.
 * These survive String.trim() (they're format chars, not whitespace) and made
 * valid numbers fail normalization silently. Visible formatting (dashes, spaces)
 * is kept so the number still displays the way the owner typed it.
 */
export function sanitizePhoneInput(phone: string): string {
  return phone
    .replace(/[\u200B-\u200F\u2066-\u2069\u202A-\u202E\uFEFF]/g, '')
    .trim();
}

/**
 * Return all phone strings for a customer, ordered by sortOrder.
 * Returns an empty array if the customer has none.
 */
export async function getCustomerPhones(customerId: number): Promise<string[]> {
  const rows = await db
    .select({ phone: customerPhones.phone })
    .from(customerPhones)
    .where(eq(customerPhones.customerId, customerId))
    .orderBy(asc(customerPhones.sortOrder));
  return rows.map((r) => r.phone);
}

/**
 * The phone rows (id + number) that should receive AUTOMATIC messages for a
 * customer — `notify = true` and on WhatsApp — ordered by sortOrder. The single
 * source of truth for "which of a customer's numbers do we auto-message"; every
 * automatic sender (order confirmations, ready, cancelled, reminders,
 * recurring) routes through this. The id is kept for callers that log
 * per-phone (reminderSends). An empty result means the owner silenced every
 * number, or none of them is on WhatsApp.
 */
export async function getNotifiablePhoneRows(
  customerId: number
): Promise<{ id: number; phone: string }[]> {
  return db
    .select({ id: customerPhones.id, phone: customerPhones.phone })
    .from(customerPhones)
    .where(
      and(
        eq(customerPhones.customerId, customerId),
        eq(customerPhones.notify, true),
        eq(customerPhones.hasWhatsapp, true)
      )
    )
    .orderBy(asc(customerPhones.sortOrder));
}

/**
 * SQL for "this customer has at least one number an automatic message can go
 * to" — the same rule as getNotifiablePhoneRows, for queries that ask it of many
 * customers at once. Anything judging whether a send SHOULD have happened (the
 * reminder health probe) must use this, or it reports a customer the senders
 * skip on purpose as a failure.
 */
export function hasNotifiablePhone(customerId: AnyColumn): SQL {
  return sql`exists (
    select 1 from ${customerPhones}
    where ${customerPhones.customerId} = ${customerId}
      and ${customerPhones.notify} = true
      and ${customerPhones.hasWhatsapp} = true
  )`;
}

/** Notifiable phone numbers for a customer — the string-only convenience form. */
export async function getNotifiablePhones(customerId: number): Promise<string[]> {
  const rows = await getNotifiablePhoneRows(customerId);
  return rows.map((r) => r.phone);
}

/**
 * The active customers who have this number, whatever way it was typed
 * (050-..., +972 50 ..., with bidi marks): stored numbers are raw, so both
 * sides are compared normalized. A number can belong to several customers
 * (a family sharing one phone), in this group or another. Customers the owner
 * archived (isActive = false) are ignored.
 *
 * The SQL only narrows to numbers ending in the same nine digits, which every
 * spelling of an Israeli number shares; the exact comparison is the
 * normalization in JS.
 */
export async function findCustomersByPhone(
  phone: string
): Promise<{ id: number; name: string; groupId: number; reminderOptOut: boolean; phones: { id: number; name: string | null; hasWhatsapp: boolean }[] }[]> {
  const wanted = waDigits(phone);
  if (!wanted) return [];
  const rows = await db
    .select({
      id: customers.id,
      name: customers.name,
      groupId: customers.groupId,
      reminderOptOut: customers.reminderOptOut,
      phone: customerPhones.phone,
      phoneId: customerPhones.id,
      phoneName: customerPhones.name,
      hasWhatsapp: customerPhones.hasWhatsapp,
    })
    .from(customerPhones)
    .innerJoin(customers, eq(customers.id, customerPhones.customerId))
    .where(
      and(
        eq(customers.isActive, true),
        sql`regexp_replace(${customerPhones.phone}, '\\D', '', 'g') like ${'%' + wanted.slice(-9)}`
      )
    )
    .orderBy(asc(customers.id), asc(customerPhones.id));
  // One entry per customer, with the number rows of theirs that matched.
  const byId = new Map<number, { id: number; name: string; groupId: number; reminderOptOut: boolean; phones: { id: number; name: string | null; hasWhatsapp: boolean }[] }>();
  for (const r of rows) {
    if (parseChatNumber(r.phone) !== wanted) continue;
    const entry = byId.get(r.id) ?? { id: r.id, name: r.name, groupId: r.groupId, reminderOptOut: r.reminderOptOut, phones: [] };
    entry.phones.push({ id: r.phoneId, name: r.phoneName, hasWhatsapp: r.hasWhatsapp });
    byId.set(r.id, entry);
  }
  const matches = [...byId.values()];
  return matches;
}
