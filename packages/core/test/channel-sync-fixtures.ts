import { join } from 'node:path';

import { createAttachmentStore } from '../src/attachments/store.js';
import { createSqliteChannelStore } from '../src/channels/sqlite-store.js';
import { attachOperationalModule, mountOperationalDatabase } from '../src/database/owner.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createTempRoot, trackTestOwner } from './helpers.js';

const ZH = '我们先检查一下这个模块的依赖关系，然后再决定怎么拆分接口。';
const EN = 'Checking the module dependencies first, then deciding how to split the interface. ';
const BOT_SIZES = [80, 160, 240, 1_200, 2_400, 3_600, 6_000, 12_000, 120, 900] as const;

type Language = 'zh' | 'en';
interface Shape {
  human: boolean;
  chars: number;
  lang: Language;
}

export const CHAT_PROFILES = {
  'dm-mixed': (i: number): Shape =>
    i % 2 === 0
      ? { human: true, chars: [40, 120, 400, 80][i % 4]!, lang: i % 4 === 0 ? 'zh' : 'en' }
      : {
          human: false,
          chars: BOT_SIZES[(i >> 1) % BOT_SIZES.length]!,
          lang: (i >> 1) % 2 ? 'zh' : 'en',
        },
  'group-bots-zh': (i: number): Shape => ({
    human: false,
    chars: BOT_SIZES[i % BOT_SIZES.length]!,
    lang: 'zh',
  }),
} as const;

export type ChatProfile = keyof typeof CHAT_PROFILES;

export function profileText(lang: Language, chars: number, seed: number): string {
  const unit = lang === 'zh' ? ZH : EN;
  return `${seed}: ${unit.repeat(Math.ceil(chars / unit.length) + 1)}`.slice(0, chars);
}

export async function heavyChannel(profile: ChatProfile, count: number) {
  const home = createTempRoot('chat-sync-budget-');
  const owner = trackTestOwner(
    mountOperationalDatabase({ dshHome: home, schemaPlan: BOT_HARNESS_SCHEMA_PLAN }),
  );
  const port = attachOperationalModule(owner, 'messaging');
  const channels = createSqliteChannelStore({
    database: port,
    rootDir: join(home, 'botharness', 'channels'),
    databaseOwnerReady: true,
    attachments: createAttachmentStore({ rootDir: join(home, 'botharness', 'attachments') }),
  });
  const group = channels.createGroup(OWNER_HUMAN_CONTEXT, { name: 'Heavy', members: ['ada'] });
  const start = channels.changeCursor!();
  const append = async (i: number, shape: Shape, extra: Record<string, unknown> = {}) => {
    const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
    await channels.appendMessage(OWNER_HUMAN_CONTEXT, group.id, {
      id: `m-${String(i).padStart(6, '0')}`,
      at,
      author: { kind: 'human' },
      body: profileText(shape.lang, shape.chars, i),
      ...(shape.human
        ? {}
        : {
            mentions: [],
            turnTargets: [{ kind: 'dsh', provider: 'probe', model: 'probe' }],
            deliveries: [{ botSlug: 'bot-0', state: 'delivered', at }],
            humanReceipts: [{ humanId: 'owner', readAt: at }],
            format: 'markdown',
          }),
      ...extra,
    } as never);
  };
  for (let i = 0; i < count; i++) await append(i, CHAT_PROFILES[profile](i));
  return { channels, channelId: group.id, start, append, port };
}
