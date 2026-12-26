import type { ClientRequest } from 'node:http';
import { acceptsRequestParts, REQUEST_PART_BYTES } from '@botharness/host-protocol/request-parts';

function partBytes(input: Record<string, unknown>): Buffer {
  const body = input['body'];
  const bytes = Buffer.from(typeof body === 'string' ? body : '', 'base64');
  if (bytes.length === 0 || bytes.length > REQUEST_PART_BYTES)
    throw new Error('channel-body-part-invalid');
  return bytes;
}

function write(upstream: ClientRequest, bytes: Buffer): Promise<void> {
  if (upstream.destroyed || upstream.write(bytes)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      upstream.off('drain', done);
      upstream.off('close', done);
      resolve();
    };
    upstream.once('drain', done);
    upstream.once('close', done);
  });
}

export function createRequestParts() {
  const open = new Map<string, ClientRequest>();
  return {
    first(input: Record<string, unknown>, path: string, method: string): Buffer | undefined {
      if (input['parts'] !== true) return undefined;
      if (method !== 'POST' || !acceptsRequestParts(path))
        throw new Error('channel-request-invalid');
      return partBytes(input);
    },
    start(id: string, upstream: ClientRequest, bytes: Buffer): Promise<void> {
      open.set(id, upstream);
      upstream.on('close', () => {
        if (open.get(id) === upstream) open.delete(id);
      });
      return write(upstream, bytes);
    },
    next(id: string, input: Record<string, unknown>): Promise<void> {
      const upstream = open.get(id);
      if (!upstream) return Promise.resolve();
      const bytes = partBytes(input);
      if (input['last'] !== true) return write(upstream, bytes);
      open.delete(id);
      if (!upstream.destroyed) upstream.end(bytes);
      return Promise.resolve();
    },
  };
}
