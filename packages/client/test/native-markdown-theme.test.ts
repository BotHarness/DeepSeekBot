// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  ...(await import('./primitive-mocks.js')).shellPrimitives(),
}));

import { CSS } from '../src/client/styles.js';

const NATIVE = `.x_markdown { color: rgb(249, 250, 251); }
.x_markdown a { color: rgb(122, 170, 255); }
.x_markdown :not(pre) > code { background: rgb(41, 41, 41); }`;

function render(container: string) {
  const native = document.createElement('style');
  native.textContent = NATIVE;
  const tobs = document.createElement('style');
  tobs.textContent = CSS;
  document.head.append(native, tobs);
  document.body.innerHTML = `${container}<div class="x_markdown"><p>text <a href="https://example.com">link</a> <code>code</code></p></div>`;
  const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
  return {
    text: style('.x_markdown').color,
    link: style('.x_markdown a').color,
    code: style('.x_markdown code').background,
  };
}

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('DSH Markdown inside Tobs', () => {
  it.each([
    ['a Bot reply', '<div class="bh-bubble-body bh-bubble-body-markdown">'],
    ['a Marketplace readme', '<div class="bh-market-readme">'],
    ['a release summary', '<div class="bh-release-note-summary">'],
    ['a release entry', '<div class="bh-release-note-text">'],
    ['the telemetry notice', '<dl><div class="bh-telemetry-notice-row"><dd>'],
  ])('uses the Tobs theme in %s when DSH has the other theme', (_name, container) => {
    const { text, link, code } = render(container);
    expect(text).toBe('var(--tobs-ink-primary)');
    expect(link).toBe('var(--tobs-accent-ink)');
    expect(code).not.toContain('41, 41, 41');
  });
});
