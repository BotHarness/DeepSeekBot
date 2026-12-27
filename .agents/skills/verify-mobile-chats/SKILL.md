---
name: verify-mobile-chats
description: Check phone chat logic (large uploads, quick taps and search in Chats, opening a short chat, shared photo reads, keyboard events that move a list, the order of Chats at launch, a short chat with the keyboard open, undo in a text input, sheets that open while another one closes) with TLA+ and random operations. Use when a change touches encrypted-gateway-parts.ts or the part handling in encrypted-gateway.ts and encrypted-carrier.ts, claimChatsTap, tab-native-header.tsx, follow-latest.ts, short-chat.ts, media-cache.ts, resource-image.tsx, the react-native-keyboard-controller patch, the text input part of the react-native patch, the RNSScreenStack part of the react-native-screens patch, saved list state in client-roster.ts, or verification/upload-parts, chats-screen, chat-opening, media-reads, keyboard-scroll, chat-order, short-chat, text-undo or sheet-open.
---

# Verify phone chats

Nine small TLA+ models check every order of steps. Nine random tests drive the real code with random steps, so they also catch code that no longer matches its model.

| Model | Rules | Random test |
| --- | --- | --- |
| `upload-parts` ([#6314](https://github.com/BotHarness/DeepSeekBot/issues/6314)) | A finished file is whole. One part waits at a time. An answer closes the upload. Other requests and a cancel get through while the Host does not read. | `packages/core/test/encrypted-upload-monkey.property.test.ts` |
| `chats-screen` ([#6326](https://github.com/BotHarness/DeepSeekBot/issues/6326), [#6431](https://github.com/BotHarness/DeepSeekBot/issues/6431)) | Quick taps open one chat. A filtered list always has its search field. Back shows all chats. | `apps/mobile/test/chats-screen-monkey.property.test.tsx` |
| `chat-opening` ([#6325](https://github.com/BotHarness/DeepSeekBot/issues/6325)) | A chat shorter than the screen draws all of its rows. | `apps/mobile/test/chat-opening-monkey.property.test.ts` |
| `media-reads` ([#6383](https://github.com/BotHarness/DeepSeekBot/issues/6383), [#6439](https://github.com/BotHarness/DeepSeekBot/issues/6439)) | Closing one screen does not fail a photo on another. One file is written once at a time. A deleted photo does not come back. Originals do not stay in memory. | `apps/mobile/test/image-memory-monkey.property.test.tsx`, `apps/mobile/test/media-purge-monkey.property.test.ts` |
| `keyboard-scroll` ([#6436](https://github.com/BotHarness/DeepSeekBot/issues/6436)) | A keyboard event does not move a list that no keyboard covered. A closed keyboard leaves no empty space. | `apps/mobile/test/keyboard-scroll-monkey.property.test.tsx` |
| `chat-order` ([#6438](https://github.com/BotHarness/DeepSeekBot/issues/6438)) | Chats start in the order, pins and sections that the last visit ended with. | `apps/mobile/test/chat-order-monkey.property.test.ts` |
| `short-chat` ([#6437](https://github.com/BotHarness/DeepSeekBot/issues/6437)) | A chat shorter than the screen does not stay behind an open keyboard, and its first row stays reachable. | `apps/mobile/test/short-chat-monkey.property.test.ts` |
| `text-undo` ([#6443](https://github.com/BotHarness/DeepSeekBot/issues/6443)) | Undo in an iOS text input never uses a range outside the text, and never shows text from another screen. Typed text that React Native sends back does not remove undo steps. | `apps/mobile/modules/hardware-send/ios/Tests/TextInputUndoTests.m`, on a Simulator only |
| `sheet-open` ([#6446](https://github.com/BotHarness/DeepSeekBot/issues/6446)) | An iOS page asked for while a sheet closes still opens, and later sheets open too. | None in the repository. `apps/mobile/test/sheet-native-dismiss-patch.test.ts` checks the patch only |

## When to run it

Run the row that your diff touches:

```bash
node scripts/verify-tla.mjs upload-parts chats-screen chat-opening media-reads keyboard-scroll chat-order short-chat text-undo sheet-open
pnpm exec vitest run monkey.property
```

In each model folder, the `.cfg` without `Broken` in its name is the real code, and every rule must hold. Each `*Broken*.cfg` turns one guard off, and its `\* expect:` line names the rule that must break.

## Reading a failure

TLC prints the steps that lead to the bad state. A random test prints the shortest failing list of steps, its seed and its path. Then decide:

- **A real bug**: the code allows that order. Fix the code, and do not weaken the rule.
- **A modeling error**: the model allows a step the code does not. Fix the model.

The comment at the top of each `.tla` file maps its steps to the code. Update it with the code.

## Not covered

- `chats-screen` assumes that `chatsTapWindowMs` is longer than the slide into a chat. A slower slide needs a device check.
- `chat-opening` leaves out a person who drags the list, because the drag is itself a scroll.
- `media-reads` does not measure memory. The 128 MB limit of the iPhone image cache is set in `native-image-memory.ts` and needs a device check.
- `keyboard-scroll` leaves out a list shorter than the screen that is scrolled while the keyboard is open. React Native cannot scroll back to the rest position below a header, so that case needs a device check.
- `chat-order` leaves out an app killed before its last write ends. The next launch then starts in an older order.
- `short-chat` leaves out Android, whose list is upside down, and rows that go away while the list is scrolled.
- `text-undo` leaves out an app that changes the text while undo or redo runs, and several edits in one run loop turn (#6447). Its random test needs a Mac: run the `HardwareSend-Unit-Tests` scheme with `-only-testing:HardwareSend-Unit-Tests/TextInputUndoTests`, as the `mobile-native-ios` job in `verify.yml` does for its own tests. On Linux only `text-input-undo-patch.test.ts` checks the patch.
- `sheet-open` leaves out two sheets on top of each other, sheets of other libraries, a presentation that UIKit refuses, and a closing sheet without a transition coordinator, where the page asked for at that moment does not open. After a change, open pages on a Simulator while the Environment sheet closes, and check that the next sheet opens.
- How the native list, search bar and image view behave. The random tests replace them with small stand-ins.
