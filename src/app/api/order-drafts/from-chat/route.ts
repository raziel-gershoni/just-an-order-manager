import { z } from 'zod/v4';
import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { draftFromChatMessage } from '@/lib/order-from-chat';

// The form waits for the reading, which is one call to Gemini.
export const maxDuration = 300;

const schema = z.object({ messageId: z.number().int().positive() });

/** An order draft read from a customer's WhatsApp message. Owners and managers only, like the chats it comes from. */
export const POST = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('A message id is required', 400);
  const draft = await draftFromChatMessage(parsed.data.messageId, groupId, auth.dbUser.id);
  if (!draft) return errorResponse('Message not found', 404);
  return jsonResponse(draft);
});
