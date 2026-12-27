import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const patch = readFileSync(
  new URL('../../../patches/react-native@0.88.1.patch', import.meta.url),
  'utf8',
);
const patched = (file: string) =>
  (patch.split('diff --git ').find((section) => section.startsWith(`a/${file} `)) ?? '')
    .split('\n')
    .filter((line) => /^[ +](?!\+\+ )/.test(line))
    .map((line) => line.slice(1))
    .join('\n');

const inputs = 'Libraries/Text/TextInput';
const keep =
  'RCTKeepUndoRangesValid(self, self.attributedText.string ?: @"", attributedText.string);';

it('gives undo a step for text the app sets while an undo group is open (#6443)', () => {
  const source = patched(`${inputs}/Multiline/RCTUITextView.mm`);
  const body = source.slice(source.indexOf('void RCTKeepUndoRangesValid('));
  const guard = body.slice(body.indexOf('if ('), body.indexOf('return;'));
  expect(guard).toContain('undoManager.groupingLevel == 0');
  expect(guard).toContain('undoManager.isUndoing || undoManager.isRedoing');
  expect(guard).toContain('[current isEqualToString:next ?: @""]');
  expect(body).toContain('[input replaceRange:all withText:next ?: @""];');
});

it('closes only the undo group UIKit opened in this run loop turn', () => {
  const source = patched(`${inputs}/Multiline/RCTUITextView.mm`);
  expect(source).toMatch(
    /if \(undoManager\.groupingLevel == 1 && objc_getAssociatedObject\(undoManager, &RCTEventUndoGroupKey\)\) \{\n {4}\[undoManager endUndoGrouping\];\n {4}return;/,
  );
  expect(source).toContain('order:NSUndoCloseGroupingRunLoopOrdering + 1');
});

it('covers every place that sets the text of an iOS input', () => {
  for (const file of ['Multiline/RCTUITextView.mm', 'Singleline/RCTUITextField.mm'])
    expect(patched(`${inputs}/${file}`)).toContain(
      `{\n  ${keep}\n  [super setAttributedText:attributedText];`,
    );
});

it('does not hand an input with undo steps to another screen', () => {
  expect(
    patched('React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm'),
  ).toMatch(/\+ \(BOOL\)shouldBeRecycled\n\{\n {2}return NO;\n\}/);
});

it('does not set the same text again because only the event emitter mark differs', () => {
  const source = patched(
    'React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm',
  );
  for (const text of ['incoming', 'current'])
    expect(source).toContain(
      `[${text} removeAttribute:RCTAttributedStringEventEmitterKey range:NSMakeRange(0, ${text}.length)];`,
    );
  expect(source).toMatch(/RCTIsAttributedStringEffectivelySame\(\n\s+incoming, current,/);
});
