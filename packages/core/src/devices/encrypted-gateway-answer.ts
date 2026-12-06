import type { IncomingMessage } from 'node:http';

export const BODY_LIMIT = 4 * 1024 * 1024;
export const RELAY_ANSWER_LIMIT = 600 * 1024;

export type GatewayAnswer = (status: number, contentType: string, body: Buffer) => void;

export function collectAnswer(
  response: IncomingMessage,
  relayed: boolean,
  answer: GatewayAnswer,
  abort: () => void,
): void {
  const limit = relayed ? RELAY_ANSWER_LIMIT : BODY_LIMIT;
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
