import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { onTestFinished } from 'vitest';
import { encryptedCarrier } from '@botharness/host-client/encrypted-carrier';
import { noisePublicKey } from '@botharness/host-protocol/noise/xk';
import type { HostCarrier } from '@botharness/host-protocol/carrier';
import { createEncryptedGateway } from '../src/devices/encrypted-gateway.js';
import { createDevicePairing } from '../src/devices/pairing.js';
import { attachOperationalModule, mountOperationalDatabase } from '../src/database/owner.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { requestListener } from './async-listener.js';
import { createTempRoot, trackTestOwner } from './helpers.js';

const origin = 'http://192.168.1.20:39101';
export const uploadPath = '/botharness-device/api/botharness/attachment/upload';
export const MB = 1024 * 1024;

type HostStep = (request: IncomingMessage, response: ServerResponse) => boolean | Promise<boolean>;

export async function phone(
  options: { answerEarly?: boolean; neverRead?: boolean; hostStep?: HostStep } = {},
) {
  const owner = trackTestOwner(
    mountOperationalDatabase({
      dshHome: join(createTempRoot('noise-upload-'), 'dsh'),
      schemaPlan: BOT_HARNESS_SCHEMA_PLAN,
    }),
  );
  const pairing = createDevicePairing({
    database: attachOperationalModule(owner, 'device-pairing'),
    hostName: 'Host',
  });
  const hostKey = randomBytes(32);
  const deviceKey = randomBytes(32);
  const publicKey = Buffer.from(noisePublicKey(deviceKey)).toString('hex');
  const offer = pairing.createOffer();
  pairing.requestKey({ offer: offer.offer, publicKey });
  pairing.approveKey(offer.receipt, publicKey);
  const paired = pairing.redeem({ offer: offer.offer, publicKey });
  if (!paired.ok) throw new Error('pairing failed');
  const aborted: boolean[] = [];
  const readAgain: (() => void)[] = [];
  const received: { url: string; body: Buffer; complete: boolean }[] = [];
  const server = createServer(
    requestListener(async (request, response) => {
      if (await options.hostStep?.(request, response)) return;
      if (options.answerEarly && request.url?.startsWith(uploadPath)) {
        response.statusCode = 413;
        response.end('{"error":{"code":"too-large","limit":26214400}}');
        return;
      }
      if (options.neverRead && request.url?.startsWith(uploadPath)) {
        request.pause();
        request.on('error', () => {});
        request.on('close', () => aborted.push(request.complete));
        readAgain.push(() => request.resume());
        return;
      }
      const chunks: Buffer[] = [];
      const item = { url: request.url ?? '', body: Buffer.alloc(0), complete: false };
      received.push(item);
      try {
        for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
      } catch {
        return;
      }
      item.body = Buffer.concat(chunks);
      item.complete = true;
      response.end('stored');
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const gateway = createEncryptedGateway({
    route: 'lan',
    pairing,
    key: async () => Uint8Array.from(hostKey),
    port: () => port,
  });
  server.on('upgrade', (req, socket, head) => void gateway.upgrade(req, socket, head));
  const carrier: HostCarrier = encryptedCarrier({
    hostId: pairing.host().id,
    credential: paired.credential,
    encryption: {
      protocol: 'connect-noise-xk-v1',
      hostKey: Buffer.from(noisePublicKey(hostKey)).toString('hex'),
      deviceKey: deviceKey.toString('hex'),
    },
    raw: {
      request: async () => {
        throw new Error('plaintext request forbidden');
      },
      openSocket: (_url, events) => {
        const peer = new WebSocket(`ws://127.0.0.1:${port}/botharness-device/channel`);
        peer.on('open', events.open);
        peer.on('message', (data) => events.message(data.toString()));
        peer.on('close', () => events.closed('closed'));
        peer.on('error', () => events.closed('error'));
        return { send: (text) => peer.send(text), close: () => peer.close() };
      },
    },
  });
  onTestFinished(async () => {
    carrier.close?.();
    gateway.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const send = (body: Blob, path = `${uploadPath}?name=photo.jpg`, signal?: AbortSignal) =>
    carrier.request(origin + path, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/octet-stream' },
      signal: signal ?? new AbortController().signal,
    });
  return { send, received, aborted, readAgain };
}
