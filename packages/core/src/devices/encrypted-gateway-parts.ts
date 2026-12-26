import type { ClientRequest } from 'node:http';
import { acceptsRequestParts, REQUEST_PART_BYTES } from '@botharness/host-protocol/request-parts';

function partBytes(input: Record<string, unknown>): Buffer {
  const body = input['body'];
  const bytes = Buffer.from(typeof body === 'string' ? body : '', 'base64');
  if (bytes.length === 0 || bytes.length > REQUEST_PART_BYTES)
    throw new Error('channel-body-part-invalid');
  return bytes;
}

export interface PartWrite {
  readonly taken: Promise<void>;
}

function write(upstream: ClientRequest, bytes: Buffer): PartWrite | undefined {
  if (upstream.destroyed || upstream.write(bytes)) return undefined;
  const taken = new Promise<void>((resolve) => {
    const done = () => {
      upstream.off('drain', done);
      upstream.off('close', done);
      resolve();
    };
    upstream.once('drain', done);
    upstream.once('close', done);
  });
  return { taken };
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
    start(id: string, upstream: ClientRequest, bytes: Buffer): PartWrite | undefined {
      open.set(id, upstream);
      upstream.on('close', () => {
        if (open.get(id) === upstream) open.delete(id);
      });
      return write(upstream, bytes);
    },
    next(id: string, input: Record<string, unknown>): PartWrite | undefined {
      const upstream = open.get(id);
      if (!upstream) return undefined;
      const bytes = partBytes(input);
      if (input['last'] !== true) return write(upstream, bytes);
      open.delete(id);
      if (!upstream.destroyed) upstream.end(bytes);
      return undefined;
    },
  };
}
