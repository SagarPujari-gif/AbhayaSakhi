import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

interface ProfilePhotoLightboxProps {
  isOpen: boolean;
  imageUrl: string | null;
  alt: string;
  caption?: string;
  onClose: () => void;
}

export const ProfilePhotoLightbox: React.FC<ProfilePhotoLightboxProps> = ({
  isOpen,
  imageUrl,
  alt,
  caption,
  onClose,
}) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !imageUrl) return null;

  const hasError = failedUrl === imageUrl;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Profile photo preview"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative max-w-lg w-full bg-white rounded-2xl shadow-2xl border border-[#DCE3E2] overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#EDF2F1]">
          <span className="text-sm font-semibold text-[#202B2B] truncate">
            {caption || alt}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close photo preview"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DCE3E2] text-xs font-semibold text-[#202B2B] hover:bg-[#F6F8F8]"
          >
            <X className="w-4 h-4" />
            <span>Close</span>
          </button>
        </div>

        <div className="bg-[#0F172A] flex items-center justify-center p-3 sm:p-5 min-h-[260px] max-h-[75vh]">
          {hasError ? (
            <div className="text-center text-xs text-slate-300 py-8 px-4">
              Unable to display this profile image right now. Try refreshing or uploading a new JPEG, PNG, or WebP photo.
            </div>
          ) : (
            <img
              src={imageUrl}
              alt={alt}
              onError={() => setFailedUrl(imageUrl)}
              className="max-w-full max-h-[68vh] w-auto h-auto object-contain rounded-lg"
            />
          )}
        </div>
      </div>
    </div>
  );
};
