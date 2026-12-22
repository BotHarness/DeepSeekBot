import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { openTimelineConversation } from './perf-timeline-navigation.mjs';
import { parseVerifyArgs, rpc, verifyPaths, withClient } from './verify-app.mjs';

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    baseline: { type: 'boolean' },
    runs: { type: 'string', default: '3' },
  },
});
assert.ok(values.name && values.from && values.to && values.from !== values.to);
const count = Number(values.runs);
assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 20);
const paths = verifyPaths(values.name);
const options = { ...parseVerifyArgs(['shot']), headed: true };
const result = await withClient(options, paths, 'bot-switch', async ({ page, instance }) => {
  const timeline = await rpc(instance, 'botharness/channelMessages', { channelId: values.to });
  const id =
    timeline.messages.find(
      (message) => message.author?.kind === 'bot' && message.body && !message.sessionFailure,
    )?.id ?? timeline.messages[0]?.id;
  assert.ok(id, 'Destination must contain a committed message');
  await page.bringToFront();
  const open = (id) =>
    openTimelineConversation(page, id, async () => {
      const skip = await page.$('::-p-aria(Skip)');
      if (skip && (await skip.isVisible())) await skip.click();
    });
  const runs = [];
  let requests;
  let timelineReads;
  page.on('request', (request) => {
    if (!requests) return;
    const method = new URL(request.url()).pathname.split('/').at(-1);
    if (method === 'channelTimeline') {
      const args = JSON.parse(request.postData() ?? '{}').payload?.args;
      if (
        args?.channelId === values.to &&
        (args.direction === undefined || args.direction === 'around')
      )
        timelineReads.push({ opening: args.opening === true });
    }
    if (method === 'profileActivity' || method === 'botContext') {
      const args = JSON.parse(request.postData() ?? '{}').payload?.args;
      requests.push({ method, summary: args?.summary === true });
    }
  });
  for (let i = 0; i < count; i++) {
    await open(values.from);
    await page.waitForFunction(
      (id) => !document.querySelector('.bh-chat-body [data-message-id="' + CSS.escape(id) + '"]'),
      {},
      id,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    requests = [];
    timelineReads = [];
    await page.evaluate(
      ({ channel, id }) => {
        window.botSwitchSample = new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error('Destination message did not render')),
            20000,
          );
          const start = (event) => {
            if (!event.target.closest('button[data-channel-id="' + CSS.escape(channel) + '"]'))
              return;
            document.removeEventListener('click', start, true);
            const at = performance.now();
            const frame = () => {
              const nodes = document.querySelectorAll(
                '.bh-chat-body [data-message-id="' + CSS.escape(id) + '"]',
              );
              if (![...nodes].some((node) => node.checkVisibility()))
                return requestAnimationFrame(frame);
              requestAnimationFrame(() => {
                clearTimeout(timer);
                resolve({ at, end: performance.now() });
              });
            };
            requestAnimationFrame(frame);
          };
          document.addEventListener('click', start, true);
        });
        window.switchLongTasks = [];
        window.switchObserver = new PerformanceObserver((list) => {
          window.switchLongTasks.push(
            ...list.getEntries().map(({ startTime, duration }) => ({ startTime, duration })),
          );
        });
        window.switchObserver.observe({ type: 'longtask' });
      },
      { channel: values.to, id },
    );
    await open(values.to);
    const run = await page.evaluate(async () => {
      const { at, end } = await window.botSwitchSample;
      await new Promise((done) => setTimeout(done, 200));
      window.switchObserver.disconnect();
      const overlap = window.switchLongTasks.filter(
        (entry) => entry.startTime < end && entry.startTime + entry.duration > at,
      );
      return {
        clickToMessageMs: Math.round(end - at),
        longestTaskMs: Math.max(0, ...overlap.map((entry) => Math.round(entry.duration))),
      };
    });
    runs.push({ ...run, requests, timelineReads });
    if (!values.baseline) {
      assert.ok(
        timelineReads.every((read) => read.opening),
        'DM switch requested an unbounded opening page',
      );
      assert.ok(requests.some((r) => r.method === 'botContext' && r.summary));
      assert.ok(
        requests.every((r) => r.method === 'botContext' && r.summary),
        'DM switch loaded usage history',
      );
    }
    requests = undefined;
  }
  if (!values.baseline)
    assert.ok(
      runs.some((run) => run.timelineReads.length > 0),
      'No opening request observed across the measured switches',
    );
  return runs;
});
console.log(JSON.stringify(result, null, 2));
