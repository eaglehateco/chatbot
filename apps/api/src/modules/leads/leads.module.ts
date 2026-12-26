import { Module } from '@nestjs/common';
import type { Logger } from 'pino';
import { SECURITY_TOKENS, SecurityCommonModule } from '../../common/auth';
import {
  FakeCaptchaVerifier,
  TurnstileCaptchaVerifier,
  type CaptchaVerifier,
} from './captcha.verifier';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { SessionsController } from './sessions.controller';

@Module({
  imports: [SecurityCommonModule],
  controllers: [LeadsController, SessionsController],
  providers: [
    {
      provide: SECURITY_TOKENS.CAPTCHA_VERIFIER,
      inject: [SECURITY_TOKENS.LOGGER],
      useFactory: (logger: Logger): CaptchaVerifier => {
        const secret = process.env['TURNSTILE_SECRET']?.trim();
        if (secret) {
          return new TurnstileCaptchaVerifier({ secretKey: secret, logger });
        }
        if (process.env['NODE_ENV'] === 'production') {
          // Fail closed in production if TURNSTILE_SECRET is missing
          return new FakeCaptchaVerifier({ alwaysFail: true });
        }
        return new FakeCaptchaVerifier({ requireToken: false });
      },
    },
    LeadsService,
  ],
  exports: [LeadsService],
})
export class LeadsModule {}
