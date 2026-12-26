import { withGroup, jsonResponse, denyUnlessManager } from '@/lib/api-utils';
import { listChats } from '@/lib/wa-chat-read';

export const GET = withGroup(async (_request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  return jsonResponse({ chats: await listChats(groupId) });
});
