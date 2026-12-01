import { withGroup, jsonResponse, errorResponse } from '@/lib/api-utils';
import { z } from 'zod/v4';
import { answerMixingDay, MIXING_PICK_DAYS } from '@/lib/asap-mixing';
import { isCalendarDay } from '@/lib/order-schedule';
import { t } from '@/lib/i18n';

function getOrderId(url: string): number {
  const parts = new URL(url).pathname.split('/');
  return Number(parts[parts.indexOf('orders') + 1]);
}

const bodySchema = z.object({ answer: z.string() });

// The order screen's mixing-day picker: a yyyy-MM-dd day, or 'clear'. 'mix' and
// 'bake' are the bot's two buttons and are refused here. Drivers deliver, they
// don't plan the baking. The one write path is answerMixingDay.
export const POST = withGroup(async (request, auth, groupId) => {
  const role = auth.memberships.find((m) => m.groupId === groupId)?.role;
  if (role === 'driver') return errorResponse('Forbidden', 403);
  const orderId = getOrderId(request.url);
  if (!Number.isInteger(orderId) || orderId <= 0) return errorResponse('Invalid order id', 400);

  const body = await request.json().catch((err) => {
    console.warn(`[asap-mixing] order ${orderId}: the request body is not JSON`, err);
    return null;
  });
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success || (parsed.data.answer !== 'clear' && !isCalendarDay(parsed.data.answer))) {
    return Response.json({ error: 'Invalid answer', code: 'bad_answer' }, { status: 400 });
  }

  const result = await answerMixingDay({
    groupId,
    orderId,
    answer: parsed.data.answer,
    userId: auth.dbUser.id,
    source: 'app',
  });
  if (!result.ok) {
    const error = result.code === 'rest_day' ? t('mixing.rest_day_mix') : result.code === 'out_of_range' ? t('mixing.out_of_range').replace('{n}', String(MIXING_PICK_DAYS)) : result.code;
    return Response.json({ error, code: result.code }, { status: result.status });
  }
  return jsonResponse({ order: result.order, confirmed: result.confirmed });
});
