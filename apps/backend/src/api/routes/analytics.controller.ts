import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@contentfactory/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@contentfactory/nestjs-libraries/user/user.from.request';
import { ApiTags } from '@nestjs/swagger';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import {
  PlanAheadDto,
  ProductionAnalyticsDto,
} from '@contentfactory/nestjs-libraries/dtos/analytics/production.analytics.dto';
import {
  CreatePieceFromResultDto,
  CreateTrackedLinkDto,
  LinkReleasePostDto,
  MergeReleasePostsDto,
  ResultsInsightsQueryDto,
  ResultsOverviewQueryDto,
  ResultsPostsQueryDto,
  SyncWorkspaceChannelsDto,
  UnlinkReleasePostDto,
  UpdateWorkspaceLinkSettingsDto,
} from '@contentfactory/nestjs-libraries/dtos/analytics/results.analytics.dto';
import { ResultsDashboardService } from '@contentfactory/nestjs-libraries/analytics-results/results-dashboard.service';
import { ResultsSyncService } from '@contentfactory/nestjs-libraries/analytics-results/results-sync.service';
import { TrackedLinksService } from '@contentfactory/nestjs-libraries/analytics-results/tracked-links.service';
import { CheckPolicies } from '@contentfactory/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@contentfactory/backend/services/auth/permissions/permission.exception.class';

@ApiTags('Analytics')
@Controller('/analytics')
export class AnalyticsController {
  constructor(
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _resultsDashboard: ResultsDashboardService,
    private _resultsSync: ResultsSyncService,
    private _trackedLinks: TrackedLinksService
  ) {}

  @Get('/overview')
  async getResultsOverview(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ResultsOverviewQueryDto
  ) {
    return this._resultsDashboard.getOverview(org.id, query);
  }

  @Get('/posts')
  async getResultsPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ResultsPostsQueryDto
  ) {
    return this._resultsDashboard.getPosts(org.id, query);
  }

  @Get('/releases')
  async getResultsReleases(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ResultsPostsQueryDto
  ) {
    return this._resultsDashboard.getReleases(org.id, query);
  }

  @Get('/insights')
  async getResultsInsights(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ResultsInsightsQueryDto
  ) {
    return this._resultsDashboard.getInsights(org.id, query);
  }

  @Get('/health')
  async getResultsHealth(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ResultsOverviewQueryDto
  ) {
    return this._resultsDashboard.getHealth(org.id, query);
  }

  @Get('/links')
  async getTrackedLinks(@GetOrgFromRequest() org: Organization) {
    const links = await this._trackedLinks.getOrganizationLinksStatistics(org.id);
    return { links };
  }

  @Get('/links/settings')
  async getTrackedLinksSettings(@GetOrgFromRequest() org: Organization) {
    return this._trackedLinks.getWorkspaceLinkSettings(org.id);
  }

  @Post('/links/settings')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async updateTrackedLinksSettings(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UpdateWorkspaceLinkSettingsDto
  ) {
    return this._trackedLinks.updateWorkspaceLinkSettings(org.id, body);
  }

  @Post('/links')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  async createTrackedLink(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CreateTrackedLinkDto
  ) {
    return this._trackedLinks.createTrackedLink(org.id, body);
  }

  @Post('/channels/sync-all')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async syncAllChannelsNow(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SyncWorkspaceChannelsDto = {}
  ) {
    return this._resultsSync.syncWorkspaceChannels(org.id, {
      onlyStale: Boolean(body?.onlyStale),
    });
  }

  @Post('/channels/:integrationId/sync')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async syncChannelNow(
    @GetOrgFromRequest() org: Organization,
    @Param('integrationId') integrationId: string
  ) {
    return this._resultsSync.syncChannel(org.id, integrationId, {
      forceImport: true,
      importLimit: 40,
    });
  }

  @Post('/releases/merge')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async mergeReleasePosts(
    @GetOrgFromRequest() org: Organization,
    @Body() body: MergeReleasePostsDto
  ) {
    return this._resultsDashboard.mergePostsIntoRelease(org.id, body);
  }

  @Post('/releases/unlink')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async unlinkReleasePost(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UnlinkReleasePostDto
  ) {
    return this._resultsDashboard.unlinkPostFromRelease(
      org.id,
      body.trackedPostId
    );
  }

  @Post('/releases/link')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async linkReleasePost(
    @GetOrgFromRequest() org: Organization,
    @Body() body: LinkReleasePostDto
  ) {
    return this._resultsDashboard.linkPostToRelease(org.id, body);
  }

  @Post('/republish-piece')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.POSTS_PER_MONTH],
    [AuthorizationActions.Create, Sections.EDITOR]
  )
  async createPieceFromResult(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: CreatePieceFromResultDto
  ) {
    return this._resultsDashboard.createPieceFromResult(
      org.id,
      user.id,
      body
    );
  }

  @Get('/production')
  async getProductionAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ProductionAnalyticsDto
  ) {
    return this._postsService.getProductionAnalytics(
      org.id,
      query.days,
      query.integrationId
    );
  }

  /**
   * The plan ahead for the calendar header (`97dq.59`; counts in posts since `97dq.73`, `plan-ahead/v2`).
   * Read-only and without a policy: any member of the workspace reads it; the organisation comes from the
   * request. Declared before `/:integration`, which would otherwise take it.
   */
  @Get('/ahead')
  async getPlanAhead(
    @GetOrgFromRequest() org: Organization,
    @Query() query: PlanAheadDto
  ) {
    return this._postsService.getPlanAhead(org.id, query);
  }

  @Get('/:integration')
  async getIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    return this._integrationService.checkAnalytics(org, integration, date);
  }

  @Get('/post/:postId')
  async getPostAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string,
    @Query('date') date: string
  ) {
    return this._postsService.checkPostAnalytics(org.id, postId, +date);
  }
}
