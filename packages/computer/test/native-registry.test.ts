import { Context } from '@deepseek-ai/cordis';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { apply, DEFAULT_CONFIG } from '../src/index.js';
import ComputerUseRegistry from '../src/native-registry.js';

type ProviderName = Parameters<ComputerUseRegistry['register']>[0];
const providerName = (name: string) => name as ProviderName;

describe('bundled native ComputerUseRegistry lifecycle', () => {
  it('keeps one exclusive provider slot and releases it with its owning contribution', async () => {
    const ctx = new Context();
    const registry = ctx.plugin(ComputerUseRegistry);
    await registry.await();
    const service = ctx.get('computerUse');
    expect(service).toBeDefined();
    const release = service!.register(providerName('botharness-computer'));
    expect(service!.providerName).toBe('botharness-computer');
    expect(() => service!.register(providerName('other'))).toThrow('already registered');
    await release();
    expect(service!.providerName).toBeUndefined();
    await registry.dispose();
    expect(ctx.get('computerUse')).toBeUndefined();
  });
});

describe('Computer plugin composition', () => {
  it.each(['official first', 'Tobs first'] as const)(
    'preserves the native provider across Tobs activation and disposal (%s)',
    async (order) => {
      const home = await mkdtemp(join(tmpdir(), 'computer-registry-'));
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
      vi.stubEnv('DSH_HOME', '');
      const ctx = new Context();
      const installOfficial = async () => {
        await ctx.plugin(ComputerUseRegistry).await();
        ctx.get('computerUse')!.register(providerName('dsh-cua'));
      };
      try {
        if (order === 'official first') await installOfficial();
        const tobs = ctx.plugin(apply, DEFAULT_CONFIG);
        await tobs.await();
        expect(ctx.get('botharnessComputerTools')?.needsAuthorization('test')).toBe(true);
        if (order === 'Tobs first') await installOfficial();
        expect(ctx.get('computerUse')?.providerName).toBe('dsh-cua');
        await tobs.dispose();
        expect(ctx.get('computerUse')?.providerName).toBe('dsh-cua');
        expect(ctx.get('botharnessComputerTools')).toBeUndefined();
      } finally {
        await ctx.fiber.dispose();
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it('leaves both services unregistered when disabled', async () => {
    const ctx = new Context();
    try {
      await ctx.plugin(apply, { ...DEFAULT_CONFIG, enabled: false }).await();
      expect(ctx.get('computerUse')).toBeUndefined();
      expect(ctx.get('botharnessComputerTools')).toBeUndefined();
    } finally {
      await ctx.fiber.dispose();
    }
  });
});
