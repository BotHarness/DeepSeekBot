import { answerRecord, HostAnswerInvalid, record, some, type HostCall } from './host-answer';

export interface BotSkillRow {
  name: string;
  description: string;
  path: string;
  userInvocable: boolean;
}

function botSkillOf(value: unknown): BotSkillRow | undefined {
  const item = record(value);
  const name = item?.['name'];
  const description = item?.['description'];
  const path = item?.['path'];
  if (typeof name !== 'string' || typeof description !== 'string' || typeof path !== 'string')
    return undefined;
  return { name, description, path, userInvocable: item?.['userInvocable'] !== false };
}

export async function loadBotSkills(client: HostCall, slug: string): Promise<BotSkillRow[]> {
  const data = answerRecord(await client.call('botSkills', { slug }), 'botSkills');
  const skills = data['skills'];
  if (!Array.isArray(skills)) throw new HostAnswerInvalid('invalid botSkills response');
  return some(skills, botSkillOf);
}

export async function removeBotSkill(
  client: HostCall,
  slug: string,
  name: string,
  expectedPath?: string,
): Promise<void> {
  await client.call('botSkillRemove', {
    slug,
    name,
    ...(expectedPath === undefined ? {} : { expectedPath }),
  });
}
