import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { z } from 'zod/v4';
import { olderMessages } from '@/lib/wa-chat-read';
import { CHAT_TEXT_MAX, sendChatText } from '@/lib/wa-chat-send';

function chatIdOf(url: string): number {
  return Number(new URL(url).pathname.split('/').at(-2));
}

export const GET = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const id = chatIdOf(request.url);
  if (!Number.isInteger(id) || id <= 0) return errorResponse('Chat not found', 404);
  const beforeId = Number(new URL(request.url).searchParams.get('beforeId'));
  if (!Number.isInteger(beforeId) || beforeId <= 0) return errorResponse('beforeId is required', 400);
  const messages = await olderMessages(id, groupId, beforeId);
  if (!messages) return errorResponse('Chat not found', 404);
  return jsonResponse({ messages });
});

const sendSchema = z.object({ text: z.string().min(1).max(CHAT_TEXT_MAX) });

export const POST = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const id = chatIdOf(request.url);
  if (!Number.isInteger(id) || id <= 0) return errorResponse('Chat not found', 404);
  const parsed = sendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse('A text of 1 to 4096 characters is required', 400);
  const user = auth.dbUser;
  const result = await sendChatText(id, groupId, { id: user.id, name: user.name, telegramId: user.telegramId }, parsed.data.text);
  if (!result.ok && result.reason === 'not_found') return errorResponse('Chat not found', 404);
  return jsonResponse(result);
});
