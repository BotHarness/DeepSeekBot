import type { IncomingMessage } from 'node:http';

export const BODY_LIMIT = 4 * 1024 * 1024;
export const RELAY_ANSWER_LIMIT = 600 * 1024;
const RELAYED_PATHS_WHERE_ONLY_ONE_ROW_CAN_EXCEED_THE_PAGE_BUDGET: ReadonlySet<string> = new Set([
  '/botharness-device/api/botharness/channelChanges',
  '/botharness-device/api/botharness/channelJournalPage',
  '/botharness-device/api/botharness/channelTimeline',
]);

export type GatewayAnswer = (status: number, contentType: string, body: Buffer) => void;

export function answerLimit(path: string, relayed: boolean): number {
  return relayed &&
    !RELAYED_PATHS_WHERE_ONLY_ONE_ROW_CAN_EXCEED_THE_PAGE_BUDGET.has(path.split('?')[0]!)
    ? RELAY_ANSWER_LIMIT
    : BODY_LIMIT;
}

export function collectAnswer(
  response: IncomingMessage,
  path: string,
  relayed: boolean,
  answer: GatewayAnswer,
  abort: () => void,
): void {
  const limit = answerLimit(path, relayed);
  const chunks: Buffer[] = [];
  let size = 0;
  const refuse = () => {
    chunks.length = 0;
    const refusal = { code: 'response-too-large', limit, ...(relayed && { route: 'relay' }) };
    answer(413, 'application/json', Buffer.from(JSON.stringify(refusal)));
    abort();
  };
  response.on('error', () => answer(502, 'application/octet-stream', Buffer.alloc(0)));
  if (Number(response.headers['content-length']) > limit) return refuse();
  response.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
    else refuse();
  });
  response.on('end', () =>
    answer(
      response.statusCode ?? 502,
      response.headers['content-type'] ?? 'application/octet-stream',
      Buffer.concat(chunks),
    ),
  );
}
