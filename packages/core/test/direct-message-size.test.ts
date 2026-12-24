import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { CONNECT_CHANNEL_PATH } from '@botharness/host-protocol/noise/channel';
import { expect, it } from 'vitest';
import { RTCPeerConnection } from 'werift';
import { WebSocketServer } from 'ws';
import { createDirectPeers, DIRECT_LABEL } from '../src/devices/direct.js';

it('carries a full encrypted chunk in both directions on a direct channel', async () => {
  const http = createServer();
  const gateway = new WebSocketServer({ server: http, path: CONNECT_CHANNEL_PATH });
  gateway.on('connection', (socket) => {
    socket.on('message', (data) => socket.send(data.toString()));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const peers = createDirectPeers({ port: () => (http.address() as AddressInfo).port });
  const phone = new RTCPeerConnection({ iceServers: [], maxMessageSize: 262_144 });
  try {
    const channel = phone.createDataChannel(DIRECT_LABEL, { ordered: true });
    await phone.setLocalDescription(await phone.createOffer());
    if (phone.iceGatheringState !== 'complete')
      await phone.iceGatheringStateChange.watch((state) => state === 'complete', 5_000);
    const result = await peers.answer({
      deviceId: 'phone',
      offer: phone.localDescription!.sdp,
      iceServers: [],
    });
    if (!result.ok) throw new Error(result.code);
    await phone.setRemoteDescription({ type: 'answer', sdp: result.answer });
    if (channel.readyState !== 'open')
      await channel.stateChanged.watch((state) => state === 'open', 10_000);
    const fullChunk = `d${'0'.repeat(2 * (15 + 32 * 1024 + 17))}`;
    const echoed = channel.onMessage.asPromise(5_000);
    channel.send(fullChunk);
    expect(String((await echoed)[0]).length).toBe(65_601);
    expect(peers.status()).toMatchObject({ open: 1 });
  } finally {
    peers.close();
    await phone.close();
    gateway.close();
    http.close();
  }
}, 30_000);
