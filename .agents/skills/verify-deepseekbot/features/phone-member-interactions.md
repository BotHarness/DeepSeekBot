# Phone member mentions, replies and profiles

## Sub-features

- Host Group Channel avatar long press: stable Human/Bot mentions, multiple targets, deduplication, caret placement, editable labels and stale-target refusal.
- Host DM and Group Channel message Reply: composer preview/cancel/replace, explicit mentions and attachments, canonical reply identity, quote navigation and unavailable originals.
- Message avatar tap: existing Bot profile or minimal Human member profile; dismissal preserves the source conversation and explicit Send message enters the Bot DM.
- Draft recovery per Host/conversation and same-process failed-message retry, including unreadable attachment feedback.

## How to get to it (user POV)

Pair an isolated QA Host. Open a group containing two Bots and its Human. Long-press a member avatar, repeat with another, then tap an avatar to inspect its profile. Long-press completed message content and choose Reply. The same Reply entry is available in the Human–Bot DM.

## Driving it with verify-app

This is a native Expo journey. Reserve the shared lane through [device QA](../../../../docs/agents/device-qa.md) before starting Metro, a Host or a device. The assigned iOS runner uses the existing native driver; the Android runner follows `scripts/android-qa.ps1`. Web screenshots do not qualify this feature.

1. Seed an isolated group with two same-name Bots, the local Human and completed text/image/file messages. Record canonical member identities. No model is needed for deterministic seeded messages.
2. Long-press the first and second avatars; repeat the first. Assert the composer has exactly two effective mentions, correct identity offsets, retained text/attachments and a visible caret with the real keyboard. Send and read the canonical Channel message to verify identities. Modify a label and confirm it becomes ordinary text. Remove a target before send and confirm the editable draft survives the refusal.
3. Tap a Bot avatar and inspect its profile. Dismiss and verify unchanged scroll and draft. Reopen and choose Send message; verify the correct DM. Tap the Human avatar and inspect known name/group information. Long-press-and-release must never open a profile or message menu. Exercise the accessible mention action too.
4. Reply to own/other text, image and file messages. Use `composer-reply-preview` and `composer-cancel-reply`, replace the target, add multiple mentions and an attachment, then send. Canonical `replyTo` and mentions must agree with mobile and desktop presentation. Pending/failed/streaming messages and notices must not offer Reply.
5. Tap `message-reply-quote` for an original outside the loaded window. Verify location, then verify the unavailable-original state after content becomes inaccessible. No unrelated navigation is allowed.
6. Switch conversations and restart with a draft; verify Host/conversation isolation, identity-bearing mentions and reply recovery. A pasted image whose recovery reference is unavailable must remain named and require reselection rather than erase the draft or silently send without it.
7. Refuse a send, leave and return during the same App session, then retry. Verify the same message ID, reply and mention identities, and exactly one canonical delivery. Failed-message recovery after process restart is not part of this feature.
8. Run the changed controls at default/intermediate/maximum system text sizes in light/dark themes on both platforms. Save cropped screenshots, accessible trees, visible outcomes and redacted canonical facts.

## Gotchas

- Runtime status: implementation is not native-qualified until the designated runners record these results. Static and component tests do not prove native sheet presentation, gesture arbitration or keyboard visibility.
- Cloud conversations are outside scope. Existing Human identity and Channel membership remain authoritative; do not synthesize identities from names.
- The two platforms reuse their existing sheet presentation; matching behavior does not require identical heights or animation.
