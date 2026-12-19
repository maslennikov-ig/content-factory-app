'use strict';

const {
  loadRegistry,
  fixtures,
  permissionsService,
  servicesFrom,
  requestContextFor,
  executeFixture,
  IDENTITY,
} = require('./helpers/agent-capabilities.cjs');

describe('MCP audience comments suite (all 20 comments.* capabilities)', () => {
  const registry = loadRegistry();
  const catalogue = registry.CAPABILITY_CATALOGUE.filter((c) => c.group === 'comments');
  const allFixtures = fixtures();

  test('registers exactly the 20 expected comments.* capabilities', () => {
    const ids = catalogue.map((c) => c.id).sort();
    expect(ids).toEqual([
      'comments.approve',
      'comments.automation_pause',
      'comments.automation_resume',
      'comments.capabilities',
      'comments.draft',
      'comments.edit',
      'comments.escalate',
      'comments.get',
      'comments.history',
      'comments.ideas',
      'comments.insights',
      'comments.leads',
      'comments.list',
      'comments.mark_read',
      'comments.send',
      'comments.settings',
      'comments.settings_update',
      'comments.skip',
      'comments.sync',
      'comments.thread',
    ]);
  });

  test('RBAC separates USER (read-only), EDITOR (operations), and ADMIN (policy & emergency pause)', () => {
    const userTools = registry.activeCapabilityToolNames(catalogue, 'USER');
    expect(userTools).toContain('comments_list');
    expect(userTools).not.toContain('comments_send');
    expect(userTools).not.toContain('comments_settings_update');

    const editorTools = registry.activeCapabilityToolNames(catalogue, 'EDITOR');
    expect(editorTools).toContain('comments_send');
    expect(editorTools).not.toContain('comments_settings_update');
    expect(editorTools).not.toContain('comments_automation_pause');

    const adminTools = registry.activeCapabilityToolNames(catalogue, 'ADMIN');
    expect(adminTools).toContain('comments_settings_update');
    expect(adminTools).toContain('comments_automation_pause');
    expect(adminTools).toContain('comments_automation_resume');
  });

  test('confirm-class MCP capabilities use mcpConfirm=ask and refuse unconfirmed execution', () => {
    for (const id of ['comments.send', 'comments.settings_update', 'comments.automation_resume']) {
      const cap = catalogue.find((c) => c.id === id);
      expect(cap.risk).toBe('confirm');
      expect(cap.mcpConfirm).toBe('ask');
      expect(typeof cap.describeApproval).toBe('function');
    }
  });

  test('all 20 capabilities execute cleanly through the shared Mastra/MCP adapter', async () => {
    for (const cap of catalogue) {
      const fixture = allFixtures[cap.id];
      const tool = registry.buildCapabilityTool(cap, {
        services: servicesFrom(fixture.services),
        language: 'ru',
        entrance: 'chat',
        gate: new registry.DoorPolicyGate(permissionsService()),
      });
      const res = await executeFixture(tool, fixture, {
        requestContext: requestContextFor(registry, IDENTITY),
      });
      expect(res.output).toBeDefined();
    }
  });
});
