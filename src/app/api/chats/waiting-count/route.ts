import { withGroup, jsonResponse, denyUnlessManager } from '@/lib/api-utils';
import { waitingCount } from '@/lib/wa-chat-read';

export const GET = withGroup(async (_request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  return jsonResponse({ count: await waitingCount(groupId) });
});
