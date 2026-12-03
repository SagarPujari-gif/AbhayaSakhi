import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { sanitizeDbErrorMessage } from '../config/database';
import { env } from '../config/env';

/**
 * 404 Handler for undefined routes.
 */
export const notFoundHandler = (req: Request, res: Response): void => {
  res.status(404).json({
    status: 'error',
    error: 'Route not found',
    path: req.originalUrl,
  });
};

/**
 * Global centralized error handling middleware.
 * Prevents stack trace leaks in non-development environments.
 */
export const errorHandler = (
  err: any,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  // Handle Zod Schema Validation Errors
  if (err instanceof ZodError) {
    res.status(400).json({
      status: 'error',
      error: 'Validation failed',
      details: err.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }

  // General server errors
  const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : 500;
  const sanitizedMessage = sanitizeDbErrorMessage(err) || 'Internal Server Error';
  const safeMessage =
    statusCode >= 500 && env.NODE_ENV !== 'development'
      ? 'An unexpected internal error occurred. Please try again later.'
      : sanitizedMessage;

  console.error(`💥 [Error] ${err?.name || 'ServerError'}:`, sanitizedMessage);

  res.status(statusCode).json({
    status: 'error',
    error: safeMessage,
    ...(env.NODE_ENV === 'development' && err?.stack ? { stack: err.stack } : {}),
  });
};
