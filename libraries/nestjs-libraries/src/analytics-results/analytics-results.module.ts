import { Global, Module } from '@nestjs/common';
import { ResultsDashboardService } from './results-dashboard.service';
import { AnalyticsResultsRepository } from './results.repository';
import { ResultsSyncService } from './results-sync.service';
import { TrackedLinksRepository } from './tracked-links.repository';
import { TrackedLinksService } from './tracked-links.service';

@Global()
@Module({
  providers: [
    AnalyticsResultsRepository,
    TrackedLinksRepository,
    ResultsSyncService,
    ResultsDashboardService,
    TrackedLinksService,
  ],
  exports: [
    AnalyticsResultsRepository,
    TrackedLinksRepository,
    ResultsSyncService,
    ResultsDashboardService,
    TrackedLinksService,
  ],
})
export class AnalyticsResultsModule {}
