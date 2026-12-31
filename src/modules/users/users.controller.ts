import { Controller, Get, Post, Patch, Delete, Param, Query, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus, UseInterceptors, UploadedFile } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';

@Controller('api/v1/users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(@CurrentUser() user: any) {
    return this.usersService.getMe(user);
  }

  @Get('profile')
  @UseGuards(JwtAuthGuard)
  async getProfile(@CurrentUser() user: any) {
    return this.usersService.getMe(user);
  }

  @Patch('profile')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('profile_photo'))
  async updateProfile(
    @CurrentUser() user: any,
    @Body() body: any,
    @UploadedFile() file?: any,
  ) {
    return this.usersService.updateProfile(user, body, file);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async changePassword(@CurrentUser() user: any, @Body() body: any) {
    return this.usersService.changePassword(user, body);
  }

  // Project Manager picker of the project create/edit form: same permission as saving a project
  @Get('project-managers')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_PROJECTS')
  async getProjectManagers() {
    return this.usersService.findProjectManagers();
  }

  // Lead assignee picker of the Leads page (RBAC Phase 6.7): same permission as assigning a lead, minimal
  // fields only; the user list below keeps requiring MANAGE_USERS. Declared before ':id'. No @ClientAccess.
  @Get('lead-assignees')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_LEADS')
  async getLeadAssignees() {
    return this.usersService.findLeadAssignees();
  }

  @Get()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_USERS')
  async findAll(@Query() query: any) {
    return this.usersService.findAll(query);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_USERS')
  async findOne(@Param('id', ParseIntPipe) id: number) {
    return this.usersService.findOne(id);
  }

  @Post()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_USERS')
  async create(@CurrentUser() reqUser: any, @Body() body: any) {
    return this.usersService.create(reqUser, body);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_USERS')
  async update(
    @CurrentUser() reqUser: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ) {
    return this.usersService.update(reqUser, id, body);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_USERS')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() reqUser: any, @Param('id', ParseIntPipe) id: number) {
    return this.usersService.remove(reqUser, id);
  }
}
