'use strict';

/**
 * Recorded scenario covering the four ElevenLabs voice chat capabilities:
 * `voice.status` (free read), `voice.pronunciation_set` (write),
 * `voice.narrate_post` (paid post voicing), and `voice.narrate_reel`
 * (paid local Reel narration).
 */
module.exports = {
  id: 'elevenlabs-voice',
  title: 'Проверка голоса ElevenLabs, словаря произношения, озвучки поста и Reel',
  covers: [
    'voice.status',
    'voice.pronunciation_set',
    'voice.narrate_post',
    'voice.narrate_reel',
  ],
  turns: [
    {
      say: 'Проверь готовность озвучки, добавь ударение Content Factory -> Контент Фактори на аватар и озвучь короткий пост.',
      model: [
        [['tool', 'voice_status', {}]],
        [
          [
            'tool',
            'voice_pronunciation_set',
            {
              avatarId: 'a1',
              rules: [{ stringToReplace: 'Content Factory', alias: 'Контент Фактори' }],
            },
          ],
        ],
        [
          [
            'tool',
            'voice_narrate_post',
            { text: 'Короткий тестовый пост.', avatarId: 'a1', purpose: 'auto' },
          ],
        ],
        [['text', 'Готово: голос активен, правило сохранено, пост озвучен.']],
      ],
    },
    {
      say: 'Озвучь локальный Reel op-reel-1 голосом этого аватара с мягким фоном.',
      model: [
        [
          [
            'tool',
            'voice_narrate_reel',
            {
              operationId: 'op-reel-1',
              avatarId: 'a1',
              spokenScript: 'Короткий сценарий ролика.',
              includeAmbient: true,
              ambientMoodEn: 'subtle warm ambient pad',
            },
          ],
        ],
        [['text', 'Ролик озвучен и собран с фоновой дорожкой.']],
      ],
    },
  ],
  check: (run) => {
    const [first, second] = run.turns;
    expect(first.outputs.map((entry) => entry.output.ok)).toEqual([true, true, true]);
    expect(second.outputs.map((entry) => entry.output.ok)).toEqual([true]);
    expect(first.text).toBe('Готово: голос активен, правило сохранено, пост озвучен.');
    expect(second.text).toBe('Ролик озвучен и собран с фоновой дорожкой.');
    expect(run.writes).toEqual([
      ['elevenlabs.pronunciation', 'a1', 1],
      ['elevenlabs.narrate_post', 'a1', 'auto'],
      ['elevenlabs.narrate_reel', 'op-reel-1', 'user-1'],
    ]);
  },
};
