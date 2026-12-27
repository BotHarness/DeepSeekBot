import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const patch = readFileSync(
  new URL('../../../patches/react-native@0.88.1.patch', import.meta.url),
  'utf8',
);
const added = (file: string) =>
  (patch.split('diff --git ').find((section) => section.startsWith(`a/${file} `)) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1))
    .join('\n');

const inputs = 'Libraries/Text/TextInput';
const keep =
  'RCTKeepUndoRangesValid(self, self.attributedText.string ?: @"", attributedText.string);';

it('gives undo a step for text the app sets while an undo group is open (#6443)', () => {
  const header = added(`${inputs}/RCTBackedTextInputViewProtocol.h`);
  const guard = header.slice(header.indexOf('if ('), header.indexOf('return;'));
  expect(guard).toContain('undoManager.groupingLevel == 0');
  expect(guard).toContain('undoManager.isUndoing || undoManager.isRedoing');
  expect(guard).toContain('[current isEqualToString:next ?: @""]');
  expect(header).toContain('[input replaceRange:all withText:next ?: @""];');
});

it('covers every place that sets the text of an iOS input', () => {
  expect(added(`${inputs}/Multiline/RCTUITextView.mm`)).toContain(keep);
  const single = added(`${inputs}/Singleline/RCTUITextField.mm`);
  expect(single).toContain(keep);
  expect(single.indexOf(keep)).toBeLessThan(
    single.indexOf('[super setAttributedText:attributedText];'),
  );
});

it('does not hand an input with undo steps to another screen', () => {
  expect(
    added('React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm'),
  ).toMatch(/\+ \(BOOL\)shouldBeRecycled\n\{\n {2}return NO;\n\}/);
});
