export const en = {
  skillSuggestions: 'Skills',
  openSkillsFolder: 'Open Skills Folder',
  memorySkillDelete: 'Delete Skill',
  memorySkillDeleteConfirm: (name: string) => `Delete /${name}?`,
  memorySkillDeleteHint: 'This deletes the entire Skill. You can restore it from history.',
  memorySkillDeleteFailed: 'Couldn’t delete Skill',
  memorySkillChanged: 'This Skill has changed. Reopen it and try again.',
  skillOwnerHost: 'Host',
  skillOption: (name: string, owner: string) => `/${name}, ${owner}`,
  skillChip: (name: string, owner: string) => `Skill /${name} from ${owner}`,
};

export const zh: typeof en = {
  skillSuggestions: 'Skill',
  openSkillsFolder: '打开 Skills 文件夹',
  memorySkillDelete: '删除 Skill',
  memorySkillDeleteConfirm: (name: string) => `删除 /${name}？`,
  memorySkillDeleteHint: '这会删除整个 Skill。可以从历史记录恢复。',
  memorySkillDeleteFailed: '无法删除 Skill',
  memorySkillChanged: '这个 Skill 已变更。请重新打开后再试。',
  skillOwnerHost: 'Host',
  skillOption: (name: string, owner: string) => `/${name}，${owner}`,
  skillChip: (name: string, owner: string) => `来自${owner}的 Skill /${name}`,
};
