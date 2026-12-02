import { Router } from 'express';
import { getHealth, getDbHealth } from '../controllers/health.controller';

const router = Router();

// GET /api/health -> confirms API service status
router.get('/', getHealth);

// GET /api/health/db -> performs live PostgreSQL query test
router.get('/db', getDbHealth);

export default router;
