const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const integrationUpdate = jest.fn();

const { IntegrationRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts',
  {
    '@contentfactory/nestjs-libraries/database/prisma/prisma.service': {
      PrismaRepository: class {},
    },
    '@contentfactory/nestjs-libraries/upload/upload.factory': {
      UploadFactory: {
        createStorage: () => ({ uploadSimple: jest.fn() }),
      },
    },
    '@contentfactory/nestjs-libraries/dtos/integrations/integration.time.dto': {
      IntegrationTimeDto: class {},
    },
    '@contentfactory/nestjs-libraries/dtos/plugs/plug.dto': {
      PlugDto: class {},
    },
    '@contentfactory/nestjs-libraries/services/make.is': {
      makeId: () => 'generated-id',
    },
    '@contentfactory/nestjs-libraries/integrations/social/credential-families':
      loadTypeScriptModule(
        'libraries/nestjs-libraries/src/integrations/social/credential-families.ts'
      ),
  }
);

const repository = new IntegrationRepository(
  { model: { integration: { update: integrationUpdate } } },
  {},
  {},
  {},
  {},
  {}
);

describe('per-channel content language persistence', () => {
  beforeEach(() => {
    integrationUpdate.mockReset();
    integrationUpdate.mockResolvedValue({
      id: 'channel-1',
      contentLanguage: 'ru',
    });
  });

  test('updates only a channel owned by the current organization', async () => {
    await repository.updateContentLanguage('organization-1', 'channel-1', 'ru');

    expect(integrationUpdate).toHaveBeenCalledWith({
      where: {
        id: 'channel-1',
        organizationId: 'organization-1',
      },
      data: {
        contentLanguage: 'ru',
      },
      select: {
        id: true,
        contentLanguage: true,
      },
    });
  });
});
