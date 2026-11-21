import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  loadBotSkills,
  removeBotSkill,
  type BotSkillRow,
} from '@botharness/host-client/bot-skills';

import {
  isBotMemorySkillFile,
  loadMemoryFile,
  loadMemoryFiles,
  memoryRouteParams,
} from '../../../src/host/bot-profile';
import { nativeMemoryPreview } from '../../../src/host/native-memory-preview';
import { useHostSession, useHostSnapshot } from '../../../src/host/host-session';
import { MemoryFolderView } from '../../../src/ui/chat/memory-browser';
import { saveMemoryFile } from '../../../src/host/memory-edit';
import { MemoryFileScreen } from '../../../src/ui/chat/memory-file-screen';
import { useStrings } from '../../../src/ui/strings';

export default function MemoryScreen() {
  const t = useStrings();
  const {
    slug,
    hostId,
    path = '',
    kind,
    role,
  } = useLocalSearchParams<{
    slug: string;
    hostId?: string;
    path?: string;
    kind?: 'folder' | 'file';
    role?: string;
  }>();
  const router = useRouter();
  const { client } = useHostSession(hostId);
  const bot = useHostSnapshot(client).roster?.bots.find((entry) => entry.slug === slug);
  const loadFiles = useMemo(
    () =>
      client === undefined || bot === undefined ? undefined : () => loadMemoryFiles(client, bot),
    [client, bot?.slug, bot?.dmChannelId],
  );
  const loadFile = useMemo(
    () =>
      client === undefined || bot === undefined
        ? undefined
        : () => loadMemoryFile(client, bot, path),
    [client, bot?.slug, bot?.dmChannelId, path],
  );
  const skillSource = useMemo(
    () =>
      kind === 'file' && client && bot && isBotMemorySkillFile(path)
        ? { client, slug: bot.slug, path }
        : undefined,
    [client, bot?.slug, kind, path],
  );
  const [skillTarget, setSkillTarget] = useState<{
    source: NonNullable<typeof skillSource>;
    skill: BotSkillRow;
  }>();
  useEffect(() => {
    if (skillSource === undefined) return;
    let active = true;
    void loadBotSkills(skillSource.client, skillSource.slug).then(
      (skills) => {
        if (!active) return;
        const skill = skills.find((entry) => entry.path === skillSource.path);
        setSkillTarget(skill === undefined ? undefined : { source: skillSource, skill });
      },
      () => {
        if (active) setSkillTarget(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [skillSource]);
  const title = path === '' ? t.profileSection.memory : (path.split('/').at(-1) ?? path);

  return (
    <>
      {kind === 'file' ? null : <Stack.Screen options={{ title }} />}
      {kind === 'file' ? (
        loadFile === undefined ? null : (
          <MemoryFileScreen
            key={`${slug}:${path}`}
            title={title}
            load={loadFile}
            save={(body, expectedHead) =>
              saveMemoryFile(client!, bot!, { path, body, expectedHead })
            }
            preview={{ client: client!, io: nativeMemoryPreview, slug, path }}
            role={role === 'soul' || role === 'coreMemory' ? role : undefined}
            {...(skillTarget !== undefined && skillTarget.source === skillSource
              ? {
                  removeSkill: {
                    name: skillTarget.skill.name,
                    run: async () => {
                      const { client, slug, path } = skillTarget.source;
                      // Read again for compatibility with Hosts that predate the path check.
                      const skills = await loadBotSkills(client, slug);
                      if (
                        !skills.some(
                          (skill) => skill.path === path && skill.name === skillTarget.skill.name,
                        )
                      )
                        throw new Error(t.memorySkillChanged);
                      await removeBotSkill(client, slug, skillTarget.skill.name, path);
                    },
                    removed: () => router.back(),
                  },
                }
              : {})}
            onHistory={() =>
              router.push({
                pathname: '/bot/[slug]/memory-history',
                params: { slug: slug ?? '', path, name: title, hostId },
              })
            }
          />
        )
      ) : loadFiles === undefined ? null : (
        <MemoryFolderView
          folder={path}
          load={loadFiles}
          onOpen={(entry) =>
            router.push({
              pathname: '/bot/[slug]/memory',
              params: { ...memoryRouteParams(slug ?? '', entry), hostId },
            })
          }
        />
      )}
    </>
  );
}
