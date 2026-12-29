import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { asrTemplate } from '../src/voice/builtin-templates.js';
import { asrHttpRequest } from '../src/voice/provider-asr-request.js';
import type { StoredProvider } from '../src/voice/provider-types.js';
import { validateVoiceTemplate } from '../src/voice/request-template.js';

const RETIRED = [
  'whisper-1',
  'gpt-4o-transcribe',
  'gpt-4o-mini-transcribe',
  'gpt-4o-mini-transcribe-2025-12-15',
];
const OPENAI = 'https://api.openai.com/v1';

const service = (baseUrl: string, model: string | undefined): StoredProvider => ({
  id: 'asr-1',
  kind: 'asr',
  name: 'Speech',
  preset: 'custom',
  baseUrl,
  createdAt: '2026-12-29T00:00:00.000Z',
  ...(model === undefined ? {} : { model }),
});

const sent = (stored: StoredProvider, language: string | undefined) =>
  asrHttpRequest('openai', {
    stored,
    key: 'sk-1',
    audio: new Uint8Array([1]),
    mime: 'audio/wav',
    language,
  }).init.body as FormData;

describe('OpenAI speech to text models', () => {
  it('sends a model OpenAI still runs, with the language field that model reads', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(OPENAI, 'http://127.0.0.1:8000/v1', 'https://api.openai.com.example/v1'),
        fc.constantFrom(undefined, ...RETIRED, 'gpt-transcribe', 'whisper-large-v3'),
        fc.constantFrom(undefined, 'en', 'zh', 'zh-TW'),
        (baseUrl, model, language) => {
          const stored = service(baseUrl, model);
          const form = sent(stored, language);
          const chosen = model ?? 'whisper-1';
          const expected =
            baseUrl === OPENAI && RETIRED.includes(chosen) ? 'gpt-transcribe' : chosen;
          expect(form.get('model')).toBe(expected);
          const [used, unused] =
            expected === 'gpt-transcribe'
              ? ['languages[]', 'language']
              : ['language', 'languages[]'];
          expect(form.get(used)).toBe(language?.split('-')[0] ?? null);
          expect(form.has(unused)).toBe(false);
          const template = asrTemplate('openai', stored, language);
          const exported = sent({ ...stored, template }, language);
          if (model !== undefined) expect([...exported.keys()]).toEqual([...form.keys()]);
          if (model !== undefined) expect(exported.get('model')).toBe(expected);
          expect(
            validateVoiceTemplate(asrTemplate('openai', stored, language), 'asr'),
          ).toMatchObject({ valid: true });
        },
      ),
      { numRuns: 300 },
    );
  });
});
