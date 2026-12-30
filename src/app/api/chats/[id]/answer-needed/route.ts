import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { chatInGroup } from '@/lib/wa-chat-send';
import { markAnswerNeeded } from '@/lib/wa-chat-store';

/** Staff decided the chat needs an answer after all: the opposite of ../no-answer. */
export const POST = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const id = Number(new URL(request.url).pathname.split('/').at(-2));
  if (!Number.isInteger(id) || id <= 0 || !(await chatInGroup(id, groupId))) return errorResponse('Chat not found', 404);
  await markAnswerNeeded(id, auth.dbUser.id);
  return jsonResponse({ ok: true });
});
