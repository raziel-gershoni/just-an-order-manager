import { InlineKeyboard } from 'grammy';
import { t } from './i18n';
import { siteBaseUrl } from './site-url';
import type { InboundContent } from './whatsapp-inbound';

/**
 * The buttons under a customer's WhatsApp message on Telegram. Drawn here for
 * the forward itself and again when the create-order button is taken off it
 * (src/lib/wa-order-button.ts), because Telegram replaces a keyboard whole.
 */

/** The button every WhatsApp message to staff carries: opens the chat inside the app. */
export function openChatKeyboard(chatId: number): InlineKeyboard {
  return new InlineKeyboard().webApp(t('notify.wa_open_chat'), `${siteBaseUrl()}/miniapp/chats/${chatId}`);
}

/**
 * Whether a message can be the start of an order: something was written, said
 * or sent as a file. `orderFrom` below is null for any other.
 */
export function canMakeOrder(content: InboundContent): boolean {
  return content.kind === 'text' || (content.kind === 'media' && content.media !== 'sticker');
}

/**
 * The forward's buttons. `customerId` only when exactly one customer matched;
 * `orderFrom` is the stored message (`wa_chat_messages.id`) an order can be made
 * from, null when it can't or one already was. Never Meta's own message id: it
 * holds the customer's number, and this is a link.
 */
export function forwardKeyboard(v: { chatId: number; customerId: number | null; orderFrom: number | null }): InlineKeyboard {
  const keyboard = openChatKeyboard(v.chatId);
  if (v.orderFrom !== null) {
    keyboard.webApp(t('notify.wa_create_order'), `${siteBaseUrl()}/miniapp/orders/new?wa=${v.orderFrom}`);
  }
  if (v.customerId !== null) {
    keyboard.row().webApp(t('notify.wa_open_customer'), `${siteBaseUrl()}/miniapp/customers/${v.customerId}`);
  }
  return keyboard;
}
