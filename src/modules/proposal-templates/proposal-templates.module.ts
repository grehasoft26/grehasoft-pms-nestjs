import { Module } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { ProposalTemplatesController } from './proposal-templates.controller';
import { ProposalTemplatesService } from './proposal-templates.service';

// No onModuleInit: templates are never seeded automatically.
@Module({
  controllers: [ProposalTemplatesController],
  providers: [ProposalTemplatesService, PrismaService],
  exports: [ProposalTemplatesService],
})
export class ProposalTemplatesModule {}
