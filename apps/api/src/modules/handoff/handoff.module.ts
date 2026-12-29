import { Module } from '@nestjs/common';
import { DI_TOKENS, type Clock, type HandoffService } from '@app/shared-types';
import { TicketService } from '@app/handoff';
import { SECURITY_TOKENS, SecurityCommonModule } from '../../common/auth';

function positiveInt(name: string): number | undefined {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** T09 injects `DI_TOKENS.HANDOFF_SERVICE` and calls createTicket() in the chat transaction. */
@Module({
  imports: [SecurityCommonModule],
  providers: [
    {
      provide: DI_TOKENS.HANDOFF_SERVICE,
      inject: [SECURITY_TOKENS.CLOCK],
      useFactory: (clock: Clock): HandoffService =>
        new TicketService({
          clock,
          mergeWindowMin: positiveInt('HANDOFF_MERGE_WINDOW_MIN'),
          maxPerCustomerPerHour: positiveInt('HANDOFF_MAX_PER_CUSTOMER_PER_HOUR'),
        }),
    },
  ],
  exports: [DI_TOKENS.HANDOFF_SERVICE],
})
export class HandoffModule {}
