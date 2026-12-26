import { withGroup, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { findChatMedia, serveChatMedia } from '@/lib/wa-chat-media';

/** A file a customer sent, shown in the chat (see src/lib/wa-chat-media.ts). */
export const GET = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const parts = new URL(request.url).pathname.split('/');
  const chatId = Number(parts.at(-3));
  const messageId = Number(parts.at(-1));
  if (!Number.isInteger(chatId) || chatId <= 0 || !Number.isInteger(messageId) || messageId <= 0) {
    return errorResponse('File not found', 404);
  }
  const msg = await findChatMedia(chatId, messageId, groupId);
  if (!msg) return errorResponse('File not found', 404);
  return serveChatMedia(msg, messageId, false);
});
