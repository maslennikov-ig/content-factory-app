import { Global, Module } from '@nestjs/common';
import { ElevenLabsClientAdapter } from './elevenlabs.client';
import { ElevenLabsService } from './elevenlabs.service';
import { ElevenLabsReelNarrationService } from './elevenlabs-reel-narration.service';
import { ELEVENLABS_CLIENT_PORT } from './elevenlabs.types';

@Global()
@Module({
  providers: [
    ElevenLabsClientAdapter,
    { provide: ELEVENLABS_CLIENT_PORT, useExisting: ElevenLabsClientAdapter },
    ElevenLabsService,
    ElevenLabsReelNarrationService,
  ],
  exports: [
    ELEVENLABS_CLIENT_PORT,
    ElevenLabsClientAdapter,
    ElevenLabsService,
    ElevenLabsReelNarrationService,
  ],
})
export class ElevenLabsModule {}
