import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { spawnSync } from 'node:child_process';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

import { SecretCommandRefusal } from '../src/credentials/secret-command.js';
import {
  SECRET_MCP_KEEP,
  SECRET_MCP_LAUNCHER,
  SecretMcpServers,
  secretMcpDenial,
  secretMcpEnv,
  secretMcpPlan,
} from '../src/credentials/secret-mcp.js';
import { ACTIVE_FIBER_STATE } from '../src/kernel/cordis-fiber-state.js';

const env = [{ name: 'GITHUB_TOKEN', value: '{{token}}' }];

const plan = {
  botSlug: 'bot',
  ownerSlug: 'bot',
  serverName: 'probe',
  account: 'demo',
  argv: ['node', 'fixture.mjs'],
  cwd: process.cwd(),
};

function mcpHost(tools: object) {
  let active = false;
  const dispose = vi.fn(async () => {
    await setImmediate();
    active = false;
  });
  const ctx = {
    get: (name: string) => (name === 'tools' ? tools : undefined),
    plugin: () => {
      if (active) throw new Error('server name is still reserved');
      active = true;
      return { state: ACTIVE_FIBER_STATE, await: async () => undefined, dispose };
    },
  } as unknown as Context;
  return { ctx, dispose };
}

describe('Host-started MCP server with Owner secrets', () => {
  it('refuses unsupported registries before launching the server', async () => {
    const servers = new SecretMcpServers();
    const { ctx } = mcpHost({});
    const launch = vi.spyOn(ctx, 'plugin');
    await expect(servers.start(ctx, {} as Agent, plan, {}, [])).rejects.toThrow(
      'Native Tool Registry is unavailable',
    );
    expect(launch).not.toHaveBeenCalled();
  });

  it.each(['getAll', 'schemas'])('lists only this Agent and server via %s', async (method) => {
    const servers = new SecretMcpServers();
    const agent = { session: { id: 'owned' } } as Agent;
    const other = { session: { id: 'other' } } as Agent;
    const tools = {
      [method](scope: Agent) {
        expect(this).toBe(tools);
        return scope === agent
          ? [{ name: 'mcp__probe__ping' }, { name: 'mcp__probe2__ping' }, { name: 'bash' }]
          : [{ name: 'mcp__probe__foreign' }];
      },
    };
    const { ctx, dispose } = mcpHost(tools);
    const running = await servers.start(ctx, agent, plan, {}, []);
    expect(running.tools).toEqual(['mcp__probe__ping']);
    expect(servers.list(other)).toEqual([]);
    expect(await servers.stop(other, plan.serverName)).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    await servers.close();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('releases a started server on registry failure before retrying on the same Agent', async () => {
    const servers = new SecretMcpServers();
    const agent = { session: { id: 'owned' } } as Agent;
    const getAll = vi
      .fn(() => [{ name: 'mcp__probe__ping' }])
      .mockImplementationOnce(() => {
        throw new Error('registry unavailable');
      });
    const schemas = vi.fn(() => []);
    const { ctx, dispose } = mcpHost({ getAll, schemas });
    const start = () => servers.start(ctx, agent, plan, {}, []);
    await expect(start()).rejects.toThrow('registry unavailable');
    expect(schemas).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
    expect(servers.list(agent)).toEqual([]);
    expect((await start()).tools).toEqual(['mcp__probe__ping']);
    await servers.close();
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('accepts a launcher with arguments and keeps the secret out of them', () => {
    expect(
      secretMcpPlan({
        server_name: 'github',
        program: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env,
      }),
    ).toEqual({
      serverName: 'github',
      command: ['npx', '-y', '@modelcontextprotocol/server-github'],
      names: ['GITHUB_TOKEN'],
    });
    for (const input of [
      { server_name: 'git hub', program: 'npx', args: [], env },
      { server_name: 'github', program: '/usr/bin/npx', args: [], env },
      { server_name: 'github', program: 'sh', args: ['-c', 'npx server'], env },
      { server_name: 'github', program: 'npx', args: ['--token', '{{token}}'], env },
      { server_name: 'github', program: 'npx', args: [], env: [{ name: 'PATH', value: '{{t}}' }] },
      { server_name: 'github', program: 'npx', args: [], env: [{ name: 'TOKEN', value: 'plain' }] },
      { server_name: 'Composio', program: 'npx', args: [], env },
    ])
      expect(() => secretMcpPlan(input), JSON.stringify(input)).toThrow(SecretCommandRefusal);
  });

  it('names the reason before any approval is asked for', () => {
    expect(
      secretMcpDenial({ server_name: 'github', program: 'node', args: ['server.mjs'], env }),
    ).toBeUndefined();
    expect(
      secretMcpDenial({ server_name: 'github', program: 'bash', args: ['-c', 'x'], env }),
    ).toContain('shell');
    expect(secretMcpDenial({ server_name: 'github', program: 'npx', args: 'x', env })).toBe(
      'secret_mcp_connect arguments are invalid',
    );
  });

  it('gives the server a clean environment with caches under the temp area', () => {
    const result = secretMcpEnv({
      PATH: '/usr/bin',
      HOME: '/home/owner',
      DEEPSEEK_API_KEY: 'SYNTHETIC-host-key',
    });
    expect(result['PATH']).toBe('/usr/bin');
    expect(result['DEEPSEEK_API_KEY']).toBeUndefined();
    expect(result['npm_config_cache']).toContain('botharness-mcp-cache');
    expect(result['UV_CACHE_DIR']).toContain('botharness-mcp-cache');
  });

  it('reports nothing connected and masks nothing for an Agent without servers', async () => {
    const servers = new SecretMcpServers();
    const agent = { session: { id: 'owned' } } as Agent;
    expect(servers.list(agent)).toEqual([]);
    expect(servers.has(agent, 'github')).toBe(false);
    expect(servers.mask(agent, 'mcp__github__search', 'SYNTHETIC-value')).toBe('SYNTHETIC-value');
    expect(await servers.stop(agent, 'github')).toBe(false);
    await servers.close();
  });

  it('starts the server with only the named variables, whatever the launcher itself inherited', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        SECRET_MCP_LAUNCHER,
        '--',
        process.execPath,
        '-e',
        'process.stdout.write(Object.keys(process.env).sort().join(","))',
      ],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'],
          DEMO_TOKEN: 'SYNTHETIC-demo-token',
          AMBIENT_HOST_SETTING: 'ambient',
          ELECTRON_RUN_AS_NODE: '1',
          [SECRET_MCP_KEEP]: 'PATH,DEMO_TOKEN',
        },
        shell: false,
        windowsHide: true,
      },
    );
    expect(result.status).toBe(0);
    const names = result.stdout.split(',');
    expect(names).toContain('DEMO_TOKEN');
    expect(names).toContain('PATH');
    expect(names).not.toContain('AMBIENT_HOST_SETTING');
    expect(names).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(names).not.toContain(SECRET_MCP_KEEP);
  });

  it('reports a launcher spawn error on stderr and keeps stdio free for MCP', () => {
    const program = 'bh-no-such-mcp-program-5614';
    const result = spawnSync(process.execPath, ['-e', SECRET_MCP_LAUNCHER, '--', program], {
      encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot },
      shell: false,
      windowsHide: true,
    });
    expect(result.status).toBe(127);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(
      'private-input ' +
        JSON.stringify({
          phase: 'execution-spawn-failed',
          consumer: 'mcp-v1',
          program,
          errorCode: 'ENOENT',
        }),
    );
  });
});
