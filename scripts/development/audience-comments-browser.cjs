#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, expect: baseExpect } = require('playwright/test');
const { createFixture, frontend } = require('../../tests/helpers/audience-comments-browser.cjs');

const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'output/playwright/comments-quiet');
const ru = require('../../libraries/react-shared-libraries/src/translation/locales/ru/translation.json');
const t = (key) => ru[key] || key;
const c = (key) => t('audience_comments_' + key);
const setting = (key) => c('settings_' + key);
const insight = (key) => c('insights_' + key);
const expect = baseExpect.configure({ timeout: 9000 });

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const chrome = process.env.CF_COMMENTS_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const fixture = createFixture();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU', serviceWorkers: 'block' });
  await fixture.install(context);
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  const results = [];
  const screenshots = [];
  const screen = page.locator('.cf-comments');
  const rows = screen.locator('[data-thread]');
  const row = (id) => screen.locator(`[data-thread="${id}"]`);
  const button = (label, area = screen) => area.getByRole('button', { name: label, exact: true });
  const dialogue = () => page.getByRole('dialog').last();
  const actions = (endpoint) => fixture.operations.filter((entry) => entry.method !== 'GET' && (!endpoint || entry.endpoint === endpoint));
  const reads = (endpoint) => fixture.operations.filter((entry) => entry.method === 'GET' && entry.endpoint === endpoint);

  async function check(name, run) {
    process.stdout.write('Checking ' + name + '\n');
    await run();
    results.push(name);
  }
  async function start(actor = 'fixture-owner', org = 'fixture-org-a', theme = 'dark', query = '') {
    await fixture.signIn(context, actor, org, theme);
    await page.goto(frontend + '/comments' + query, { waitUntil: 'domcontentloaded' });
    await expect(screen).toBeVisible();
    await expect(screen).toContainText(c('inbox'));
  }
  async function navigate(section) {
    await screen.locator(':scope > div').first().getByRole('button').first().click();
    await expect(dialogue()).toBeVisible();
    await button(c(section), dialogue()).click();
    await expect(dialogue()).toHaveCount(0);
  }
  async function open(id, author) {
    await button(c('read_more') + ' · ' + author, row(id)).click();
    await expect(rows).toHaveCount(1);
    await expect(row(id)).toBeVisible();
  }
  async function overview() {
    const switcher = button(c('overview'));
    if (await switcher.isVisible()) await switcher.click();
    await expect(button(c('focus'))).toBeVisible();
  }
  async function choose(filters) {
    await button(c('filter')).click();
    const dialog = dialogue();
    await expect(dialog).toBeVisible();
    if (filters.channel !== undefined) await dialog.getByLabel(c('channel'), { exact: true }).selectOption(filters.channel);
    if (filters.queue !== undefined) await dialog.getByLabel(t('status'), { exact: true }).selectOption(filters.queue);
    if (filters.search !== undefined) await dialog.getByLabel(c('search'), { exact: true }).fill(filters.search);
    if (filters.oldest) await button(c('sort'), dialog).click();
    await button(t('apply'), dialog).click();
    await expect(dialog).toHaveCount(0);
  }
  async function screenshot(name, width, height, theme) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('body')).toHaveClass(new RegExp('(^|\\s)' + theme + '(\\s|$)'));
    const geometry = await screen.evaluate((node) => ({
      viewport: window.innerWidth, documentWidth: document.documentElement.scrollWidth,
      sectionWidth: node.clientWidth, sectionScrollWidth: node.scrollWidth,
    }));
    assert.ok(geometry.documentWidth <= geometry.viewport + 1, JSON.stringify(geometry));
    assert.ok(geometry.sectionScrollWidth <= geometry.sectionWidth + 1, JSON.stringify(geometry));
    const filename = 'browser-' + name + '.png';
    await page.screenshot({ path: path.join(output, filename), animations: 'disabled' });
    screenshots.push({ filename, width, height, theme, geometry });
  }

  try {
    await check('Default overview shows all eight unanswered threads', async () => {
      await start();
      await expect(rows).toHaveCount(8);
      await expect(button(c('focus'))).toBeVisible();
      await expect(row('draft').getByRole('textbox')).toHaveValue('Спасибо за вопрос. Поделимся подробностями в следующей публикации.');
      await expect(row('answered')).toHaveCount(0);
      assert.equal(reads('/threads').at(-1).query.unanswered, 'true');
    });
    await check('Dark overview and focus fit desktop and mobile', async () => {
      await screenshot('overview-dark-desktop', 1440, 900, 'dark');
      await screenshot('overview-dark-mobile', 390, 844, 'dark');
      await page.setViewportSize({ width: 1440, height: 900 });
      await open('draft', 'Дмитрий Орлов');
      await screenshot('focus-dark-desktop', 1440, 900, 'dark');
      await screenshot('focus-dark-mobile', 390, 844, 'dark');
      await page.setViewportSize({ width: 1440, height: 900 });
    });
    await check('Focus preference persists on reload and light theme renders', async () => {
      await start('fixture-owner', 'fixture-org-a', 'light');
      await expect(rows).toHaveCount(1);
      await expect(button(c('overview'))).toBeVisible();
      await screenshot('focus-light-desktop', 1440, 900, 'light');
      await screenshot('focus-light-mobile', 390, 844, 'light');
      await page.setViewportSize({ width: 1440, height: 900 });
      await overview();
      await expect(rows).toHaveCount(8);
      await screenshot('overview-light-desktop', 1440, 900, 'light');
      await screenshot('overview-light-mobile', 390, 844, 'light');
      await page.setViewportSize({ width: 1440, height: 900 });
      await open('draft', 'Дмитрий Орлов');
    });
    await check('View preference is isolated by workspace and by actor', async () => {
      await start('fixture-owner', 'fixture-org-b');
      await expect(row('foreign')).toBeVisible();
      await expect(button(c('focus'))).toBeVisible();
      await expect(row('draft')).toHaveCount(0);
      await start('fixture-other');
      await expect(rows).toHaveCount(8);
      await expect(button(c('focus'))).toBeVisible();
      await start();
      await expect(row('draft')).toBeVisible();
      await expect(button(c('overview'))).toBeVisible();
      await expect(rows).toHaveCount(1);
    });
    await check('Draft edits survive switching views and can be discarded', async () => {
      const field = row('draft').getByRole('textbox');
      const original = await field.inputValue();
      await field.fill('Запись выйдет в пятницу.');
      await overview();
      await expect(row('draft').getByRole('textbox')).toHaveValue('Запись выйдет в пятницу.');
      await open('draft', 'Дмитрий Орлов');
      await button(c('discard')).click();
      await expect(field).toHaveValue(original);
      assert.equal(actions('/drafts/draft-draft').length, 0);
    });
    await check('Publication and conversation context opens on demand and closes with Escape', async () => {
      await button(c('publication')).click();
      await expect(dialogue()).toContainText('Как устроен наш редакционный процесс');
      await expect(dialogue()).toContainText('Собрали практические советы для редакторов.');
      await expect(dialogue()).toContainText('Дмитрий Орлов');
      await expect(dialogue().getByRole('link', { name: c('open') })).toHaveAttribute('href', 'https://example.invalid/posts/a');
      await page.keyboard.press('Escape');
      await expect(dialogue()).toHaveCount(0);
      assert.equal(reads('/threads/draft').length > 0, true);
    });
    await check('Edited draft approval uses exact revision and does not send', async () => {
      await row('draft').getByRole('textbox').fill('Запись эфира будет доступна в пятницу.');
      await button(t('approve')).click();
      await expect(screen.getByText(c('approved'), { exact: true }).first()).toBeVisible();
      const patch = actions('/drafts/draft-draft').at(-1);
      assert.deepEqual(patch.body, { text: 'Запись эфира будет доступна в пятницу.', expectedRevision: 1 });
      assert.deepEqual(actions('/drafts/draft-draft/approve').at(-1).body, { expectedRevision: 2 });
      assert.equal(actions('/drafts/draft-draft/send').length, 0);
      await expect(row('draft').getByRole('textbox')).toHaveValue(patch.body.text);
    });
    await check('Sending an approved draft uses its digest and removes the answered thread', async () => {
      await button(c('send') + ' · Дмитрий Орлов').click();
      await expect(screen.getByText(c('sent'), { exact: true })).toBeVisible();
      await expect(row('draft')).toHaveCount(0);
      assert.deepEqual(actions('/drafts/draft-draft/send').at(-1).body, { expectedDigest: 'digest-draft-draft-2' });
      assert.equal(actions('/drafts/draft-draft/approve').length, 1);
    });
    await check('Manual reply uses source hash and a synthetic idempotency key', async () => {
      await overview();
      await expect(row('manual').getByRole('textbox')).toHaveValue('');
      const send = button(c('send') + ' · Алина Соколова', row('manual'));
      await expect(send).toBeDisabled();
      await row('manual').getByRole('textbox').fill('Шаблон уже доступен в редакции.');
      await send.click();
      await expect(row('manual')).toHaveCount(0);
      const result = actions('/threads/manual/reply').at(-1).body;
      assert.equal(result.text, 'Шаблон уже доступен в редакции.');
      assert.equal(result.expectedCommentHash, 'hash-manual');
      assert.match(result.idempotencyKey, /^[0-9a-f-]{36}$/);
    });
    await check('Unsupported platform offers manual assistance and no send', async () => {
      await expect(row('assist')).toContainText(c('unavailable'));
      await expect(row('assist').getByRole('link', { name: c('open') })).toHaveAttribute('href', 'https://example.invalid/comments/assist');
      await open('assist', 'Михаил Петров');
      await expect(row('assist').getByRole('textbox')).toHaveCount(0);
      await expect(button(c('send') + ' · Михаил Петров')).toHaveCount(0);
      assert.equal(actions('/threads/assist/reply').length, 0);
      await overview();
    });
    await check('Failed delivery stays visible and reports failure, not success', async () => {
      await button(c('send') + ' · Ольга Морозова', row('failed')).click();
      await expect(screen.getByRole('alert')).toContainText(c('failed'));
      await expect(row('failed')).toContainText(c('failed'));
      assert.equal(fixture.getWorkspace().threads.find((thread) => thread.id === 'failed').status, 'ERROR');
      assert.equal(actions('/drafts/draft-failed/send').length, 1);
    });
    await check('Uncertain delivery blocks resending and reconciliation restores confirmed state', async () => {
      await button(c('send') + ' · Иван Волков', row('uncertain')).click();
      await expect(row('uncertain')).toContainText(c('uncertain'));
      await expect(button(c('send') + ' · Иван Волков', row('uncertain'))).toHaveCount(0);
      await button(c('reconcile'), row('uncertain')).click();
      await expect(row('uncertain')).toHaveCount(0);
      assert.equal(actions('/drafts/draft-uncertain/send').length, 1);
      assert.equal(actions('/deliveries/delivery-uncertain/reconcile').length, 1);
    });
    await check('High-risk lead requires affirmative confirmation before sending', async () => {
      await expect(row('lead')).toContainText(c('check'));
      await expect(button(c('send') + ' · Анна Кузьмина', row('lead'))).toHaveCount(0);
      await open('lead', 'Анна Кузьмина');
      await button(c('send') + ' · Анна Кузьмина').click();
      await expect(dialogue()).toContainText('Анна Кузьмина');
      await button(t('cancel'), dialogue()).click();
      await expect(dialogue()).toHaveCount(0);
      assert.equal(actions('/drafts/draft-lead/send').length, 0);
      await overview();
    });
    await check('Mark read, generate an AI draft against the mock, and skip', async () => {
      await open('read', 'Елена Попова');
      await button(t('more_actions')).click();
      await button(c('read'),dialogue()).click();
      await expect(dialogue()).toHaveCount(0);
      await expect(button(c('read'))).toHaveCount(0);
      await button(c('generate')).click();
      await expect(row('read').getByRole('textbox')).toHaveValue('Вот ссылка на материалы редакции.');
      assert.equal(actions('/threads/read/read').length, 1);
      assert.equal(actions('/threads/read/draft').length, 1);
      await button(c('skip')).click();
      await expect(row('read')).toHaveCount(0);
      assert.equal(actions('/threads/read/skip').length, 1);
      await overview();
    });
    await check('Filter by channel, search, queue and ordering sends actual query parameters', async () => {
      await choose({ channel: 'youtube-channel', queue: 'failures', search: 'Ольга', oldest: true });
      await expect(rows).toHaveCount(1);
      await expect(row('failed')).toBeVisible();
      const request = reads('/threads').at(-1);
      assert.equal(request.query.integrationId, 'youtube-channel');
      assert.equal(request.query.status, 'ERROR');
      assert.equal(request.query.search, 'Ольга');
      assert.equal(request.query.sort, 'oldest');
      await choose({ search: 'несуществующий запрос' });
      await expect(screen.getByText(c('empty'), { exact: true })).toBeVisible();
      await screen.getByRole('button', { name: c('all_scope'), exact: true }).first().click();
      await expect(row('lead')).toBeVisible();
    });
    await check('A Telegram card reaches its exact thread outside the inbox and preserves the overview preference', async () => {
      await overview();
      await start('fixture-owner', 'fixture-org-a', 'dark', '?thread=answered');
      await expect(row('answered')).toBeVisible();
      await expect(rows).toHaveCount(1);
      await button(t('back')).click();
      await expect(button(c('focus'))).toBeVisible();
      await expect(row('answered')).toHaveCount(0);
      await expect(row('lead')).toBeVisible();
    });
    await check('Deep link preserves campaign and publication scope', async () => {
      await start('fixture-owner', 'fixture-org-a', 'dark', '?campaignId=campaign-a&trackedPostId=tracked-a');
      await expect(row('lead')).toBeVisible();
      const request = reads('/threads').at(-1);
      assert.equal(request.query.campaignId, 'campaign-a');
      assert.equal(request.query.trackedPostId, 'tracked-a');
      await screen.getByRole('button', { name: c('all_scope'), exact: true }).click();
      await expect.poll(() => reads('/threads').at(-1).query.campaignId).toBeUndefined();
    });
    await check('Insights creates a content idea and follows the original answered comment', async () => {
      await navigate('insights');
      await expect(screen.getByText('Как посмотреть запись эфира', { exact: true })).toBeVisible();
      await button(insight('save_idea')).click();
      const idea = actions('/ideas').at(-1);
      assert.deepEqual(idea.body.threadIds, ['answered']);
      await expect(screen.getByRole('link', { name: insight('idea_saved') })).toHaveAttribute('href', '/content?tab=leads');
      await screenshot('insights-dark-desktop', 1440, 900, 'dark');
      await button(insight('open_comment')).click();
      await expect(row('answered')).toBeVisible();
      await expect(rows).toHaveCount(1);
      assert.equal(reads('/threads/answered').length > 0, true);
      await button(t('back')).click();
      const leads = screen.getByRole('button', { name: new RegExp(insight('leads')) });
      await leads.click();
      await expect(screen.getByText('Анна Кузьмина', { exact: false }).first()).toBeVisible();
    });
    await check('Calibration exposes correction examples and applies/reverts a fact rule', async () => {
      await navigate('calibration');
      await expect(screen.getByText(insight('evaluated'), { exact: false })).toBeVisible();
      await screen.getByRole('button', { name: /Запись появится завтра/ }).click();
      await expect(screen.getByText('Скоро поделимся!', { exact: true })).toBeVisible();
      await screen.getByRole('radio', { name: insight('fact'), exact: true }).click();
      await screen.getByRole('textbox', { name: insight('instruction'), exact: true }).fill('Ссылку на запись указываем только после публикации.');
      await button(insight('apply_rule')).click();
      await expect(screen.getByText(insight('rule_saved'), { exact: true })).toBeVisible();
      const created = actions('/learning/rules').at(-1).body;
      assert.deepEqual(created, { eventId: 'feedback-edit', integrationId: 'youtube-channel', instruction: 'Ссылку на запись указываем только после публикации.', kind: 'FACT' });
      await screen.getByRole('button', { name: new RegExp(insight('active_rules')) }).click();
      await expect(screen.getByText(created.instruction, { exact: true })).toBeVisible();
      await screenshot('calibration-dark-mobile', 390, 844, 'dark');
      await page.setViewportSize({ width: 1440, height: 900 });
      await button(insight('revert_rule')).click();
      await button(insight('revert_confirm')).click();
      await expect(screen.getByText(created.instruction, { exact: true })).toHaveCount(0);
      assert.equal(actions('/learning/rules').at(-1).body.revert, true);
      assert.equal(fixture.getWorkspace().appliedRules.length, 0);
    });
    await check('Channel and publication settings enforce supported modes and preserve scoped mutation', async () => {
      await navigate('settings');
      await expect(screen.getByRole('heading', { name: setting('channels') })).toBeVisible();
      const short = screen.locator('div:has(> button[aria-expanded])').filter({ has: page.getByText('Короткие видео', { exact: true }) }).first();
      const shortSummary = short.locator('button[aria-expanded]').first();
      const manualStatus = setting('manual_platform');
      await expect(shortSummary).toContainText(manualStatus);
      expect((await shortSummary.innerText()).split(manualStatus)).toHaveLength(2);
      await shortSummary.click();
      const unsupported = short.getByRole('combobox');
      await expect(unsupported).toBeVisible();
      expect((await short.innerText()).split(manualStatus)).toHaveLength(2);
      await expect(unsupported.locator('option[value="AUTOMATIC"]')).toBeDisabled();
      await expect(unsupported.locator('option[value="SEMI_AUTOMATIC"]')).toBeDisabled();
      const edit = screen.locator('div:has(> button[aria-expanded])').filter({ has: page.getByText('Редакция', { exact: true }) }).first();
      await edit.locator('button[aria-expanded]').first().click();
      await edit.getByRole('combobox').selectOption('AUTOMATIC');
      await expect(dialogue()).toBeVisible();
      await button(setting('confirm'), dialogue()).click();
      await expect(screen.getByText(setting('saved'), { exact: true })).toBeVisible();
      assert.deepEqual(actions('/settings').at(-1).body, { mode: 'AUTOMATIC', scopeType: 'CHANNEL', integrationId: 'youtube-channel' });
      await screenshot('settings-dark-desktop', 1440, 900, 'dark');
      await navigate('inbox');
      await open('lead', 'Анна Кузьмина');
      await button(t('more_actions')).click();
      await button(c('post_settings'), dialogue()).click();
      await expect(screen.getByRole('heading', { name: setting('publication') })).toBeVisible();
      await expect(screen.getByText('Как устроен наш редакционный процесс', { exact: true })).toBeVisible();
      const publication = screen.locator('section').filter({ has: page.getByRole('heading', { name: setting('publication') }) }).first();
      await publication.getByRole('combobox').selectOption('MANUAL');
      await expect(dialogue()).toBeVisible();
      await button(setting('confirm'), dialogue()).click();
      await expect(screen.getByText(setting('saved'), { exact: true })).toBeVisible();
      assert.deepEqual(actions('/settings').at(-1).body, { mode: 'MANUAL', scopeType: 'PUBLICATION', integrationId: 'youtube-channel', trackedPostId: 'tracked-a' });
    });
    await check('Emergency workspace pause and confirmed resume reach the correct REST endpoints', async () => {
      await button(setting('pause')).first().click();
      await button(setting('confirm'), dialogue()).click();
      await expect(screen.getByText(setting('paused_globally'), { exact: true })).toBeVisible();
      assert.equal(fixture.getWorkspace().globalPaused, true);
      await button(setting('resume')).first().click();
      await button(setting('confirm'), dialogue()).click();
      await expect(screen.getByText(setting('pause_hint'), { exact: true })).toBeVisible();
      assert.equal(fixture.getWorkspace().globalPaused, false);
      assert.equal(actions('/automation/pause').length, 1);
      assert.equal(actions('/automation/resume').length, 1);
    });
    await check('Reader sees comments and reports but cannot send, create ideas or change settings', async () => {
      await start('fixture-reader');
      await expect(screen.getByText(c('read_only'), { exact: true })).toBeVisible();
      await expect(screen.getByRole('textbox')).toHaveCount(0);
      await navigate('insights');
      await expect(screen.getByText('Как посмотреть запись эфира', { exact: true })).toBeVisible();
      await expect(button(insight('save_idea'))).toHaveCount(0);
      await navigate('settings');
      await expect(screen.getByText(setting('read_only'), { exact: true })).toBeVisible();
      await expect(button(setting('pause'))).toHaveCount(0);
      await expect(screen.getByRole('combobox').first()).toBeDisabled();
      assert.equal(actions().filter((entry) => entry.auth === 'fixture-reader').length, 0);
    });
    await check('Editor may reply and sync but cannot administer channel settings', async () => {
      await start('fixture-editor');
      await expect(row('skip').getByRole('textbox')).toBeVisible();
      await navigate('settings');
      await expect(screen.getByRole('combobox').first()).toBeDisabled();
      await expect(button(setting('pause'))).toHaveCount(0);
      const edit = screen.locator('div:has(> button[aria-expanded])').filter({ has: page.getByText('Редакция', { exact: true }) }).first();
      await edit.locator('button[aria-expanded]').first().click();
      await button(setting('sync'), edit).click();
      await expect(screen.getByText(setting('saved'), { exact: true })).toBeVisible();
      assert.deepEqual(actions('/sync').at(-1).body, { integrationId: 'youtube-channel' });
      assert.equal(actions('/sync').at(-1).auth, 'fixture-editor');
    });
    await check('Archive an exact selection across pages, keep recent threads and restore one', async () => {
      const workspace = fixture.getWorkspace();
      const source = workspace.threads.find(thread => thread.id === 'skip');
      workspace.threads = Array.from({length:58}, (_,i) => ({
        ...source, id:'batch-' + i, status:'NEW', unanswered:true, drafts:[], deliveries:[],
        latestCommentAt: i < 4 ? '2024-12-01T10:00:00Z' : '2022-10-12T10:00:00Z',
        latestCommentHash:'hash-' + i, latestCommentText:'Можно ли посмотреть запись встречи № ' + (i+1) + '?',
      }));
      const openBatch = async () => {
        await button(c('inbox')).click();
        await button(c('archive'),dialogue()).click();
        await dialogue().getByLabel(t('select_channel_first')).selectOption('youtube-channel');
        await dialogue().getByLabel(c('archive_before')).fill('2024-01-01');
        await expect(dialogue().getByRole('checkbox')).toHaveCount(54);
      };
      for (const theme of ['light','dark']) {
        await start('fixture-editor','fixture-org-a',theme);
        await overview();
        await expect(rows).toHaveCount(30);
        await openBatch();
        await screenshot('archive-' + theme + '-desktop',1440,900,theme);
        await screenshot('archive-' + theme + '-mobile',390,844,theme);
        const dialog = dialogue();
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.ok(await dialog.locator('label:has(input[type="checkbox"])').evaluateAll(labels =>
          labels.every(label => label.scrollHeight <= label.clientHeight + 1)));
        await dialog.getByRole('checkbox').first().uncheck();
        await expect(button(c('archive_confirm') + ' (53)',dialog)).toBeVisible();
        assert.equal(actions('/threads/archive').length,0);
        if (theme === 'light') await page.keyboard.press('Escape');
      }
      await dialogue().getByRole('checkbox').first().check();
      await button(c('archive_confirm') + ' (54)',dialogue()).click();
      await expect(rows).toHaveCount(4);
      assert.equal(actions('/threads/archive').length,1);
      assert.equal(actions('/threads/archive')[0].body.threads.length,54);
      await navigate('skipped');
      await expect(rows).toHaveCount(30);
      await button(c('restore'),row('batch-4')).click();
      await expect(row('batch-4')).toHaveCount(0);
      await navigate('inbox');
      await expect(rows).toHaveCount(5);
      await expect(row('batch-4')).toBeVisible();
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(consoleErrors, []);
    assert.deepEqual(fixture.unexpected, []);
    const receipt = { status: 'PASS', boundary: 'Actual local Next React route; all REST calls intercepted by a synthetic in-memory fixture, nonlocal browser requests blocked.', results, screenshots, pageErrors: errors, consoleErrors, blockedOrigins: [...new Set(fixture.blocked)], unexpected: fixture.unexpected, operations: fixture.operations };
    fs.writeFileSync(path.join(output, 'browser-acceptance.json'), JSON.stringify(receipt, null, 2));
    process.stdout.write('PASS ' + results.length + ' checks; ' + screenshots.length + ' screenshots\n');
  } catch (error) {
    await page.screenshot({ path: path.join(output, 'browser-failure.png') }).catch(() => undefined);
    fs.writeFileSync(path.join(output, 'browser-failure.txt'), await page.locator('body').innerText().catch(() => 'No rendered body'));
    const failure = JSON.stringify({ status: 'FAIL', results, screenshots, error: error.message, pageErrors: errors, consoleErrors, operations: fixture.operations, unexpected: fixture.unexpected, blocked: fixture.blocked }, null, 2);
    fs.writeFileSync(path.join(output, 'browser-failure.json'), failure);
    fs.writeFileSync(path.join(output, 'browser-acceptance.json'), failure);
    throw error;
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
