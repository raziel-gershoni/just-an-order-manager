import { normalizePhoneNumber } from './phone-links';
import { outboundAllowed, logSuppressed } from './outbound';
import { recordOutbound } from './wa-chat-store';
import { parseChatNumber, type ChatContext } from './wa-chat-types';

export { normalizePhoneNumber };

const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const WHATSAPP_PHONE_ID = process.env.WHATSAPP_PHONE_ID;
// Meta retires each Graph API version about two years after the next one
// ships (v21.0 goes on 2027-01-21; v26.0 has no date yet). Raise it here, the
// one place the app calls Meta, after reading the WhatsApp changelog.
const GRAPH_API_VERSION = 'v26.0';

/**
 * One POST to a Graph send endpoint. A refusal comes back as { ok: false };
 * a network failure throws, since the message may have gone out anyway.
 * `messageId` is Meta's id for the message (the wamid), which its delivery
 * status webhooks name; it is null only when the answer wasn't the JSON Meta
 * documents, which doesn't turn an accepted send into a failure.
 */
async function postToMeta(
  endpoint: 'messages' | 'marketing_messages',
  body: string
): Promise<{ ok: true; messageId: string | null } | { ok: false; error: string }> {
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${WHATSAPP_PHONE_ID}/${endpoint}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body,
    }
  );
  if (!res.ok) return { ok: false, error: await res.text() };

  let text = '';
  try {
    text = await res.text();
    const id = (JSON.parse(text) as { messages?: { id?: unknown }[] }).messages?.[0]?.id;
    if (typeof id === 'string') return { ok: true, messageId: id };
    console.warn('WhatsApp accepted the send but returned no message id:', text.slice(0, 300));
  } catch (err) {
    console.warn('WhatsApp accepted the send but the answer could not be read:', err, text.slice(0, 300));
  }
  return { ok: true, messageId: null };
}

export async function sendWhatsAppTemplate(
  to: string,
  templateName: string,
  lang: string = 'he',
  params: string[] | undefined,
  // For templates with an IMAGE header: Meta does NOT reuse the sample image
  // uploaded at template creation — the image must be supplied (as a public
  // URL) on every send.
  headerImageUrl: string | undefined,
  // Reminders are promotional. Meta moves those to the Marketing Messages API
  // and stops taking them on /messages on 2027-10-13; order notifications are
  // utility and stay on /messages.
  opts: { marketing?: boolean; chat: ChatContext }
): Promise<boolean> {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID) return false;

  // Same reason as the Telegram guard: a scratch branch isolates rows, not the
  // customer's phone.
  if (!outboundAllowed()) {
    logSuppressed(`WhatsApp template "${templateName}"`);
    return false;
  }

  // An Israeli number in any spelling, or an international one that says its country (+...).
  const normalized = parseChatNumber(to);
  if (!normalized) {
    // Was silent before — a malformed/invisible-char number just returned false
    // with no trace. JSON.stringify surfaces any hidden bidi marks in the log.
    console.error('WhatsApp send skipped — unrecognized phone number:', JSON.stringify(to));
    return false;
  }

  const template: Record<string, unknown> = {
    name: templateName,
    language: { code: lang },
  };

  const components: unknown[] = [];
  if (headerImageUrl) {
    components.push({
      type: 'header',
      parameters: [{ type: 'image', image: { link: headerImageUrl } }],
    });
  }
  if (params && params.length > 0) {
    components.push({
      type: 'body',
      parameters: params.map((text) => ({ type: 'text', text })),
    });
  }
  if (components.length > 0) {
    template.components = components;
  }

  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    to: normalized,
    type: 'template',
    template,
  });

  // What Meta finally answered, kept in the customer's chat once (a marketing
  // attempt that fell back to /messages is one send, not two).
  const record = (result: { ok: true; messageId: string | null } | { ok: false; code: number | null }) =>
    recordOutbound({
      chat: opts.chat,
      phone: normalized,
      content: { kind: 'template', template: templateName, params: params ?? [] },
      result,
    });

  try {
    if (opts.marketing) {
      const mm = await postToMeta('marketing_messages', body);
      if (mm.ok) {
        console.log('WhatsApp sent (marketing_messages):', normalized, templateName, mm.messageId ?? '(no message id)');
        await record({ ok: true, messageId: mm.messageId });
        return true;
      }
      // Refused there, so nothing was sent: the business hasn't accepted the
      // Marketing Messages terms yet, or Meta files this template as utility
      // (134100). /messages carries it, as it always has.
      console.warn('WhatsApp marketing_messages refused, sending via messages:', normalized, templateName, mm.error);
    }

    const res = await postToMeta('messages', body);
    if (!res.ok) {
      console.error('WhatsApp send failed:', normalized, res.error);
      await record({ ok: false, code: graphErrorCode(res.error) });
      return false;
    }

    console.log('WhatsApp sent:', normalized, templateName, res.messageId ?? '(no message id)');
    await record({ ok: true, messageId: res.messageId });
    return true;
  } catch (err) {
    console.error('WhatsApp send error:', err);
    await record({ ok: false, code: null });
    return false;
  }
}

/** What became of a free-text send: Meta's id once accepted, or its error code. */
export type WhatsAppTextResult =
  | { ok: true; messageId: string | null }
  | { ok: false; code: number | null; error: string };

/**
 * A plain text message, for a staff answer to a customer (src/lib/wa-replies.ts).
 * WhatsApp takes free text only within 24 hours of the customer's last
 * message; past that Meta refuses it with 131047, here or later in a failed
 * delivery status. A network failure is reported as a failure with no code:
 * the text may have gone out anyway, so it is never retried here.
 */
