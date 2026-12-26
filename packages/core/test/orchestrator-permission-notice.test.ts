import { afterEach, describe, expect, it } from 'vitest';
import { orchestratorPermissionHost } from './support/orchestrator-permission.js';

const NOTICE = /权限模式被单独改动过/u;

let host: Awaited<ReturnType<typeof orchestratorPermissionHost>>;
afterEach(() => host.close());

describe('Orchestrator permission notice', () => {
  it('tells the owner once per Session and logs every restore', async () => {
    host = await orchestratorPermissionHost(['ada', 'bea']);
    host.admit('ada');
    host.admit('bea');
    for (let index = 0; index < 4; index++) {
      host.changeMode('ada');
      expect(host.admit('ada')).toBeUndefined();
      expect(host.permission('ada')).toEqual(host.setting());
    }
    expect(host.notices).toMatchObject([{ sessionId: 'ada', body: expect.stringMatching(NOTICE) }]);
    expect(host.warnings).toHaveLength(4);
    host.changeMode('bea');
    host.admit('bea');
    expect(host.notices.map(({ sessionId }) => sessionId)).toEqual(['ada', 'bea']);
  });

  it('tries again after the notice could not be saved', async () => {
    host = await orchestratorPermissionHost(['ada']);
    host.admit('ada');
    host.changeMode('ada');
    host.admit('ada');
    await host.notices[0]!.settle(false);
    host.changeMode('ada');
    host.admit('ada');
    await host.notices[1]!.settle(true);
    host.changeMode('ada');
    host.admit('ada');
    expect(host.notices).toHaveLength(2);
  });

  it('does not blame a change on somebody when the owner turned the switch on and off', async () => {
    host = await orchestratorPermissionHost(['ada']);
    host.admit('ada');
    host.flipSetting();
    host.admit('ada');
    host.flipSetting();
    host.admit('ada');
    expect(host.permission('ada')).toEqual(host.setting());
    expect(host.notices).toEqual([]);
    expect(host.warnings).toEqual([]);
  });
});
