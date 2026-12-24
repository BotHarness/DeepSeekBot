import { expect, it } from 'vitest';

import { host, invoke, ok } from './cli-host-admin-fixture.js';

it('reads and switches Routine management commands through the Host, with --confirm to turn on', async () => {
  const live = await host((method, args) => ok({ method, ...args }));
  expect((await invoke(['bot-routine-approval', 'ada'], live.url)).json).toEqual({
    method: 'routineManagementApproval',
    slug: 'ada',
  });
  expect((await invoke(['bot-routine-approval-set', 'ada', 'off'], live.url)).json).toEqual({
    method: 'routineManagementApprovalSet',
    slug: 'ada',
    enabled: false,
    confirm: false,
  });
  expect(
    (await invoke(['bot-routine-approval-set', 'ada', 'on', '--confirm'], live.url)).json,
  ).toMatchObject({ enabled: true, confirm: true });
  for (const argv of [
    ['bot-routine-approval-set', 'ada', 'on'],
    ['bot-routine-approval-set', 'ada', 'maybe'],
    ['bot-routine-approval-set', 'ada'],
    ['bot-routine-approval'],
  ])
    expect((await invoke(argv, live.url)).json.error.code).toBe('usage');
  expect(live.calls).toHaveLength(3);
});
