import { and, eq } from 'drizzle-orm';
import { GrammyError } from 'grammy';
import { db } from '@/db';
import { waChatMessages, waChats } from '@/db/schema';
import { withGroup, errorResponse, denyUnlessManager } from '@/lib/api-utils';
import { getBot } from '@/lib/bot';

/**
 * A file a customer sent, shown in the chat. The bytes come from Telegram (the
 * forward kept a copy there) through the server: the bot token is in the URL of
 * Telegram's file host, so it must never reach the browser, a header or a log.
 * The customer controls the mime type and the file name, so only plain
 * image, audio, video and PDF types are served as themselves; anything else is
 * a download.
 */

const SAFE_TYPE = /^(?:(?:image|audio|video)\/[a-z0-9][a-z0-9.+-]*|application\/pdf)$/;

/** The type to serve: the message's own, else Telegram's, only when it is safe to show in the page. */
function servedType(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const type = c?.split(';')[0].trim().toLowerCase();
    if (type && type !== 'image/svg+xml' && SAFE_TYPE.test(type)) return type;
  }
  return null;
}

/** `attachment` with the file name as RFC 5987 UTF-8 (Hebrew, quotes and line breaks included) beside a plain ASCII fallback. */
function attachment(filename: string | null): string {
  const name = Array.from((filename ?? 'file').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim() || 'file').slice(0, 150).join('');
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** What may be logged of a failure: never the URL, which holds the token (a fetch error's message can). */
function describe(err: unknown): unknown {
  if (err instanceof GrammyError) return { code: err.error_code, description: err.description };
  return err instanceof Error ? { name: err.name } : { name: typeof err };
}

export const GET = withGroup(async (request, auth, groupId) => {
  const denied = denyUnlessManager(auth, groupId);
  if (denied) return denied;
  const parts = new URL(request.url).pathname.split('/');
  const chatId = Number(parts.at(-3));
  const messageId = Number(parts.at(-1));
  if (!Number.isInteger(chatId) || chatId <= 0 || !Number.isInteger(messageId) || messageId <= 0) {
    return errorResponse('File not found', 404);
  }

  const [msg] = await db
    .select({ fileId: waChatMessages.tgFileId, content: waChatMessages.content })
    .from(waChatMessages)
    .innerJoin(waChats, eq(waChats.id, waChatMessages.chatId))
    .where(and(eq(waChatMessages.id, messageId), eq(waChatMessages.chatId, chatId), eq(waChats.groupId, groupId)));
  if (!msg?.fileId) return errorResponse('File not found', 404);

  const bot = getBot();
  let upstream: Response;
  try {
    const file = await bot.api.getFile(msg.fileId);
    if (!file.file_path) throw new Error('Telegram gave no file path');
    upstream = await fetch(`https://api.telegram.org/file/bot${bot.token}/${file.file_path}`);
  } catch (err) {
    if (err instanceof GrammyError && /file is too big/i.test(err.description)) {
      return Response.json({ error: 'File too big', code: 'too_big' }, { status: 413 });
    }
    console.error(`[wa-chats] could not fetch file of message ${messageId}:`, describe(err));
    return errorResponse('Could not load the file', 502);
  }
  if (!upstream.ok || !upstream.body) {
    console.error(`[wa-chats] Telegram file host answered ${upstream.status} for message ${messageId}`);
    return errorResponse('Could not load the file', 502);
  }

  const content = msg.content;
  const media = content.kind === 'media' ? content : null;
  const type = servedType(media?.mimeType, upstream.headers.get('content-type'));
  const headers = new Headers({
    'content-type': type ?? 'application/octet-stream',
    'cache-control': 'private, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
  if (!type || media?.media === 'document') headers.set('content-disposition', attachment(media?.filename ?? null));
  return new Response(upstream.body, { status: 200, headers });
});
