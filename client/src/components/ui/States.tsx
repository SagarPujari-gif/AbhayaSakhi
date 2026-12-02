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
        ? 'min-h-screen flex flex-col items-center justify-center bg-[#F6F8F8] px-4'
        : 'py-12 flex flex-col items-center justify-center text-[#697575]'
    }
  >
    <Loader2 className="w-6 h-6 text-[#116B68] animate-spin mb-2.5" />
    <p className="text-sm font-medium text-[#202B2B]">{label}</p>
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
      <div className="w-11 h-11 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] flex items-center justify-center text-[#697575] mb-3">
        {icon}
      </div>
    )}
    <h3 className="text-sm font-semibold text-[#202B2B]">{title}</h3>
    {description && (
      <p className="text-xs sm:text-sm text-[#697575] mt-1 max-w-md">{description}</p>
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
  <div className="p-6 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] text-center space-y-3">
    <AlertCircle className="w-6 h-6 text-[#E65D5D] mx-auto" />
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
