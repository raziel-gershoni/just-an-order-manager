import { withGroup, jsonResponse, errorResponse } from '@/lib/api-utils';
import { db } from '@/db';
import { reminderSends, customers, customerPhones } from '@/db/schema';
import { eq, and, asc, inArray } from 'drizzle-orm';
import { z } from 'zod/v4';
import { sendWhatsAppTemplate } from '@/lib/whatsapp';
import { inviteTemplate } from '@/lib/customer-whatsapp';
import { findCustomersByPhone } from '@/lib/customer-phones';
import { parseChatNumber } from '@/lib/wa-chat-types';

/** Invitations in flight at once. */
const SEND_BATCH = 10;

const sendSchema = z
  .object({
    occasion: z.enum(['week_start', 'shabbat']),
    customerIds: z.array(z.number().int().positive()).optional(),
    phoneId: z.number().int().positive().optional(),
    /** A number typed in the app, saved or not (an invitation from a chat). */
    phone: z.string().min(1).max(60).optional(),
  })
  .refine((d) => [d.phoneId != null, (d.customerIds?.length ?? 0) > 0, d.phone != null].filter(Boolean).length === 1, {
    message: 'Provide exactly one of phoneId, customerIds or phone',
  });

/**
 * The owner's invitation to order (for Shabbat, or for the week ahead), sent
 * by hand to the customers picked on the customer list or to one number on a
 * customer's screen. Each occasion has one fixed MARKETING template with no
 * slots (src/lib/customer-whatsapp.ts), sent through Meta's marketing
 * endpoint. Opted-out customers and numbers not on WhatsApp are skipped and
 * counted.
 */
export const POST = withGroup(async (request, auth, groupId) => {
  const membership = auth.memberships.find((m) => m.groupId === groupId);
  if ((membership?.role === 'baker' || membership?.role === 'driver')) {
    return errorResponse('Bakers cannot send reminders', 403);
  }

  const body = await request.json();
  const parsed = sendSchema.safeParse(body);
  if (!parsed.success) return errorResponse(parsed.error.message);
  const { occasion } = parsed.data;

  const template = inviteTemplate(occasion);

  // Resolve the target phones, grouped by customer.
  // customerId and phoneId are null for a number that is not saved (nothing to log against).
  type Target = {
    customerId: number | null;
    phoneId: number | null;
    phone: string;
  };
  // An invitation to one customer (a number, or one phone of a customer) answers
  // what they wrote; a bulk one to many customers answers nobody.
  const answers = parsed.data.customerIds == null;
  let targets: Target[] = [];
  let skippedOptOut = 0;
  // Selected, non-opted-out customers that have no phone row at all — they
  // produce no send target and would otherwise vanish with no sent/failed count.
  let skippedNoPhone = 0;

  if (parsed.data.phone != null) {
    // The number as typed goes to the sender, which reads it the same way.
    if (!parseChatNumber(parsed.data.phone)) {
      return Response.json({ error: 'Not a phone number', code: 'bad_number' }, { status: 400 });
    }
    const matches = (await findCustomersByPhone(parsed.data.phone)).filter((c) => c.groupId === groupId);
    const rows = matches.flatMap((c) => c.phones.map((p) => ({ customerId: c.id, phoneId: p.id, hasWhatsapp: p.hasWhatsapp })));
    if (matches.some((c) => c.reminderOptOut)) skippedOptOut = 1;
    else if (rows.some((r) => !r.hasWhatsapp)) skippedNoPhone = 1;
    else targets = [{ customerId: rows[0]?.customerId ?? null, phoneId: rows[0]?.phoneId ?? null, phone: parsed.data.phone }];
  } else if (parsed.data.phoneId != null) {
    const [row] = await db
      .select({
        phoneId: customerPhones.id,
        phone: customerPhones.phone,
        customerId: customers.id,
        optOut: customers.reminderOptOut,
        hasWhatsapp: customerPhones.hasWhatsapp,
      })
      .from(customerPhones)
      .innerJoin(customers, eq(customerPhones.customerId, customers.id))
      .where(and(eq(customerPhones.id, parsed.data.phoneId), eq(customers.groupId, groupId)))
      .limit(1);
    if (!row) return errorResponse('Phone not found', 404);
    if (row.optOut) skippedOptOut = 1;
    // The explicit pick overrides `notify`, but not the number being unable to
    // receive WhatsApp at all — that send could only fail.
    else if (!row.hasWhatsapp) skippedNoPhone = 1;
    else targets = [{ customerId: row.customerId, phoneId: row.phoneId, phone: row.phone }];
  } else {
    const ids = parsed.data.customerIds!;
    const custRows = await db
      .select({ id: customers.id, optOut: customers.reminderOptOut })
      .from(customers)
      .where(and(eq(customers.groupId, groupId), inArray(customers.id, ids)));
    const allowed = custRows.filter((c) => !c.optOut);
    skippedOptOut = custRows.length - allowed.length;
    const allowedIds = allowed.map((c) => c.id);
    if (allowedIds.length > 0) {
      // Bulk-by-customer honours the per-phone notify flag (the explicit
      // phoneId path above is the owner's on-the-spot override and ignores it).
      const phones = await db
        .select({
          phoneId: customerPhones.id,
          phone: customerPhones.phone,
          customerId: customerPhones.customerId,
        })
        .from(customerPhones)
        .where(
          and(
            inArray(customerPhones.customerId, allowedIds),
            eq(customerPhones.notify, true),
            eq(customerPhones.hasWhatsapp, true)
          )
        )
        .orderBy(asc(customerPhones.sortOrder));
      targets = phones.map((p) => ({
        customerId: p.customerId,
        phoneId: p.phoneId,
        phone: p.phone,
      }));
    }
    // Allowed customers that produced no target had no reachable phone on file.
    const withTarget = new Set(targets.map((tg) => tg.customerId));
    skippedNoPhone = allowedIds.filter((id) => !withTarget.has(id)).length;
  }

  // Send + log, one row per phone, a few at a time: select all can pick the
  // whole list, and a burst of hundreds would run into Meta's rate limit.
  let sent = 0;
  let failed = 0;
  const sendOne = async (tgt: Target) => {
    const ok = await sendWhatsAppTemplate(tgt.phone, template, 'he', undefined, undefined, {
      marketing: true,
      chat: { groupId, source: 'app', sentBy: auth.dbUser.id, answers },
    });
    // The log keeps the occasion; template_id is for the old rotated templates only.
    // A number nobody saved has no customer to log against (its chat keeps the message).
    if (tgt.customerId !== null && tgt.phoneId !== null) {
      await db.insert(reminderSends).values({
        groupId,
        customerId: tgt.customerId,
        phoneId: tgt.phoneId,
        occasion,
        status: ok ? 'sent' : 'failed',
      });
    }
    if (ok) sent += 1;
    else failed += 1;
  };
  for (let i = 0; i < targets.length; i += SEND_BATCH) {
    const results = await Promise.allSettled(targets.slice(i, i + SEND_BATCH).map(sendOne));
    // Unexpected exceptions (a failed log insert) count as failures, with the reason logged.
    for (const r of results) {
      if (r.status === 'rejected') {
        failed += 1;
        console.error('[reminders/send] send task rejected:', r.reason);
      }
    }
  }

  return jsonResponse({ sent, failed, skippedOptOut, skippedNoPhone });
});
