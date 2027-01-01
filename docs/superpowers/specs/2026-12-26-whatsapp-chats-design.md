# WhatsApp conversations in the app (C) — design

Date: 2026-12-26. Status: draft for the owner's approval (builder check: nothing important left).
Builds on B (`docs/superpowers/specs/2026-12-26-customer-replies-design.md`): replies from Telegram, the payment line and the hand-sent invitations.

## Why

The owner wants to stop using their personal WhatsApp for the bakery: one number, the bakery's, for the automatic messages and for every conversation. B lets staff answer a forwarded message from Telegram. That isn't enough (owner, 2026-12-26): the owner also writes to people who aren't saved as customers, and wants each bakery's conversations to belong to the bakery, not to one phone. Anyone allowed in can open a chat, see everything said so far, and pick it up: "a killer feature but done properly".

## What the owner decided (2026-12-26)

- **A conversations screen in the app** (option 1). Not an outside inbox service (Chatwoot and the like take over the WhatsApp connection the app's forwards rely on, and add a fee or a server). Not "start a chat" in Telegram only (no history).
- **Per bakery.** Each bakery (group) has its own conversations, open to everyone in it with the right role.
- **Picking up a chat:** the screen shows who else has it open ("x, y and z are looking"), not chat ownership.
- **Accepted when proposed** (not objected to; listed here so the builder doesn't reopen them):
  - owner and managers only;
  - every bakery message shows who sent it and from where;
  - WhatsApp's sent, delivered and read ticks;
  - Telegram forwards stay, with an "open chat" button added;
  - a customer's screen opens their chat and a chat opens its customer;
  - photos and voice notes from customers shown in the app, through Telegram's copy of the file (free; see Media);
  - "seen by" under the customer's last message;
  - nobody owns a chat: whoever answers is picking it up;
  - live refresh only while the screen is on.
- **The WhatsApp buttons on the customer list and a customer's screen open the bakery chat in the app** for owners and managers, instead of WhatsApp on their own phone (option a, "go with recommended"). **Changed 2026-12-27, before it shipped:** the owner also needs the old button, so each number has both: the chat in the app, and the green WhatsApp button as it was.
- **Customers see blue ticks** when someone from the bakery opens their chat in the app (option a, same answer).
- **The payment number** is typed in settings by the owner after B deploys. Nothing in C touches it.

## Goals

1. Every WhatsApp message the bakery number sends or receives, from the day C deploys, is in one history per bakery and per WhatsApp number: what customers wrote (text, photos, voice notes, files, locations, contacts, reactions), staff answers from the app or from Telegram, and the automatic messages (new order, ready, cancelled, weekly reminder, invitations).
2. A conversations screen lists every chat, newest first, marks the ones waiting for an answer, and opens any of them.
3. From a chat, staff answer with text while WhatsApp allows it (24 hours since the customer last wrote) and send an invitation when it doesn't.
4. Staff can start a chat with any number, saved or not, by sending an invitation.
5. Two staff never answer the same message without knowing: each sees who else is in the chat, who is writing, who has already seen the last message, and every answer signed.
6. Telegram keeps working exactly as in B, and both places show the same conversation.

## Non-goals

- Photos, voice notes or files sent by staff. Text and the two invitations only, as in B. (My call: it keeps the round to what B already sends; adding media later means uploading to Meta and is its own piece of work.)
- History from before C deploys. Messages that came in earlier exist only in Telegram. (If B ships before C, B's staff answers in `wa_replies` may be copied into the history; builder's call.)
- Chat ownership, assigning, or handing over. The owner chose presence.
- Bakers and drivers in chats. The driver's own WhatsApp button on the deliveries screen stays as it is.
- Answering a sender whose number WhatsApp hides (known only by a business-scoped ID). Their chat shows read-only with a note, as B can't answer them either.
- Push notifications from the app. Telegram already announces every message.
- Editing or deleting sent messages, deleting a history, archiving chats, group chats, calls.
- A typing indicator shown to the customer.

## Anti-goals

- A chat screen that keeps the database awake when nobody is looking at it.
- Two staff answering the same message without either seeing the other's answer.
- A customer message that reaches Telegram but is missing from the chat, or the other way round.
- Bakers or drivers reaching customer numbers or chats through any route, including the media route.
- B's Telegram reply flow behaving differently than it does today.
- The Telegram bot token reaching the browser.
- The kitchen screen rebuilding its saved copy every few seconds because of chat writes.

## Constraints

- **WhatsApp's rules:** free text only within 24 hours of the customer's last message; past that only approved templates, which today means the two invitations (`order_invite_shabbat`, `order_invite_week`, MARKETING, about 14 agorot each). Meta's refusal (131047) stays the final word, as in B.
- **Free plans:**
  - Neon: 100 compute hours a month; the database sleeps after 5 idle minutes and any request wakes it.
  - Vercel Hobby: 1 million function calls and 4 hours of active CPU a month.
  - Polling every 10 seconds for 2 hours a day is about 22,000 calls and a few minutes of CPU a month; the database cost is the 15 or so compute hours it stays awake.
- **Telegram:** a bot can download files up to 20 MB (upload limit 50 MB). File references (`file_id`) don't expire. The download link contains the bot token, so files go through the server.
- **The write hook** (`src/db/write-hook.ts`) marks the kitchen screen stale after every successful write. Chat writes (history, presence) must not do that: the kitchen screen shows none of them.
- **Repo rules (AGENTS.md):**
  - DB only through `src/db/index.ts`;
  - explicit `ORDER BY` with tie-breaks;
  - every caught error logged;
  - `LoadError` when a screen's data failed to load;
  - every string through `src/lib/i18n.ts`;
  - times in Israel time, 24-hour hh:mm;
  - migrations with IF NOT EXISTS (the Neon migrator runs statements one by one);
  - mobile first, RTL, light and dark;
  - one icon library (lucide);
  - no hover-only UI.
- **Hebrew copy is gender-neutral wherever it names a staff member**, since the app doesn't know anyone's gender: "דנה ואבי בשיחה עכשיו", "דנה באמצע כתיבה", "נראה ע״י דנה 07:05".
- **B ships on its own.** C is built on the branch `chats` (worktree `../just-an-orders-manager-chats`). B goes out when Meta approves its templates, with or without C. If B is deployed first, C's migration takes the next free number.

## Approaches

1. **Conversations screen in the app** (picked). One history per bakery and number, written by the app's own send and receive code; a list screen and a chat screen in the mini app. Builds on B and keeps Telegram as it is.
2. **An outside inbox service** (Chatwoot, respond.io). Rich out of the box, but it takes over the WhatsApp connection the app's forwards and order messages rely on. It also costs a monthly fee or a server to run, and staff would have a second app to learn.
3. **"Start a chat" in Telegram.** Smallest: type a number, the bot sends an invitation. No history and no shared view, so it misses the point.

## Design

### Who

- **Owner and managers** of a bakery see its chats and answer them, the same people B's replies allow.
- **Bakers and drivers** get no tab, and every chat route answers 403 for them: the list, a chat, sending, the media route. The check is the user's role in the chat's own group, not just membership.

### The conversations list

A new bottom-nav tab, שיחות, for owners and managers only. The nav already varies by role.

```
שיחות                              + שיחה חדשה
[ חיפוש לפי שם או מספר            ]
● דנה כהן                     10:42
  אפשר גם כוסמין?
  מיכל (לא שמור/ה)             אתמול
  תודה רבה!
  050-1234567                  ג׳ 24/12
  הודעה אוטומטית: ההזמנה מוכנה
```

- **Order:** one row per chat, newest message first, with a tie-break on the chat id.
- **What a row shows:** the name, then the last message's first line and its time (hh:mm today; "אתמול"; otherwise the day and date). When the bakery sent that message, its WhatsApp tick comes before the text, the same icons as in the chat: sending, sent, delivered, read, or red when it did not arrive (the owner, 2026-12-30). Read is WhatsApp's blue and a heavier line, here and in the chat: the app's violet was too close to the grey of delivered (the owner, 2027-01-01). A customer's message and a note have none.
- **Names:**
  - a saved customer's name, with the number's label beside it when it has one (added 2026-12-27);
  - otherwise the name WhatsApp gives, marked as not saved (gender-neutral wording, builder picks it);
  - otherwise the number, shown as `050-1234567` (`localPhoneDisplay`) when it is Israeli.
- **Waiting mark:** a sign (an amber bubble with an exclamation mark) at the start of a chat waiting for an answer, like a missed call in a call log (see Picking a chat up). It is the only mark for it: the first version's dot and bold name read as "unread", and opening a chat doesn't answer it (the owner, 2026-12-27). The list has no read/unread state.
- **Search:** one box filters by name or number.
- **The tab's sign:** while any chat is waiting, the tab carries the list's own sign, without a number: a number on a tab reads as an unread count (the owner, 2026-12-27; it first showed one). Only a screen reader is told how many. The count behind it is fetched when the app opens and when the user moves between screens, with no timer.
- **Refresh:** while the list is on screen it refreshes about every 30 seconds.

### A chat

```
←  דנה כהן  ·  פתח לקוח
   אבי בשיחה עכשיו
-----------------------------------------
                 [ שלום, אפשר להזמין לשישי? ]   10:40
                 [ אפשר גם כוסמין?          ]   10:42
                          נראה ע״י אבי 10:43
[ בטח! שני כוסמין לשישי.   ]
  דנה · מהאפליקציה · 10:45 ✓✓
[ הודעה אוטומטית: ההזמנה התקבלה ]
  2 × כוסמין · ₪56 · 10:46 ✓✓
-----------------------------------------
אפשר לכתוב חופשי עד 10:42 מחר
[ כתבו תשובה…                     ] [שלח]
```

- **Sides:** the customer on one side and the bakery on the other, mirrored the way Hebrew WhatsApp does it (the customer's bubbles on the right). The look follows the app's own tokens; the builder designs it with the frontend-design skill.
- **Signatures and ticks:** every bakery message is signed with who sent it and from where (app or Telegram), or "automatic", with its time and WhatsApp's tick: sent, delivered, read, or failed with the reason.
- **Automatic messages** show as one short line naming the message (ההזמנה התקבלה, ההזמנה מוכנה לאיסוף, …), with the values the template carried (items, total) small underneath. That is what the customer saw.
- **Customer content:**
  - text and captions as written;
  - photos inline;
  - voice notes and audio as a player;
  - files as a named download;
  - a location as a map link;
  - contacts as names and numbers;
  - a reaction as a small line ("הגיב/ה 👍", gender-neutral wording);
  - anything WhatsApp sends that can't be shown as a "סוג הודעה שלא נתמך" line, as in the Telegram forward.
- **Top line:** the name, under it the number with its label when it has one (added 2026-12-27), with "פתח לקוח" when the number belongs to a saved customer. A number on two customers shows both, each opening its own. An unsaved number shows "שמירה כלקוח" instead.
- **The box at the bottom depends on WhatsApp's window:**
  - **Open** (the customer wrote in the last 24 hours): a text box, and a small line with when it closes, Israel time.
  - **Closed, or the customer never wrote:** the two invitation buttons (Shabbat, start of week) with one line saying why free text isn't possible.
  - **Opted out** (`customers.reminder_opt_out`): the invitation buttons are disabled with a note.
  - **Hidden number:** no box, only the note that it can't be answered.
- **Sending:**
  - The text appears at once as "sending" and turns into the real message, or into "לא נשלח" with the reason. The reasons are B's: window closed, Meta error code, or not sent.
  - A long text goes whole: one WhatsApp message up to Meta's 4,096-character limit. Longer is refused before sending, with a note.
- **Refresh:** while the chat is on screen it refreshes about every 10 seconds, and right after you send. Each refresh brings new messages, tick changes and who else is there.

### Starting a chat

- "+ שיחה חדשה" on the list: type a number, or pick a customer and one of their WhatsApp numbers. The chat opens, made if it didn't exist. It has an empty history and the invitation buttons, since the window is closed.
- A customer's screen and the customer list open a number's chat through a button of their own beside the WhatsApp one (see Customers and chats), the same way.
- An invitation to an unsaved number is recorded in the chat only. The invitations' send log (`reminder_sends`) needs a customer and a phone row, so it keeps logging saved customers only, as today.
- **Sharing the send path:** sending an invitation from a chat goes through the same send code as the customer-list invitations (`POST /api/reminders/send`), generalised to take a bare number. The opt-out rule and the template choice stay in that one place.

### Picking a chat up

- **Who is here:** while a chat is open, each refresh also says "I'm here" (and "I'm writing" while the reply box has text). The top line names the others with it open in the last half-minute or so ("דנה ואבי בשיחה עכשיו"). Someone writing shows as "דנה באמצע כתיבה". You never see yourself.
- **Seen by:** under the customer's last message, the staff who have opened the chat since it arrived, with the time each first saw it ("נראה ע״י דנה 07:05, אבי 08:10").
- **Waiting for an answer:**
  - **Starts** when the customer sends anything except a reaction.
  - **Ends** when anyone from the bakery answers it: text from the app or from Telegram, or an invitation sent to that one customer.
  - **Doesn't end** on an automatic message, or on a bulk invitation to many customers from the customer list: those answer nobody. The one exception (2026-12-30) is the confirmation of an order staff made from the customer's own message, which answers up to that message (`2026-12-30-order-from-customer-message-design.md`).
  - **"אין צורך במענה"** (no answer needed) ends it by hand, for a "thank you". It is recorded with who pressed it, and shown in the chat as a small line.
  - **"נדרש מענה"** (an answer is needed; the owner, 2026-12-30) is its opposite, in the same place while the chat isn't waiting: the chat waits again from the customer's last message, until a new answer or "אין צורך במענה". It is recorded and shown the same way. Not offered when the customer never wrote more than a reaction.
  - **One derived rule** (not a flag that sends set and clear): the chat waits from the earliest customer message (not a reaction) that no live staff answer covers. Each staff send and each no-answer note records `answers_through_id`, the customer's latest message it answers: what that person had seen of the chat (their own view's "seen through"), or the chat's latest customer message when they never opened it (a Telegram reply, an invitation from a customer's screen). So a message that lands while someone is writing, or that the person pressing "no answer needed" has not seen, keeps the chat waiting. An answer that Meta accepts and then fails (a later `failed` status) stops covering, and the chat waits again from the original time; a failed automatic message changes nothing.
- **Signatures:** every answer is signed, so the next person sees who took it.

### Telegram

- B's forward to owner and managers stays as it is, with a "פתח שיחה" button added. It opens this chat in the mini app. "פתח לקוח" stays when exactly one customer matched.
- A message is stored in the history before it is forwarded, so the button's chat always exists.
- A reply in Telegram (B) is written to the history like an app answer, signed "מטלגרם".
- **An answer from the app** is copied to the bakery's owner and managers on Telegram, except whoever sent it. It uses B's copy message ("דנה ענתה: …" in B's wording), and the owner's copy names who got it, as B does.
  - These copies are recorded as forward copies, so replying to one in Telegram continues the chat.
  - This keeps Telegram-only staff from answering blind. It is the same reason B copies Telegram answers.

### Customers and chats

- A chat belongs to one bakery and one WhatsApp number: digits as Meta gives them, e.g. 972501234567. A sender whose number is hidden gets a chat keyed by WhatsApp's ID instead.
- **Which customer** a chat belongs to is worked out from the number when it is shown, through the same normalisation `findCustomersByPhone` uses. Saving a customer with that number links the chat with no other step. Removing the number unlinks it.
- **Several bakeries:** an incoming message matched to customers in two bakeries goes into each bakery's own chat, as B forwards it to each. A number no customer has goes to the public site's bakery (`PUBLIC_SITE_GROUP_ID`), as B does.
- **"שמירה כלקוח"** opens the new-customer form with the number and WhatsApp's name filled in.
- **The existing WhatsApp buttons** (the customer list row and its number picker, and each number on a customer's screen) stay as they were (`wa.me`, the staff member's own phone and number), and owners and managers get a second button beside each, with the icon of the chats tab, that opens that number's chat in the app (changed 2026-12-27; it first replaced the `wa.me` button). What is written from the phone doesn't show in the app's chat and doesn't clear its waiting mark. A baker, who has no chats, keeps today's `wa.me` button (my call: bakers don't get chats, and taking the button away was not asked). The driver's button on the deliveries screen stays `wa.me`.

### Media

- When a customer sends a photo, voice note, video, audio, file or sticker, B already downloads it from Meta and uploads it to Telegram with the forward. Telegram's answer carries a permanent file reference (`file_id`). C keeps that reference on the stored message and nothing else: no file storage of our own.
- **Showing a file:** the app asks a media route for the message. That route serves only the chat's own owner and managers. It asks Telegram for the file and streams it back with its type. The page loads it through its authenticated fetch, since `<img>` and `<audio>` can't send the app's login header.
- **When there's no copy:**
  - a file Telegram won't hand a bot (over 20 MB), or one that never reached Telegram (too big to forward, or Meta's media expired: B's existing notes) shows a line saying so, pointing to the Telegram forward where there is one;
  - if no Telegram forward succeeded, the message shows without the file and a note.
- **Voice notes** reach Telegram as OGG/Opus. Whether Telegram's in-app browser on iPhone plays that must be checked. Where it can't, the note offers a download instead of a broken player.

### Ticks

- Every send the app makes records Meta's message id: the order messages, the weekly reminder, invitations, staff texts from the app and from Telegram.
- Meta's status webhook (sent, delivered, read, failed) updates that message.
  - Statuses can arrive out of order, and one message can produce both a `delivered` and a `failed` (the customer is logged in on several devices and one of them didn't get it; `delivered` means it reached at least one). So the order is sending < sent < failed < delivered < read, refused is terminal, and a status only moves to a higher one: a late `failed` never overwrites `delivered` or `read`, and a `delivered` or `read` after a `failed` moves the message on and clears its error code (and, for a staff answer, works the waiting mark out again).
  - A message reported both ways reached the customer on one device and missed another. It counts as delivered everywhere, and a small grey line under it says "לא הגיעה לכל המכשירים של הלקוח" (`missed_device`): no waiting dot, no red mark, no Telegram message (the owner, 2026-12-27).
  - A status for a message the history doesn't have is ignored with a log line.
- **A failure is marked in the chat for whoever opens it.** The bubble keeps its red border and icon, and the line under it says in semibold red what happened, then why: "לא הגיעה ללקוח" when Meta accepted the message and failed to deliver it (a code), "לא נשלחה" when it never went out (refused, or failed with no code). The status icon's label follows the same two cases. The reasons are one client-safe function (`failureReason`) shared by the bubble, the line under the text box and both Telegram notices: 131047 (more than 24 hours since the customer wrote), 131026 (not on WhatsApp, or the customer has to accept the new terms or update WhatsApp: Meta lists all three), 130403 (the bakery blocked the customer in WhatsApp; unblocking fixes it), 131049 (WhatsApp held the marketing message back; Meta gives no cause and no promise a retry works), 131050 (marketing messages turned off), anything else "שגיאה {code}".
- **The writer of a staff text that failed is told once**, wherever they wrote it from:
  - from Telegram: B's notice under their own message (`handleReplyStatus`), unless the history already has the message as delivered or read; with no history row it behaves as before;
  - from the app: one Telegram message to the writer only, if they are still an owner or manager of the group, saying their message to the customer didn't reach them, why, quoting the text (escaped, cut to fit Telegram's limit) with the "פתח שיחה" button. It goes out only when that webhook call moved the row to `failed` (so a repeated webhook sends nothing), is recorded as a forward copy (a reply to it continues the chat), and a failure to send it is logged and never makes the webhook answer 500. The history is updated first, then the notices.
  - not for invitations (their limit failures are common and show in the chat) or automatic messages; nobody else is told, the others see the mark. A notice already sent is not corrected if a `delivered` arrives later.

### Read ticks for the customer

- When a staff member has a chat open and it shows customer messages that aren't yet marked read, the app tells Meta the latest one was read. The customer then sees blue ticks, as when the owner reads on their phone today. Meta counts earlier messages as read with it.
- Only an open chat on screen does this. The list, the Telegram forward and the nav count don't.
- Each message is marked once: the history records that it was marked. The receipt goes out after the response (`after()`), so opening a chat never waits for Meta. A failure is logged and never blocks the chat. Meta refuses to mark very old messages, and that refusal is logged and ignored.

### What gets recorded

Three kinds of data (names and columns are the builder's):

- **Chats:** bakery, number (or WhatsApp's ID), the name WhatsApp last gave, the last message time, the last customer message time (the 24-hour window) and since when it is waiting (derived from the messages; the note and the sent messages carry who ended it).
- **Messages:** chat, direction, who sent it (customer, a staff member through the app or Telegram, or automatic), the content (text, or the template's name and values, or the media's kind, type, file name and Telegram reference, or location or contacts), Meta's message id, status, error code, time.
  - An incoming message is stored once per chat, even when Meta delivers it twice.
  - The same message id can appear in two bakeries' chats.
- **Presence:** per chat and staff member, when they last had it open, when they last wrote in the box, and when they first saw the latest customer message.

Writes to these tables must not mark the kitchen screen stale (see Constraints).

**One code path per action:**

- one function records every outgoing send, called from the send layer (`sendWhatsAppTemplate` and `sendWhatsAppText` in `src/lib/whatsapp.ts`, or one wrapper around them that every caller uses), so no send can skip the history;
- one function stores every incoming message, called from `handleInboundMessage` inside B's claim;
- one function sends a staff answer, used by both B's Telegram reply handler and the app.

### Refresh and cost

- An open chat refreshes about every 10 seconds; the list about every 30 seconds.
- Both stop when the page is hidden (the app in the background, the phone locked, or the mini app minimised inside Telegram: `WebApp.isActive` false, with its `activated`/`deactivated` events) and refresh at once on return.
- Both stop for good on a refusal: the app's login lasts an hour (401: a lasting line says to close and reopen the app, the messages stay readable, the text box keeps its text but sends nothing), a member who lost access is sent away (403), a chat that is gone shows "not found" (404). Coming back to the page does not restart a stopped poll; a full reload does. A send, invitation or "no answer needed" refused with 401/403/404 did not happen for certain and says so; only a dropped connection or a server error is "unknown".
- The nav count has no timer.
- With these limits the estimate in Constraints holds: about 2 hours a day of open chats costs about 15 of Neon's 100 monthly hours.

### Errors

- **A screen whose data failed to load** shows `LoadError`, and its failed flag clears only on a successful load (repo rule).
- **A failed send** shows under its bubble and is logged with a `[tag]`.
- **Storing an incoming message** is part of handling it, and comes before the file is fetched, so a photo followed quickly by a text keeps its place: claim, targets, store (a media message with its file "on the way"), fetch the file, record its outcome (`too_big` / `unavailable`, which bumps the row so an open chat corrects itself), forward, file id, forwarded. A retryable media error still releases the claim and answers 500; the retry stores nothing twice. Every string of the content and the name is cleaned first (NUL removed, lone surrogates replaced), because either makes the jsonb insert fail and the webhook would answer 500 forever. If storing fails, B's claim is released and the webhook answers 500, so Meta's retry brings it back. The Telegram forward is held to the same rule today.
- **Recording an outgoing send** never fails the send: the message already went out. The failure is logged loudly, as B does with the forward copies.
- **The media route** logs and answers an error status. The page shows the "no copy" note.

## Left to the builder

- Table and column names, indexes, and whether B's `wa_replies` folds into the message history (it must keep working as B's Telegram dedupe claim).
- Endpoint shapes, and how "I'm here" rides on the chat's refresh.
- The exact refresh intervals and presence windows, within "about 10 s / 30 s / half a minute".
- Which of a Telegram message's file references is kept (largest photo size).
- How the write hook skips the chat tables.
- The bubble design, through the frontend-design skill and the app's existing tokens.

## Calls I made (for the owner to check)

- Text and invitations only from the app; no staff photos or voice notes this round.
- History starts on deploy; no backfill from Telegram.
- An answer from the app is copied to the other owners and managers on Telegram.
- "No answer needed" button for chats like a "thank you".
- A search box on the list.
- The nav count refreshes on app open and between screens, with no timer.
- Bakers keep today's WhatsApp button to their own phone, since they have no chats.
- Unsaved-number invitations are kept in the chat only, not in the invitations' send log.
