import { Controller, Get, Post, Patch, Delete, Param, Query, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { DepartmentsService } from './departments.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';

/**
 * Department management (RBAC Phase 3): writes need MANAGE_DEPARTMENTS. Reads also accept MANAGE_USERS,
 * which the user forms need for their department picker. Department data and operations are unchanged.
 */
const DEPARTMENT_READ_PERMISSIONS = ['MANAGE_DEPARTMENTS', 'MANAGE_USERS'] as const;
const DEPARTMENT_WRITE_PERMISSION = 'MANAGE_DEPARTMENTS';

@Controller('api/v1/departments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DepartmentsController {
  constructor(private readonly departmentsService: DepartmentsService) {}

  @Get()
  @Permissions(...DEPARTMENT_READ_PERMISSIONS)
  async findAll(@Query() query: { all?: string }) {
    return this.departmentsService.findAll(query);
  }

  @Get(':id')
  @Permissions(...DEPARTMENT_READ_PERMISSIONS)
  async findOne(@Param('id', ParseIntPipe) id: number) {
    return this.departmentsService.findOne(id);
  }

  @Post()
  @Permissions(DEPARTMENT_WRITE_PERMISSION)
  async create(@Body() body: any) {
    return this.departmentsService.create(body);
  }

  @Patch(':id')
  @Permissions(DEPARTMENT_WRITE_PERMISSION)
  async update(@Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.departmentsService.update(id, body);
  }

  @Delete(':id')
  @Permissions(DEPARTMENT_WRITE_PERMISSION)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number) {
    return this.departmentsService.remove(id);
  }
}
