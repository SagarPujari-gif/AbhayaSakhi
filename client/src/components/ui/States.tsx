import React from 'react';
import { Loader2, AlertCircle } from 'lucide-react';
import { Button } from './Button';

export const LoadingState: React.FC<{ label?: string; fullScreen?: boolean }> = ({
  label = 'Loading...',
  fullScreen = false,
}) => (
  <div
    className={
      fullScreen
        ? 'min-h-screen flex flex-col items-center justify-center bg-[#FAF8F3] px-4'
        : 'py-12 flex flex-col items-center justify-center text-[#5E6866]'
    }
  >
    <div className="w-10 h-10 rounded-full bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center mb-3">
      <Loader2 className="w-5 h-5 text-[#116B68] animate-spin" />
    </div>
    <p className="text-sm font-medium text-[#242B2A]">{label}</p>
  </div>
);

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
}) => (
  <div className="py-12 px-4 text-center flex flex-col items-center justify-center">
    {icon && (
      <div className="w-12 h-12 rounded-2xl bg-[#FAF8F3] border border-[#E5E0D5] flex items-center justify-center text-[#5E6866] mb-3 shadow-2xs">
        {icon}
      </div>
    )}
    <h3 className="text-sm font-semibold text-[#242B2A]">{title}</h3>
    {description && (
      <p className="text-xs sm:text-sm text-[#5E6866] mt-1 max-w-md leading-relaxed">{description}</p>
    )}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title = 'Unable to load content',
  message,
  onRetry,
}) => (
  <div className="p-6 rounded-2xl bg-[#FDF4F4] border border-[#F2CCCC] text-center space-y-3 shadow-xs">
    <AlertCircle className="w-6 h-6 text-[#C93B3B] mx-auto" />
    <div>
      <h3 className="text-sm font-semibold text-[#7F1D1D]">{title}</h3>
      <p className="text-xs sm:text-sm text-[#991B1B] mt-1">{message}</p>
    </div>
    {onRetry && (
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try Again
      </Button>
    )}
  </div>
);
