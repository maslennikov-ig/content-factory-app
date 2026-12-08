import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { ResultsSyncService } from '@contentfactory/nestjs-libraries/analytics-results/results-sync.service';

@Injectable()
@Activity()
export class PostMetricsSyncActivityV1 {
  constructor(private readonly resultsSync: ResultsSyncService) {}

  @ActivityMethod()
  async syncDuePostMetricsV1() {
    return this.resultsSync.syncDueChannelsAdaptive();
  }

  @ActivityMethod()
  async backfillChannelPostsV1(input: {
    organizationId: string;
    integrationId: string;
  }) {
    return this.resultsSync.syncChannel(
      input.organizationId,
      input.integrationId,
      { forceImport: true, importLimit: 50 }
    );
  }
}
