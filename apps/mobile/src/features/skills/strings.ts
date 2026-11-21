export const en = {
  skillSuggestions: 'Skills',
  botSkills: 'Skills',
  botSkillsEmpty: 'No Skills in this Bot’s Memory',
  botSkillsLoadFailed: 'Couldn’t load Skills',
  botSkillMenu: (name: string) => `Actions for /${name}`,
  botSkillRemove: 'Delete Skill',
  botSkillRemoveConfirm: (name: string) => `Delete /${name}?`,
  botSkillRemoveHint:
    'The Skill will be removed from this Bot’s Memory. You can restore it from history.',
  botSkillRemoveFailed: 'Couldn’t delete Skill',
  skillOwnerHost: 'Host',
  skillOption: (name: string, owner: string) => `/${name}, ${owner}`,
  skillChip: (name: string, owner: string) => `Skill /${name} from ${owner}`,
};

export const zh: typeof en = {
  skillSuggestions: 'Skill',
  botSkills: 'Skills',
  botSkillsEmpty: '这个 Bot 的记忆中没有 Skill',
  botSkillsLoadFailed: '无法加载 Skills',
  botSkillMenu: (name: string) => `/${name} 的操作`,
  botSkillRemove: '删除 Skill',
  botSkillRemoveConfirm: (name: string) => `删除 /${name}？`,
  botSkillRemoveHint: '这会从 Bot 的记忆中移除这个 Skill。可以从历史记录恢复。',
  botSkillRemoveFailed: '无法删除 Skill',
  skillOwnerHost: 'Host',
  skillOption: (name: string, owner: string) => `/${name}，${owner}`,
  skillChip: (name: string, owner: string) => `来自${owner}的 Skill /${name}`,
};
