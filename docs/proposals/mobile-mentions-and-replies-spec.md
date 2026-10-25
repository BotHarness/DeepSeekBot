# Mobile member mentions, replies and avatar profile drawers

## Problem Statement

Mobile users find it cumbersome to mention members while writing in a Group Channel. The message action sheet also lacks the reply capability available on desktop, making it difficult to anchor a response to an earlier message. Message avatars do not provide a convenient way to inspect a member's profile. Existing text-only draft recovery can restore an apparent @name without its effective Actor mention identity.

## Solution

In Host-connected mobile conversations, tap a message avatar to open its member profile drawer. In a Group Channel, long-press an eligible member avatar to insert a real Actor mention at the composer caret. Repeated long presses can mention several members without a picker or duplicate targets.

Add Reply to the message action sheet in both DMs and Group Channels. Match desktop behavior: show a cancellable original-message preview, send the reply relationship alongside text, explicit mentions and attachments, render the resulting quote, and allow navigation to the original. Reply does not automatically mention the author.

Retain composed content through profile navigation, reply selection and cancellation. Restore text, mention identities and reply target per Host and conversation after navigation or restart. Preserve failed-message retry across conversation navigation during the running App session.

## User Stories

1. As a mobile Human, I want to long-press a group member's avatar to mention them, so that I can address them without typing their name.
2. As a mobile Human, I want to mention eligible Bots and Humans, including myself under existing membership rules, so that the gesture works consistently for supported members.
3. As a mobile Human, I want consecutive long presses to mention several members, so that I can address a group without reopening a picker.
4. As a mobile Human, I want an already-selected identity to be deduplicated, so that repeated gestures do not clutter my draft.
5. As a mobile Human, I want a mention inserted at my caret with a following space, so that I can continue writing naturally.
6. As a mobile Human, I want a mention appended when no valid caret exists, so that the gesture still has a predictable result.
7. As a mobile Human, I want the input focused and keyboard opened after mentioning, so that I can immediately continue composing.
8. As a mobile Human, I want existing text and attachments retained when mentioning, so that I do not lose work.
9. As a mobile Human, I want same-name members distinguished by stable identity, so that my message addresses the intended member.
10. As a mobile Human, I want renaming to preserve a mention's target, so that names do not silently redirect a message.
11. As a mobile Human, I want editing a mention label to turn it into ordinary text, so that manually changing a name cannot silently select another member.
12. As a mobile Human, I want stale mention targets identified before sending, so that I can fix the draft without losing it.
13. As a mobile Human, I want to retain the typed-@ member picker, so that I can mention someone without locating their avatar in history.
14. As a screen-reader user, I want accessible mention and profile actions, so that I do not depend on a physical long-press gesture.
15. As a mobile Human, I want tapping a Bot avatar to show its existing complete profile drawer, so that I can inspect its information and actions.
16. As a mobile Human, I want the profile to open without switching conversations, so that inspecting a group member does not interrupt my group discussion.
17. As a mobile Human, I want closing the drawer to restore my conversation position and composed content, so that I can resume where I left off.
18. As a mobile Human, I want explicitly choosing Send message in a Bot profile to open that Bot's DM, so that the action works even when I came from a group.
19. As a mobile Human, I want tapping a Human avatar to show available avatar, name and group identity, so that I can inspect the speaker without fabricated profile facts.
20. As a mobile Human, I want my own avatar to follow the same profile presentation rule, so that the behavior is consistent.
21. As a mobile Human, I want avatar long press, avatar tap and message-content long press to be distinct, so that mentioning does not also open a drawer or message menu.
22. As a mobile Human, I want Reply in the action sheet for completed ordinary messages, so that I can respond to a specific message in DMs and groups.
23. As a mobile Human, I want to reply to my own and others' text, image and file messages, so that a follow-up can refer to any supported ordinary message.
24. As a mobile Human, I want pending, failed, streaming messages and system notices excluded from reply targets, so that I only reply to eligible completed messages.
25. As a mobile Human, I want the composer to identify the original author and message, so that I can verify my reply target before sending.
26. As a mobile Human, I want replacing or cancelling the reply target to retain text, mentions and attachments, so that changing context does not discard my work.
27. As a mobile Human, I want to combine a reply with multiple explicit mentions and attachments, so that I can compose a complete response.
28. As a mobile Human, I want replying not to add an automatic author mention, so that I control whom I explicitly address.
29. As a mobile Human, I want sent replies to show their original-message relationship on mobile and desktop, so that participants can follow the conversation across clients.
30. As a mobile Human, I want tapping a quote to load and locate an older original, so that I do not have to search history manually.
31. As a mobile Human, I want an unavailable original clearly identified without unrelated navigation, so that missing or inaccessible history does not disorient me.
32. As a mobile Human, I want text, effective mentions and reply target restored after switching conversations or restarting, so that recovered drafts preserve their meaning.
33. As a mobile Human, I want drafts isolated by Host and conversation, so that content and member identities cannot leak into another conversation.
34. As a mobile Human, I want unreadable restored attachments flagged for reselection, so that an incomplete message is not silently sent.
35. As a mobile Human, I want a failed message retryable after switching away and back during the same App session, so that navigation does not discard a pending recovery action.
36. As a mobile Human, I want retry to retain the original message identity, reply target, mentions and attachments, so that it does not change meaning or create duplicate delivery.
37. As an iOS or Android user, I want the same feature behavior through each platform's existing native drawer presentation, so that interaction remains familiar.
38. As a mobile Human using large system text or a real keyboard, I want visible input and reachable controls, so that I can complete these actions without reducing text size or dismissing essential UI.

