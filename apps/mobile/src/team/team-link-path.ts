const TEAM_PATH = /^(?:(?:deepseekbot|deepseekbot-dev):\/\/\/?|\/)team\/?\?([^#]*)$/u;

export function teamInvitationRoute(path: string): `/pair/team?i=${string}` | undefined {
  const query = TEAM_PATH.exec(path)?.[1];
  if (query === undefined) return undefined;
  const [parameter, duplicate] = query
    .split('&')
    .filter((part) => part === 'i' || part.startsWith('i='));
  const code = parameter?.slice(2);
  return duplicate === undefined && code !== undefined && /^[A-Za-z0-9_-]+$/u.test(code)
    ? `/pair/team?i=${code}`
    : undefined;
}
