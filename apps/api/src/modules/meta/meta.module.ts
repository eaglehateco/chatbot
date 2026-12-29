import { Module } from '@nestjs/common';
import { StaffInboundModule } from '../../common/staff-inbound';
import { MetaController } from './meta.controller';

@Module({ imports: [StaffInboundModule], controllers: [MetaController] })
export class MetaModule {}
