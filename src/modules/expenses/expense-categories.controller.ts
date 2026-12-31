import { Controller, Get, Post, Put, Patch, Delete, Param, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { ExpensesService } from './expenses.service';
import { CreateExpenseCategoryDto } from './dto/create-expense-category.dto';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';

@Controller('api/v1/expense-categories')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ExpenseCategoriesController {
  constructor(private readonly expensesService: ExpensesService) {}

  // RBAC Phase 6.7: MANAGE_EXPENSES controls Expense Categories; MANAGE_SETTINGS no longer grants any of these
  // routes. The list also stays readable with VIEW_EXPENSES: the expense list's category filter and labels use it.
  @Get()
  @Permissions('VIEW_EXPENSES', 'MANAGE_EXPENSES')
  async findAll() {
    return this.expensesService.findAllCategories();
  }

  @Post()
  @Permissions('MANAGE_EXPENSES')
  async create(@Body() dto: CreateExpenseCategoryDto) {
    return this.expensesService.createCategory(dto);
  }

  // One HTTP method per handler: stacked @Put/@Patch on a single method registered only PUT (the decorator applied
  // last wins), so the frontend's PATCH (services/expensesApi.ts) got 404. PUT is kept for compatibility; both call
  // the same unchanged service update with the same DTO and permission.
  @Put([':id', ':id/'])
  @Permissions('MANAGE_EXPENSES')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateExpenseCategoryDto,
  ) {
    return this.expensesService.updateCategory(id, dto);
  }

  @Patch([':id', ':id/'])
  @Permissions('MANAGE_EXPENSES')
  async partialUpdate(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateExpenseCategoryDto,
  ) {
    return this.expensesService.updateCategory(id, dto);
  }

  @Delete([':id', ':id/'])
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions('MANAGE_EXPENSES')
  async remove(@Param('id', ParseIntPipe) id: number) {
    return this.expensesService.deleteCategory(id);
  }
}
