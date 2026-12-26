import { z } from 'zod/v4';
import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { listChats } from '@/lib/wa-chat-read';
import { chatIdFor } from '@/lib/wa-chat-store';
import { parseChatNumber } from '@/lib/wa-chat-types';

export const GET = withGroup(async (_request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  return jsonResponse({ chats: await listChats(groupId) });
});

const newChatSchema = z.object({ phone: z.string().min(1).max(60) });

/** Open (or find) the chat with a number, to write the first message or an invitation. */
export const POST = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const parsed = newChatSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('A phone number is required', 400);
  const phone = parseChatNumber(parsed.data.phone);
  if (!phone) return Response.json({ error: 'Not a phone number', code: 'bad_number' }, { status: 400 });
  return jsonResponse({ id: await chatIdFor(groupId, { phone, bsuid: null }) });
});
