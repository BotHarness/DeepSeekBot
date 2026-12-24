export function pairingSummary(value: unknown) {
  const pairing =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const pick = [
    'id',
    'reference',
    'status',
    'purpose',
    'accountName',
    'actorId',
    'actorName',
    'conversationId',
    'conversationKind',
    'capabilities',
    'delegableCapabilities',
    'roleId',
    'revision',
    'createdAt',
    'expiresAt',
    'reviewedAt',
  ];
  return Object.fromEntries(pick.filter((key) => key in pairing).map((key) => [key, pairing[key]]));
}
