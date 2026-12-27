import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { MB, phone, uploadPath } from './encrypted-upload-fixture.js';

it('sends a file over 4 MB on an encrypted route, byte for byte', async () => {
  const { send, received } = await phone();
  const bytes = randomBytes(5 * MB + 7);
  const answer = await send(new Blob([bytes]));
  expect(answer.status).toBe(200);
  expect(received).toHaveLength(1);
  expect(received[0]!.url).toBe(`${uploadPath}?name=photo.jpg`);
  expect(received[0]!.body.equals(bytes)).toBe(true);
});

it('keeps other requests moving during a large upload', async () => {
  const { send, received } = await phone();
  const bytes = randomBytes(8 * MB);
  const upload = send(new Blob([bytes]));
  const other = await send(new Blob(['small']), '/botharness-device/api/botharness/list');
  expect(other.status).toBe(200);
  expect(received.some((item) => item.body.length === bytes.length)).toBe(false);
  expect((await upload).status).toBe(200);
  expect(received.find((item) => item.url.startsWith(uploadPath))!.body.equals(bytes)).toBe(true);
});

it('stops a large upload when the Host refuses it, and the connection still works', async () => {
  const { send } = await phone({ answerEarly: true });
  const refused = await send(new Blob([randomBytes(20 * MB)]));
  expect(refused.status).toBe(413);
  expect(await refused.text()).toContain('26214400');
  const next = await send(new Blob(['small']), '/botharness-device/api/botharness/list');
  expect(next.status).toBe(200);
});

it('does not hand the Host a finished file when the phone cancels', async () => {
  const { send, received } = await phone();
  const controller = new AbortController();
  const upload = send(new Blob([randomBytes(20 * MB)]), undefined, controller.signal);
  await expect.poll(() => received.length).toBe(1);
  controller.abort();
  await expect(upload).rejects.toThrow('request-cancelled');
  const next = await send(new Blob(['small']), '/botharness-device/api/botharness/list');
  expect(next.status).toBe(200);
  expect(received[0]!.complete).toBe(false);
});

it('refuses a large body on any other path before sending it', async () => {
  const { send, received } = await phone();
  await expect(
    send(new Blob([randomBytes(5 * MB)]), '/botharness-device/api/botharness/list'),
  ).rejects.toMatchObject({ limit: 4 * MB });
  expect(received).toHaveLength(0);
});

it('answers other requests and takes the cancel while the Host is not reading the upload', async () => {
  const { send, aborted, readAgain } = await phone({ neverRead: true });
  const controller = new AbortController();
  const upload = send(new Blob([randomBytes(20 * MB)]), undefined, controller.signal);
  const refused = expect(upload).rejects.toThrow('request-cancelled');
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const other = await send(new Blob(['small']), '/botharness-device/api/botharness/list');
  expect(other.status).toBe(200);
  expect(aborted).toEqual([]);
  controller.abort();
  await refused;
  for (const read of readAgain) read();
  await expect.poll(() => aborted).toEqual([false]);
}, 10_000);
