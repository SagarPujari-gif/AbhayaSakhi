import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/role.middleware';
import {
  getAdminUsers,
  updateUserRoleByAdmin,
} from '../controllers/admin.controller';

const router = Router();

// All admin endpoints require authentication and strictly ADMIN privileges
router.use(requireAuth);
router.use(requireRole(['ADMIN']));

// GET /api/admin/users
router.get('/users', getAdminUsers);

// PATCH /api/admin/users/:id/role
router.patch('/users/:id/role', updateUserRoleByAdmin);

export default router;
