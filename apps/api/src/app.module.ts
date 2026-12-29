import { DynamicModule, Module } from '@nestjs/common';
import { WidgetModule } from './modules/widget/widget.module';
import { LeadsModule } from './modules/leads/leads.module';
import { ChatModule } from './modules/chat/chat.module';
import { OrchestratorModule } from './modules/orchestrator/orchestrator.module';
import { RetrievalModule } from './modules/retrieval/retrieval.module';
import { LlmModule } from './modules/llm/llm.module';
import { HandoffModule } from './modules/handoff/handoff.module';
import { MetaModule } from './modules/meta/meta.module';
import { ZaloModule } from './modules/zalo/zalo.module';
import { ProfileModule } from './modules/profile/profile.module';
import { HealthModule } from './modules/health/health.module';
import type { HealthProbes } from './modules/health/health.probes';

@Module({})
export class AppModule {
  static forRoot(probes: HealthProbes): DynamicModule {
    return {
      module: AppModule,
      imports: [
        HealthModule.forRoot(probes),
        WidgetModule,
        LeadsModule,
        ChatModule,
        OrchestratorModule,
        RetrievalModule,
        LlmModule,
        HandoffModule,
        MetaModule,
        ZaloModule,
        ProfileModule,
      ],
    };
  }
}
