import { Module } from '@nestjs/common';
import { SecurityCommonModule } from '../../common/auth';
import { WidgetController } from './widget.controller';

@Module({
  imports: [SecurityCommonModule],
  controllers: [WidgetController],
})
export class WidgetModule {}
