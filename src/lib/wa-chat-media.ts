import { and, eq } from 'drizzle-orm';
import { GrammyError } from 'grammy';
import { db } from '@/db';
import { waChatMessages, waChats } from '@/db/schema';
import { getBot } from './bot';
import type { ChatContent } from './wa-chat-types';

/**
 * The files customers sent, as the chat screens show and download them. The
 * bytes come from Telegram (the forward kept a copy there) through the server:
 * the bot token is in the URL of Telegram's file host, so it must never reach
 * the browser, a header or a log. The customer controls the mime type and the
 * file name, so only plain image, audio, video and PDF types are served as
 * themselves; anything else is a download. The in-app view
 * (/api/chats/[id]/media/[messageId]) and the signed download
 * (/api/chats/media-file) both serve through here.
 */

export interface ChatMediaMessage {
  fileId: string;
  content: ChatContent;
}

/** What binds a download token to exactly one message of one chat. */
export const chatMediaPurpose = (chatId: number, messageId: number) => `chat-media:${chatId}:${messageId}`;

/** The message when it is in this chat, in this group and has a file; else null. */
export async function findChatMedia(chatId: number, messageId: number, groupId: number): Promise<ChatMediaMessage | null> {
  const [msg] = await db
    .select({ fileId: waChatMessages.tgFileId, content: waChatMessages.content })
    .from(waChatMessages)
    .innerJoin(waChats, eq(waChats.id, waChatMessages.chatId))
    .where(and(eq(waChatMessages.id, messageId), eq(waChatMessages.chatId, chatId), eq(waChats.groupId, groupId)));
  return msg?.fileId ? { fileId: msg.fileId, content: msg.content } : null;
}

const SAFE_TYPE = /^(?:(?:image|audio|video)\/[a-z0-9][a-z0-9.+-]*|application\/pdf)$/;

/** The type to serve: the first candidate that is safe to show in the page, without parameters. */
function servedType(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const type = c?.split(';')[0].trim().toLowerCase();
    if (type && type !== 'image/svg+xml' && SAFE_TYPE.test(type)) return type;
  }
  return null;
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3',
  'audio/aac': 'aac', 'audio/mp4': 'm4a', 'audio/amr': 'amr', 'application/pdf': 'pdf',
};

const KIND_NAMES: Record<string, string> = {
  image: 'photo', video: 'video', document: 'document', voice: 'voice', audio: 'audio', sticker: 'sticker',
};

/** A customer's file name made safe for a header: well-formed text (a lone surrogate would make encodeURIComponent throw), no control characters, at most 150 characters. Null when nothing is left. */
function cleanName(name: string | null | undefined): string | null {
  if (!name) return null;
  const wellFormed = name.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const cut = Array.from(wellFormed).slice(0, 150).join('');
  return cut === '' ? null : cut;
}

/** The name a saved file gets: the document's own, else the kind and message number with an extension from the served type. Never blank. */
export function mediaFileName(msg: ChatMediaMessage, messageId: number): string {
  const media = msg.content.kind === 'media' ? msg.content : null;
  const own = cleanName(media?.filename);
  if (own) return own;
  const type = servedType(media?.mimeType);
  return `${KIND_NAMES[media?.media ?? ''] ?? 'file'}-${messageId}.${(type && EXTENSIONS[type]) ?? 'bin'}`;
}

/** `attachment` with the name as RFC 5987 UTF-8 (Hebrew, quotes and line breaks included) beside a plain ASCII fallback. */
function attachment(name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** What may be logged of a failure: never the URL, which holds the token (a fetch error's message can). */
function describe(err: unknown): unknown {
  if (err instanceof GrammyError) return { code: err.error_code, description: err.description };
  return err instanceof Error ? { name: err.name } : { name: typeof err };
}

/**
 * Stream the file from Telegram. `download` forces an attachment (the signed
 * download link); otherwise only documents and types that are not safe to show
 * are attachments. Telegram's "file is too big" answers 413 with code too_big,
 * any other failure 502, logged without the URL.
 */
export async function serveChatMedia(msg: ChatMediaMessage, messageId: number, download: boolean): Promise<Response> {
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
    return Response.json({ error: 'Could not load the file' }, { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    console.error(`[wa-chats] Telegram file host answered ${upstream.status} for message ${messageId}`);
    // Not read: let the connection go.
    await upstream.body?.cancel().catch((err) => console.warn('[wa-chats] could not cancel the file body:', describe(err)));
    return Response.json({ error: 'Could not load the file' }, { status: 502 });
  }

  const media = msg.content.kind === 'media' ? msg.content : null;
  const type = servedType(media?.mimeType, upstream.headers.get('content-type'));
  const headers = new Headers({
    'content-type': type ?? 'application/octet-stream',
    'cache-control': download ? 'private, no-store' : 'private, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
  if (download || !type || media?.media === 'document') headers.set('content-disposition', attachment(mediaFileName(msg, messageId)));
  return new Response(upstream.body, { status: 200, headers });
}
