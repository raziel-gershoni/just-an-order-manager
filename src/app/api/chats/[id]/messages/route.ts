import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { olderMessages } from '@/lib/wa-chat-read';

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
