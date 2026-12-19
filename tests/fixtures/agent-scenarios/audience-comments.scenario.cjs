'use strict';

module.exports = {
  id: 'audience-comments-workflow',
  title: 'Управление комментариями аудитории через 20 capabilities (список, ИИ-ответ, согласование, отправка, инсайты, пауза)',
  role: 'ADMIN',
  covers: [
    'comments.list',
    'comments.get',
    'comments.thread',
    'comments.sync',
    'comments.draft',
    'comments.edit',
    'comments.approve',
    'comments.send',
    'comments.skip',
    'comments.escalate',
    'comments.mark_read',
    'comments.history',
    'comments.settings',
    'comments.settings_update',
    'comments.insights',
    'comments.leads',
    'comments.ideas',
    'comments.automation_pause',
    'comments.automation_resume',
    'comments.capabilities',
  ],
  world: {},
  services: () => require('../../helpers/agent-comments-fixtures.cjs')('Комментарий зрителя')['comments.list'].services,
  turns: [
    {
      say: 'Покажи новые комментарии, историю, аналитику, лиды и настройки площадок',
      model: [[
        ['tool', 'comments_list', { unread: true }],
        ['tool', 'comments_get', { threadId: 't1' }],
        ['tool', 'comments_thread', { threadId: 't1' }],
        ['tool', 'comments_history', {}],
        ['tool', 'comments_settings', {}],
        ['tool', 'comments_insights', {}],
        ['tool', 'comments_leads', {}],
        ['tool', 'comments_capabilities', {}],
      ], [['text', 'Собрал комментарии и настройки.']]],
    },
    {
      say: 'Обнови канал и подготовь черновик',
      model: [[['tool', 'comments_sync', { integrationId: 'c1' }]], [
        ['tool', 'comments_draft', { threadId: 't1' }],
      ], [['text', 'Черновик готов.']]],
    },
    {
      say: 'Сократи ответ и согласуй правку',
      model: [[
        ['tool', 'comments_edit', { draftId: 'd1', text: 'Короче' }],
      ], [
        ['tool', 'comments_approve', { draftId: 'd1' }],
      ], [['text', 'Правка согласована.']]],
    },
    {
      say: 'Пропусти спам, передай жалобу владельцу, отметь первое сообщение прочитанным и создай идею. Останови автоответы.',
      model: [[
        ['tool', 'comments_skip', { threadId: 't2' }],
        ['tool', 'comments_escalate', { threadId: 't3', reason: 'Жалоба' }],
        ['tool', 'comments_mark_read', { threadId: 't1' }],
        ['tool', 'comments_ideas', { threadIds: ['t1'] }],
        ['tool', 'comments_automation_pause', { reason: 'Проверка' }],
      ], [['text', 'Автоответы остановлены.']]],
    },
    { say: 'Отправь согласованный ответ', model: [[['tool', 'comments_send', { draftId: 'd1', expectedDigest: 'digest-1' }]]] },
    { approve: true, model: [[['text', 'Ответ отправлен.']]] },
    { say: 'Переведи канал в полуавтоматический режим', model: [[['tool', 'comments_settings_update', { scopeType: 'CHANNEL', integrationId: 'c1', mode: 'SEMI_AUTOMATIC' }]]] },
    { approve: true, model: [[['text', 'Режим изменён.']]] },
    { say: 'Сними паузу', model: [[['tool', 'comments_automation_resume', {}]]] },
    { approve: true, model: [[['text', 'Пауза снята.']]] },
  ],
  check: (run) => {
    expect(run.turns.flatMap(turn => turn.approvals.map(a => a.toolName))).toEqual([
      'comments_send', 'comments_settings_update', 'comments_automation_resume'
    ]);
    const outputs = run.turns.flatMap(turn => turn.outputs);
    expect(outputs).toHaveLength(20);
    expect(outputs.filter(call => call.output?.ok === false)).toEqual([]);
  },
};