## Implementation Decisions

- Reuse the application-defined Actor mention and Channel message authorities. PersonaBot and Human identities, never display names, identify mention targets. Existing authorization and membership rules remain authoritative; an avatar or quote grants no additional access.
- The mobile mention model currently supports Bot identity tokens only. Complete the Human identity projection, member candidate, avatar entry and mention serialization paths needed for the accepted scope. Do not ship name-only Human mentions or silently reduce the feature to Bots.
- Reuse the existing composer mention editing and insertion logic. Add the avatar gesture as another entry point, preserve caret and attachments, deduplicate valid targets, and invalidate identity when an edit changes a token label. Resolve stale targets through the owning Host checks and preserve the draft on refusal.
- Add reply selection to the existing message action surface and carry original-message identity through the mobile conversation projection, composer draft, send request, outgoing retry item and received-message rendering. Reuse desktop reply contracts and canonical persistence; copying quote text alone is not a reply.
- Reply applies to completed ordinary messages authored by oneself or others, including image and file messages. Exclude pending, failed, streaming messages and system notices. Explicit mentions and attachments remain independent from the reply relationship.
- Selecting a new reply target replaces only that target. Cancelling it removes only the relationship. Sent quotes display author and message preview and support original-message location, including history outside the loaded window. Deleted or inaccessible originals show an unavailable state without unrelated navigation.
- Extend the existing device-local, Host-and-conversation-scoped draft store to retain effective mention identities and reply target alongside text. Preserve enough attachment recovery information to require explicit reselection when a file cannot be read. Do not silently send a draft with missing attachments. Migrate older text-only drafts without inferring identities from typed names.
- Retain failed outgoing messages across screen subscription changes for the running App session through the existing conversation ownership model. Retry reuses the original message identity and payload, including reply, mentions and attachment references. This is not a new durable outbound queue.
- Avatar tap opens the existing Bot profile route and its complete actions when the author is a Bot. Opening or dismissing it does not switch the active conversation. Correct the existing Send message navigation assumption so an explicit action from a group profile enters the selected Bot DM.
- Human avatars open a minimal member drawer displaying available avatar, name and group identity, including oneself. Reuse the shared drawer presentation; do not reuse Bot-only capabilities for Humans or invent missing identity/profile information.
- Use the existing DM header chip's native sheet presentation on each platform, including the existing page treatment. Identical iOS and Android animation or height is not required. Preserve source conversation position and composer state through presentation and dismissal.
- Avatar tap, avatar long press and message-content long press are mutually exclusive actions. A completed long press must not trigger tap on release. Provide accessible actions and retain the typed-@ path.
- The feature covers Host-connected conversations, including remote computer Hosts. Avatar mention is a Group Channel interaction; replies work in Host DMs and groups. Cloud conversations remain excluded.
- Implement narrow, verifiable vertical slices: stable member identity through avatar mention and draft recovery; reply selection through sending, retry and quote navigation; profile drawers with gesture separation and explicit DM navigation. Validate each slice before expanding the next.
- Preserve existing Host ownership and the API Gateway boundary. Any changed Host method, route or Bot tool requires its matching CLI operation, coded refusals, documentation and a real Host run under project CLI parity rules.

