import { Module } from '@nestjs/common';
import { LeaveController } from './leave.controller';
import { LeaveService } from './leave.service';

/** Employee leave: applied from the Desktop Tracker, reviewed in the PMS (MANAGE_LEAVE). Exported for a future report. */
@Module({
  controllers: [LeaveController],
  providers: [LeaveService],
  exports: [LeaveService],
})
export class LeaveModule {}
