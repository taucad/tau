import { Module } from '@nestjs/common';
import { ConversationAllowance } from '#api/voice/conversation-allowance.service.js';
import { ConversationGateway } from '#api/voice/conversation.gateway.js';
import { ConversationService, conversationDialKey, dialOpenAi } from '#api/voice/conversation.service.js';
import { OpenAiTranscriptionProvider } from '#api/voice/openai-transcription.provider.js';
import { VoiceController } from '#api/voice/voice.controller.js';
import { VoiceService } from '#api/voice/voice.service.js';
import { transcriptionProvidersKey } from '#api/voice/voice.types.js';

@Module({
  controllers: [VoiceController],
  providers: [
    OpenAiTranscriptionProvider,
    {
      provide: transcriptionProvidersKey,
      useFactory: (openAi: OpenAiTranscriptionProvider) => [openAi],
      inject: [OpenAiTranscriptionProvider],
    },
    VoiceService,
    ConversationAllowance,
    ConversationService,
    { provide: conversationDialKey, useValue: dialOpenAi },
    ConversationGateway,
  ],
})
export class VoiceModule {}