export async function sendWhatsAppText(to: string, text: string, chat: ChatContext): Promise<WhatsAppTextResult> {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID) {
    console.error('[whatsapp] text send skipped: WHATSAPP_TOKEN or WHATSAPP_PHONE_ID is not set');
    return { ok: false, code: null, error: 'not configured' };
  }
  if (!outboundAllowed()) {
    logSuppressed('WhatsApp text');
    return { ok: false, code: null, error: 'outbound disabled' };
  }
  // A number Meta itself gave (a reply goes back to the wa_id the customer wrote
  // from, any country) is used as it is; anything else is read as an Israeli one.
  const normalized = /^[1-9]\d{7,14}$/.test(to) ? to : normalizePhoneNumber(to);
  if (!normalized) {
    console.error('WhatsApp text skipped — unrecognized phone number:', JSON.stringify(to));
    return { ok: false, code: null, error: 'unrecognized phone number' };
  }
  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    to: normalized,
    type: 'text',
    text: { body: text, preview_url: false },
  });
  const content = { kind: 'text' as const, text };
  try {
    const res = await postToMeta('messages', body);
    if (!res.ok) {
      console.error('WhatsApp text refused:', normalized, res.error);
      const code = graphErrorCode(res.error);
      await recordOutbound({ chat, phone: normalized, content, result: { ok: false, code } });
      return { ok: false, code, error: res.error };
    }
    console.log('WhatsApp text sent:', normalized, res.messageId ?? '(no message id)');
    await recordOutbound({ chat, phone: normalized, content, result: { ok: true, messageId: res.messageId } });
    return { ok: true, messageId: res.messageId };
  } catch (err) {
    console.error('WhatsApp text send error:', err);
    await recordOutbound({ chat, phone: normalized, content, result: { ok: false, code: null } });
    return { ok: false, code: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Tell WhatsApp the bakery read a customer's message (the customer sees blue
 * ticks). Never throws; false when it wasn't sent or Meta refused.
 */
export async function markWhatsAppRead(waMessageId: string): Promise<boolean> {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID) {
    console.error('[whatsapp] read receipt skipped: WHATSAPP_TOKEN or WHATSAPP_PHONE_ID is not set');
    return false;
  }
  if (!outboundAllowed()) {
    logSuppressed('WhatsApp read receipt');
    return false;
  }
  try {
    const res = await postToMeta(
      'messages',
      JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: waMessageId })
    );
    if (!res.ok) {
      console.warn('[whatsapp] read receipt refused:', waMessageId, res.error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[whatsapp] read receipt error:', waMessageId, err);
    return false;
  }
}

/**
 * A failed media lookup or download; `status` is Meta's HTTP status, null when
 * it never answered; `code` is the Graph error code in its body, when it gave one.
 */
export class WhatsAppMediaError extends Error {
  constructor(message: string, readonly status: number | null, readonly code: number | null = null) {
    super(message);
    this.name = 'WhatsAppMediaError';
  }
}

export type WhatsAppMedia =
  | { ok: true; bytes: Buffer; mimeType: string | null }
  | { ok: false; reason: 'too_big'; sizeBytes: number };

async function graphGet(url: string, what: string): Promise<Response> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
  if (!res.ok) {
    const body = await res.text();
    throw new WhatsAppMediaError(`${what} HTTP ${res.status}: ${body.slice(0, 500)}`, res.status, graphErrorCode(body));
  }
  return res;
}

function graphErrorCode(body: string): number | null {
  try {
    const code = Number((JSON.parse(body) as { error?: { code?: unknown } }).error?.code);
    return Number.isFinite(code) ? code : null;
  } catch {
    // Not JSON (the download host answers plain text): no code to read.
    return null;
  }
}

/**
 * True when a retry of the same request can succeed once something outside the
 * message is fixed or has passed: Meta unreachable or failing (5xx), rate
 * limited, or the token rejected or lacking permission (401/403, Graph code 190
 * for a bad token, 10 and 200-299 for permissions). A 400 or 404 for a missing
 * or expired media id will never change.
 */
export function isRetryableMediaError(err: WhatsAppMediaError): boolean {
  const { status, code } = err;
  if (status === null || status >= 500 || status === 429 || status === 401 || status === 403) return true;
  return code !== null && (code === 190 || code === 10 || (code >= 200 && code <= 299));
}

/**
 * A file a customer sent: media id -> { url, mime_type, file_size } -> the
 * bytes (both calls need the token). A file bigger than `maxBytes` is not
 * downloaded; Meta's own size is trusted when it gives one.
 */
export async function fetchWhatsAppMedia(mediaId: string, maxBytes: number): Promise<WhatsAppMedia> {
  if (!WHATSAPP_TOKEN) throw new WhatsAppMediaError('WHATSAPP_TOKEN is not set', null);
  const info = (await (await graphGet(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(mediaId)}`,
    'media lookup'
  )).json()) as { url?: string; mime_type?: string; file_size?: number | string };
  if (!info.url) throw new WhatsAppMediaError('media lookup returned no url', null);
  const declared = Number(info.file_size);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, reason: 'too_big', sizeBytes: declared };
  }
  const bytes = Buffer.from(await (await graphGet(info.url, 'media download')).arrayBuffer());
  if (bytes.length > maxBytes) return { ok: false, reason: 'too_big', sizeBytes: bytes.length };
  return { ok: true, bytes, mimeType: info.mime_type ?? null };
}
