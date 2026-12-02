import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer, { FileFilterCallback } from 'multer';
import { Request, Response, NextFunction } from 'express';

// Target directory for profile avatar images
export const AVATARS_UPLOAD_DIR = path.resolve(__dirname, '../../uploads/avatars');

// Ensure upload directory exists safely on startup
if (!fs.existsSync(AVATARS_UPLOAD_DIR)) {
  fs.mkdirSync(AVATARS_UPLOAD_DIR, { recursive: true });
}

// Allowed MIME types and extensions
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

// Maximum file size: 5 MB
export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

/**
 * Disk storage configuration with safe unique filename generation.
 * Strips client-provided pathing and prevents path traversal attacks.
 */
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, AVATARS_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname).toLowerCase();
    const ext = ALLOWED_EXTENSIONS.has(rawExt) ? rawExt : '.jpg';
    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}`;
    cb(null, `avatar-${uniqueSuffix}${ext}`);
  },
});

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
 * Inspects uploaded file magic bytes to verify genuine image content.
 * Prevents executable/malicious files disguised with image extensions.
 */
export const validateImageContent = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.file) {
    return next();
  }

  const filePath = req.file.path;

  try {
    const buffer = Buffer.alloc(12);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buffer, 0, 12, 0);
    fs.closeSync(fd);

    // JPEG signature: FF D8 FF
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    const isPng =
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;

    // WebP signature: "RIFF" (0-3) and "WEBP" (8-11)
    const isWebp =
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP';

    if (!isJpeg && !isPng && !isWebp) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      res.status(400).json({
        status: 'error',
        error: 'Invalid file content. The uploaded file does not match genuine JPEG, PNG, or WebP image data.',
      });
      return;
    }

    next();
  } catch (err: any) {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    res.status(400).json({
      status: 'error',
      error: 'Failed to verify image integrity.',
    });
  }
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
        error: 'File size exceeds 5 MB limit. Please upload a smaller image.',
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
