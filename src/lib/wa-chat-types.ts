// Types of the WhatsApp conversations feature. Client-safe: no server imports,
// because the chat screens import these too.

// Same values as MediaKind in src/lib/whatsapp-inbound.ts (declared again so
// this file never pulls the server module into the browser).
export type MediaKind = 'image' | 'video' | 'document' | 'voice' | 'audio' | 'sticker';

export type ChatStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'refused';

export type ChatContent =
  | { kind: 'text'; text: string }
  | {
      kind: 'media';
      media: MediaKind;
      mimeType: string | null;
      caption: string | null;
      filename: string | null;
      file: 'ready' | 'too_big' | 'unavailable';
    }
  | { kind: 'location'; latitude: number; longitude: number; name: string | null; address: string | null }
  | { kind: 'contacts'; lines: { name: string; phones: string[] }[] }
  | { kind: 'reaction'; emoji: string }
  | { kind: 'other'; type: string }
  | { kind: 'template'; template: string; params: string[] }
  | { kind: 'no_answer_needed' };

/** Where an outgoing message came from: the app sends it automatically, or staff write it in the app or in Telegram. */
export type ChatSource = 'auto' | 'app' | 'telegram';

/** Who an outgoing message belongs to, for the chat history. */
export interface ChatContext {
  groupId: number;
  source: ChatSource;
  sentBy: number | null;
}

const STATUS_RANK: Record<ChatStatus, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 4, refused: 5 };

/** How far a message got: a status only ever moves to a higher rank. */
export function statusRank(s: ChatStatus): number {
  return STATUS_RANK[s];
}
