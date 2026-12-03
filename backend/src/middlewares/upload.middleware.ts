import path from 'path';
import multer, { FileFilterCallback } from 'multer';
import { Request, Response, NextFunction } from 'express';

// Legacy local avatar directory used only for backfill migration of existing photos
export const AVATARS_UPLOAD_DIR = path.resolve(__dirname, '../../uploads/avatars');

export type AllowedAvatarMime = 'image/jpeg' | 'image/png' | 'image/webp';

// Allowed MIME types and extensions
const ALLOWED_MIME_TYPES = new Set<string>(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_EXTENSIONS = new Set<string>(['.jpg', '.jpeg', '.png', '.webp']);

// Maximum file size: 1 MB (aligned with Neon PostgreSQL Free tier BYTEA quota)
export const MAX_FILE_SIZE_BYTES = 1 * 1024 * 1024;

/**
 * Inspect buffer magic bytes to verify genuine JPEG, PNG, or WebP image data.
 * Prevents spoofed extensions/MIME headers or corrupted empty payloads.
 */
export const detectImageMimeFromBuffer = (buffer: Buffer | undefined | null): AllowedAvatarMime | null => {
  if (!buffer || buffer.length < 12) {
    return null;
  }

  // JPEG signature: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP signature: "RIFF" (0-3) and "WEBP" (8-11)
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }

  return null;
};

/**
 * In-memory storage for Multer so avatars never touch ephemeral container disks.
 */
const storage = multer.memoryStorage();

/**
 * File filter rejecting non-image MIME types and invalid extensions upfront.
 */
const fileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
): void => {
  const ext = path.extname(file.originalname).toLowerCase();

  if (!ALLOWED_MIME_TYPES.has(file.mimetype) || !ALLOWED_EXTENSIONS.has(ext)) {
    cb(new Error('Invalid file type. Only JPEG, PNG, and WebP images are allowed.'));
    return;
  }

  cb(null, true);
};

export const uploadAvatar = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
  fileFilter,
});

/**
 * Inspects uploaded in-memory file magic bytes and size to verify genuine image content.
 */
export const validateImageContent = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.file) {
    return next();
  }

  const buffer = req.file.buffer;
  if (!buffer || buffer.length === 0) {
    res.status(400).json({
      status: 'error',
      error: 'Uploaded image file is empty.',
    });
    return;
  }

  if (buffer.length > MAX_FILE_SIZE_BYTES) {
    res.status(400).json({
      status: 'error',
      error: 'File size exceeds 1 MB limit. Please upload a smaller image.',
    });
    return;
  }

  const detectedMime = detectImageMimeFromBuffer(buffer);
  if (!detectedMime) {
    res.status(400).json({
      status: 'error',
      error: 'Invalid file content. The uploaded file does not match genuine JPEG, PNG, or WebP image data.',
    });
    return;
  }

  (req as any).validatedAvatarMime = detectedMime;
  next();
};

/**
 * Handle Multer errors gracefully with clean error messages and status 400.
 */
export const handleUploadError = (
  err: any,
  _req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(400).json({
        status: 'error',
        error: 'File size exceeds 1 MB limit. Please upload a smaller image.',
      });
      return;
    }
    res.status(400).json({
      status: 'error',
      error: `File upload error: ${err.message}`,
    });
    return;
  }

  if (err) {
    res.status(400).json({
      status: 'error',
      error: err.message || 'File upload failed.',
    });
    return;
  }

  next();
};
