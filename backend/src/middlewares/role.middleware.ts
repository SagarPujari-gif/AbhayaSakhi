import { Request, Response, NextFunction } from 'express';
import { findUserById, UserRole, UserRow } from '../models/user.model';

/**
 * Reusable Role-Based Access Control (RBAC) middleware.
 * 
 * Verifies that the authenticated user possesses one of the required roles.
 * Resolves the user fresh from the database by UUID to guarantee instantaneous
 * permission revocation without relying on stale token payloads.
 * 
 * Rejects unauthorized requests with HTTP 403 Forbidden.
 */
export const requireRole = (allowedRoles: UserRole | UserRole[]) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = (req as any).userId as string | undefined;

      if (!userId) {
        res.status(401).json({
          status: 'error',
          error: 'Authentication required. No user context found.',
        });
        return;
      }

      const user: UserRow | null = await findUserById(userId);

      if (!user) {
        res.status(401).json({
          status: 'error',
          error: 'User account not found or has been removed.',
        });
        return;
      }

      // Attach fresh user record to request for downstream handlers
      (req as any).currentUser = user;

      const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];

      if (!roles.includes(user.role)) {
        res.status(403).json({
          status: 'error',
          error: 'Access denied. You do not have permission to access this resource.',
        });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
};
