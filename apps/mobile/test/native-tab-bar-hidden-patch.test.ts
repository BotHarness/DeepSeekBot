import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const patch = readFileSync(
  new URL('../../../patches/react-native-screens@4.30.1.patch', import.meta.url),
  'utf8',
);
const added = (file: string) =>
  (patch.split('diff --git ').find((section) => section.startsWith(`a/${file} `)) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .join('\n');

it('re-applies a hidden iOS tab bar when the tabs reappear after a page pushed over them pops', () => {
  const controller = added('ios/tabs/host/RNSTabBarController.mm');
  expect(controller).toContain('- (void)viewWillAppear:(BOOL)animated');
  expect(controller).toContain('- (void)viewDidAppear:(BOOL)animated');
  expect(controller).toContain('const BOOL hidden = host.tabBarHidden;');
  expect(controller).toContain('[self setTabBarHidden:hidden animated:NO];');
  expect(controller).toContain('self.tabBar.hidden = hidden;');
});
