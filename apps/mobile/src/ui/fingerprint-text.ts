const GROUP = /.{1,4}/gu;

export function fingerprintGroups(fingerprint: string): string[] {
  return fingerprint.replace(/\s+/gu, '').match(GROUP) ?? [];
}

export function fingerprintText(fingerprint: string): string {
  return fingerprintGroups(fingerprint).join(' ');
}

export function fingerprintRows(fingerprint: string, groupsPerRow: 2 | 4 = 4): string[] {
  const groups = fingerprintGroups(fingerprint);
  const rows: string[] = [];
  for (let start = 0; start < groups.length; start += groupsPerRow)
    rows.push(groups.slice(start, start + groupsPerRow).join(' '));
  return rows;
}
