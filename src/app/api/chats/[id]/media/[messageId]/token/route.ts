import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { signExportToken } from '@/lib/export-token';
import { chatMediaPurpose, findChatMedia, mediaFileName } from '@/lib/wa-chat-media';

// Mints a short-lived download URL for one file of a chat. Telegram's native
// downloadFile can't send the login header, so the token carries the
// authorization; it is bound to this one chat and message.
export const GET = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const parts = new URL(request.url).pathname.split('/');
  const chatId = Number(parts.at(-4));
  const messageId = Number(parts.at(-2));
  if (!Number.isInteger(chatId) || chatId <= 0 || !Number.isInteger(messageId) || messageId <= 0) {
    return errorResponse('File not found', 404);
  }
  const msg = await findChatMedia(chatId, messageId, groupId);
  if (!msg) return errorResponse('File not found', 404);
  const token = signExportToken(groupId, 300, chatMediaPurpose(chatId, messageId));
  return jsonResponse({
    url: `/api/chats/media-file?token=${token}&chat=${chatId}&message=${messageId}`,
    fileName: mediaFileName(msg, messageId),
  });
});
