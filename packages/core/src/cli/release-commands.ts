export function withReleaseCommands(update: Record<string, unknown>): Record<string, unknown> {
  const command = (action: string) => `dsh plugin --profile <profile> ${action}`;
  if (update['status'] === 'duplicate-packages')
    return {
      ...update,
      next: [
        command(`remove ${String(update['remove'])}`),
        command(`add ${String(update['keep'])}@${String(update['version'])}`),
      ],
    };
  if (
    update['status'] === 'available' &&
    update['installable'] === false &&
    typeof update['package'] === 'string'
  )
    return {
      ...update,
      next: [command(`add ${update['package']}@${String(update['latest'])}`)],
    };
  return update;
}
