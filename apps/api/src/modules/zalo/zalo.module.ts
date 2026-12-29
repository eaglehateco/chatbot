import { Module } from '@nestjs/common';
import { StaffInboundModule } from '../../common/staff-inbound';
import { ZaloController } from './zalo.controller';

@Module({ imports: [StaffInboundModule], controllers: [ZaloController] })
export class ZaloModule {}
