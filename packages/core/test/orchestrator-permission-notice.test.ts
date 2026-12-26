import { afterEach, describe, expect, it } from 'vitest';
import { orchestratorPermissionHost } from './support/orchestrator-permission.js';

const NOTICE = /权限模式被单独改动过/u;

let host: Awaited<ReturnType<typeof orchestratorPermissionHost>>;
afterEach(() => host.close());

const told = () => host.notices.map(({ sessionId, channelId }) => [sessionId, channelId]);

describe('Orchestrator permission notice', () => {
  it('tells the owner once per Session and logs every restore', async () => {
    host = await orchestratorPermissionHost({ 'chat-1': 'ada', 'chat-2': 'ada' });
    await host.admit('chat-1');
    await host.admit('chat-2');
    for (let index = 0; index < 4; index++) {
      host.changeMode('chat-1');
      expect(await host.admit('chat-1')).toBeUndefined();
      expect(host.permission('chat-1')).toEqual(host.setting());
    }
    expect(told()).toEqual([['chat-1', 'dm-ada']]);
    expect(host.notices[0]!.body).toMatch(NOTICE);
    expect(host.warnings).toHaveLength(4);
    host.changeMode('chat-2');
    await host.admit('chat-2');
    expect(told()).toEqual([
      ['chat-1', 'dm-ada'],
      ['chat-2', 'dm-ada'],
    ]);
  });

  it('sends a notice that could not be saved again on the next admission', async () => {
    host = await orchestratorPermissionHost({ chat: 'ada' });
    await host.admit('chat');
    host.changeMode('chat');
    await host.admit('chat');
    await host.notices[0]!.settle(false);
    await host.admit('chat');
    await host.notices[1]!.settle(true);
    await host.admit('chat');
    expect(host.notices).toHaveLength(2);
    expect(host.warnings).toHaveLength(1);
  });

  it('admits the Session when the DM cannot be opened and tells the owner later', async () => {
    host = await orchestratorPermissionHost({ chat: 'ada' });
    await host.admit('chat');
    host.changeMode('chat');
    host.failDms(true);
    expect(await host.admit('chat')).toBeUndefined();
    expect(host.permission('chat')).toEqual(host.setting());
    expect(told()).toEqual([]);
    host.failDms(false);
    await host.admit('chat');
    expect(told()).toEqual([['chat', 'dm-ada']]);
  });

  it('does not blame a change on somebody when the owner turned the switch on and off', async () => {
    host = await orchestratorPermissionHost({ chat: 'ada' });
    await host.admit('chat');
    host.flipSetting();
    await host.admit('chat');
    host.flipSetting();
    await host.admit('chat');
    expect(host.permission('chat')).toEqual(host.setting());
    expect(told()).toEqual([]);
    expect(host.warnings).toEqual([]);
  });
});