## Testing Decisions

- The primary acceptance seam is the user-visible native conversation connected to a real isolated Host. Drive accessible controls and assert canonical sent-message results and cross-client rendering, not private component state or implementation structure. This follows the native acceptance plan already reviewed and confirmed by the Human.
- Reuse existing mobile conversation live tests and conversation action tests for sending, canonical reply association, explicit mention identity and retry. Reuse draft-store tests for Host/conversation isolation and recovery; mention-draft tests for insertion, identity retention, edits and deduplication; native message-sheet, profile-sheet and conversation-navigation tests for actions and routing. Add lower-level cases only for behavior that cannot be reliably exercised at the higher seam.
- Cover two same-name members, Human and Bot targets, repeat selection, insertion at a middle caret, absent caret, renamed members, label editing and membership becoming invalid. Assert identities in accepted messages, not merely visible @ text.
- Cover replies to own/other completed text, image and file messages in DMs and groups. Verify excluded targets, preview cancellation/replacement, coexistence with mentions and attachments, cross-client quote rendering, older-original loading and unavailable-original behavior.
- Cover navigation and restart recovery of text, effective mentions and reply target. Test separate Hosts with similarly identified conversations and unreadable restored attachments. Ensure older text-only drafts do not become trusted mentions through name matching.
- Fail a send, navigate away, return and retry during the same running App session. Assert original message identity, relationship and payload retention and absence of duplicate canonical delivery. Do not claim restart recovery of failed outgoing items.
- On iOS and Android, verify short tap opens the correct Bot or Human drawer, dismissal preserves source scroll and draft, explicit Send message opens the Bot DM, and holding/releasing an avatar performs only mention. Verify accessible alternatives.
- Follow the shared device QA reservation workflow. Use real keyboards and default/intermediate/maximum system text sizes in light and dark themes, checking focus, multiline growth, visible caret, scrolling and reachable actions. Native evidence is required; web previews and static source tests are insufficient.
- Use the existing behavioral verification feature map and update touched journeys. No native runtime verification has occurred during specification authoring; implementation must produce that evidence.

## Out of Scope

- Cloud conversation mention, reply and profile parity.
- New Human-to-Human private messaging, friendship relationships or a social directory.
- Automatic author mentions when replying, a multi-select member dialog, new @all semantics or additional notification policy.
- New thread/subconversation creation as part of replying.
- Durable failed-message recovery after App process restart or a new persistent outbound queue.
- Identical drawer animation or dimensions across iOS and Android, unrelated avatar redesigns or group-avatar editing.
- Broader Host authority, membership or access changes.

## Further Notes

The Human confirmed the complete design after Q1–Q14, including the final navigation distinction: dismiss a Bot profile to return to the group; explicitly choose Send message to enter its DM. This specification is ready for implementation and requires no further product interview.

The design was checked against current mobile and desktop source. Existing desktop functionality does not mean the mobile change is only a menu entry: mobile identity projection, reply metadata, draft retention, failed-item lifetime and Human profile entry all need end-to-end completion.

Record implementation claims through the project's issue trace before coding. Keep delivery evidence and status in this issue, preserve unrelated work in shared checkouts, add the required bilingual change fragment, and integrate resulting contract or boundary changes into the living design/architecture. Reversible gesture choices alone do not require a new ADR; existing domain vocabulary remains authoritative.
