import { z } from 'zod/v4';
import { withGroup, jsonResponse, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { pollChat } from '@/lib/wa-chat-read';

const bodySchema = z.object({
  afterId: z.number().int().nullable(),
  since: z.iso.datetime().nullable(),
  typing: z.boolean(),
});

function chatIdOf(url: string): number {
  return Number(new URL(url).pathname.split('/').at(-2));
}

export const POST = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const id = chatIdOf(request.url);
  if (!Number.isInteger(id) || id <= 0) return errorResponse('Chat not found', 404);
  let body: unknown;
  try {
    body = await request.json();
  } catch (err) {
    console.warn('[wa-chats] poll body is not JSON:', err);
    return errorResponse('Invalid input', 400);
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return errorResponse('Invalid input', 400);
  const poll = await pollChat(id, groupId, auth.dbUser, parsed.data);
  if (!poll) return errorResponse('Chat not found', 404);
  return jsonResponse(poll);
});
