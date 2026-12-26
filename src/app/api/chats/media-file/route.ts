import { verifyExportToken } from '@/lib/export-token';
import { chatMediaPurpose, findChatMedia, serveChatMedia } from '@/lib/wa-chat-media';

// Serves one file of a chat as a download. Authorized by a token from
// /api/chats/[id]/media/[messageId]/token: the group comes from the token,
// never the query, and the token is bound to exactly this chat and message.
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  const chatId = Number(url.searchParams.get('chat'));
  const messageId = Number(url.searchParams.get('message'));
  if (!token || !Number.isInteger(chatId) || chatId <= 0 || !Number.isInteger(messageId) || messageId <= 0) {
    return new Response('Bad request', { status: 400 });
  }
  const groupId = verifyExportToken(token, chatMediaPurpose(chatId, messageId));
  if (!groupId) return new Response('Unauthorized', { status: 401 });
  const msg = await findChatMedia(chatId, messageId, groupId);
  if (!msg) return new Response('Not found', { status: 404 });
  return serveChatMedia(msg, messageId, true);
}
