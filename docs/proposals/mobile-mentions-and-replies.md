# Mobile avatar mentions and message replies

Status: Q1–Q14 and final shared understanding confirmed. Published specification: [#2796](https://github.com/BotHarness/DeepSeekBot/issues/2796). Source implementation and focused regression coverage completed; native iOS/Android acceptance remains pending in the shared device QA workflow.
Date: 2026-10-26.

## Confirmed interaction decisions

The Human accepted Q1–Q14 in the design interview, including short-press profile presentation:

- In a Group Channel, long-pressing an eligible member's avatar inserts an Actor mention. The target includes Bots and Humans; mentioning oneself follows the existing membership and mention rules.
- Repeated long presses on different avatars add multiple mentions directly, without a member-selection dialog. An already-present valid mention of the same identity is not inserted again.
- Insert at the current caret, followed by a space. Without a valid caret position, append to the draft. Focus the composer and open the keyboard while retaining existing text and attachments.
- Mentions retain stable identity as defined by Actor mention in `CONTEXT.md`; visible names are not identifiers.
- Replies follow desktop semantics: a cancellable composer preview identifies the original author and message; sending retains the original-message relationship; the sent message displays a clickable quote that locates the original. Replying does not automatically insert an author mention. Explicit mentions and attachments can coexist with the reply.
- This delivery covers Host-connected conversations: avatar mentions in Group Channels, replies in both DMs and Group Channels. Remote computer Hosts are included. Cloud conversations are deferred.
- Reply is available for one's own or others' completed ordinary messages, including images and files. Pending, failed, streaming messages and system notices do not offer reply.
- Selecting reply on another message replaces only the reply target; cancelling reply removes only that relationship. Both operations retain text, mentions and attachments.
- Activating a sent quote first attempts to load and locate the original. If the original is deleted or inaccessible, show an unavailable-original message and retain the current message without navigating elsewhere.
- Editing a mention's label invalidates that token's identity and leaves ordinary text. Selecting the member again creates a valid mention. If a selected target is no longer mentionable at send time, retain the draft and ask the Human to resolve it; do not substitute a target or silently omit the mention.
- Persist draft text, valid mention identities and reply target per Host and conversation, restoring them after navigation or restart. If a restored attachment cannot be read, require reselection explicitly rather than silently dropping it or sending incomplete content.
- Retry retains the original message identity, body, reply target, mentions and attachments. Failed messages remain retryable across conversation navigation during the running App session. Durable failed-message recovery after process restart is outside this delivery.
- Long-pressing the avatar performs mention only; long-pressing message content opens its action menu. Neither gesture triggers the other. Retain the typed-@ picker and expose an accessible mention-member action. Verify the same behavior on iOS and Android.
- The Human superseded Q12's proposed unchanged short press: tapping a message avatar opens a bottom drawer using the existing Bot DM header chip's platform-native presentation. Long press continues to mention without also opening that drawer. Reuse each platform's existing presentation rather than promising identical iOS and Android animations.
- Tapping a Bot avatar opens that Bot's complete existing profile and actions without automatically navigating to its DM. Closing returns to the source conversation with its scroll position, text, mentions, attachments and reply target intact.
- Tapping a Human avatar, including oneself, opens a drawer with available avatar, name and group identity. This delivery adds no friendship or Human-to-Human DM capability. Missing profile facts must not be invented.

## Source findings and implementation gaps

Static inspection only; no native runtime verification has been performed.

- `apps/mobile/src/ui/chat/mention-draft.ts` currently offers Bot and all-Bot candidates. `apps/mobile/src/host/wire.ts` models named mentions with `botSlug` and does not carry Human identity in its human author variant. The accepted Human target requires completing identity support, rather than inserting name-only text.
- `apps/mobile/src/ui/chat/speaker-row.tsx` has no avatar long-press mention action.
- `apps/mobile/src/ui/chat/message-sheet.ts` has no reply action. The mobile conversation model and send tags in `apps/mobile/src/host/conversation.ts`, and channel message types in `apps/mobile/src/host/wire.ts`, omit reply relationships.
- Desktop `packages/client/src/client/bot-main.tsx` retains a conversation-scoped reply target, offers a cancellable composer preview, sends `replyTo` alongside mentions and attachments, and displays a clickable original-message preview with an unavailable fallback. Selecting reply does not itself insert an author mention. Pending and streaming messages do not offer reply.
- Cloud conversations use a separate send path in `apps/mobile/src/cloud/client.ts`; they are excluded from this delivery by Q5.
- `apps/mobile/src/host/source-drafts.ts` and `native-source-drafts.ts` persist text per Host and conversation; mention tokens and attachments currently live in screen state. Restoring text alone does not restore effective mentions.
- Failed outgoing items in `apps/mobile/src/host/conversation.ts` retain their original message ID, tags and files for retry within the live Conversation instance. These items are not durable across disposal/restart.
- Message-author avatars currently have neither a short-press nor a long-press action. Other pending avatar changes concern the group settings header, not message authors.
- The existing Bot profile route `apps/mobile/app/bot/[slug]/index.tsx` can be opened from a Group Channel. Its current send-message action assumes returning to the previous page reaches the DM; this assumption must be corrected when the source is a group. The existing sheet uses platform-native form-sheet presentation, with different height choices on iOS and Android.
- Human authors currently lack the same message-avatar entry and a reusable Human profile route. Their identity, avatar entry and minimal drawer are part of the accepted scope, not optional Bot-only follow-ups.

## Confirmed final clarification

Opening and dismissing a Bot profile preserves the source conversation. Explicitly choosing its existing “Send message” action navigates to that Bot's DM, even when the drawer was opened from a group. The Human confirmed this distinction in the final review.

## Acceptance scenarios

Both iOS and Android require native interaction evidence; source inspection and web previews alone do not establish completion.

1. In a Host Group Channel, long-press two distinct eligible member avatars. Both mentions retain their exact identities; repeated long press of the same member adds no duplicate. Test Humans, Bots and same-name members.
2. Insert a mention at a middle caret with existing text and attachments. Verify caret visibility with the real keyboard, spacing, multiline input and reachable send action. Editing the label removes the effective mention; stale targets retain the draft with an actionable refusal.
3. Short-press a Bot avatar to open the existing profile. Dismiss to the unchanged conversation and scroll position. Separately choose “Send message” to enter the correct DM. Verify that holding and releasing the avatar inserts a mention without opening the drawer or message menu.
4. Open a Human avatar drawer, including one's own. Display only known member facts and return without losing composed content. Verify accessible profile and mention actions without requiring the physical long-press gesture.
5. Reply to completed own/other text, image and file messages in a Host DM and group. Verify cancellable preview, replacement of the target, coexistence with multiple mentions and attachments, and the resulting quote on mobile and desktop. Pending, failed, streaming messages and notices have no reply action.
6. Activate a quote whose original is outside the loaded window, then an unavailable original. Verify successful location in the first case and a clear unavailable state without unrelated navigation in the second.
7. Switch conversations and restart the App with a draft. Restore text, mention identities and reply target only to their matching Host/conversation. An unreadable attachment requires reselection before incomplete sending can occur.
8. Fail a send, switch conversations, return and retry during the same App session. Preserve the original message identity, quote, mentions and attachments without duplicate delivery. Do not claim failed-message recovery after restart.
9. Exercise the touched controls at default, intermediate and maximum system text sizes in light/dark themes on both platforms. Check keyboard visibility, focus, scrolling, accessible labels and reachable actions against the mobile design contract.

## Delivery outline

When implementation starts, establish the issue trace and implement verifiable vertical slices:

1. Complete stable member identity and the avatar-to-composer mention path, including Human targets, persistence and stale-target feedback.
2. Complete message action to reply draft to send/retry to rendered quote and original-message navigation.
3. Connect avatar short press to Bot/Human drawers, correct explicit DM navigation, and verify gesture separation and draft preservation.

Each slice must retain existing Host ownership and authorization and have focused automated coverage plus native verification. Any changed Host API or Bot tool must ship its matching CLI path under the repository parity rules. Existing uncommitted work in this shared checkout must be preserved.

## Documentation placement

This proposal records the interview, not a new domain authority. Existing Actor mention vocabulary remains in `CONTEXT.md`; no new term has been resolved. Reversible UI choices do not warrant an ADR. Update the living design and architecture only when the final scope and any durable boundary decisions have been confirmed.
