import React from 'react';
import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from 'lucide-react';
import { cn } from '../../utils/cn';

export type NotificationTone = 'success' | 'error' | 'warning' | 'info';

export interface NotificationProps {
  tone?: NotificationTone;
  title?: string;
  message: React.ReactNode;
  onDismiss?: () => void;
  className?: string;
}

const toneConfig: Record<
  NotificationTone,
  { container: string; icon: React.ReactNode }
> = {
  success: {
    container: 'bg-[#F0FDF4] border-[#BBF7D0] text-[#14532D]',
    icon: <CheckCircle2 className="w-4 h-4 text-[#15803D] flex-shrink-0 mt-0.5" />,
  },
  error: {
    container: 'bg-[#FDF2F2] border-[#F5C2C2] text-[#7F1D1D]',
    icon: <AlertCircle className="w-4 h-4 text-[#E65D5D] flex-shrink-0 mt-0.5" />,
  },
  warning: {
    container: 'bg-[#FFFBEB] border-[#FDE68A] text-[#78350F]',
    icon: <AlertTriangle className="w-4 h-4 text-[#B45309] flex-shrink-0 mt-0.5" />,
  },
  info: {
    container: 'bg-[#DCEFEB]/70 border-[#BFDCD6] text-[#116B68]',
    icon: <Info className="w-4 h-4 text-[#116B68] flex-shrink-0 mt-0.5" />,
  },
};

export const Notification: React.FC<NotificationProps> = ({
  tone = 'info',
  title,
  message,
  onDismiss,
  className,
}) => {
  const cfg = toneConfig[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'p-3.5 rounded-lg border text-xs sm:text-sm flex items-start gap-2.5',
        cfg.container,
        className
      )}
    >
      {cfg.icon}
      <div className="flex-1 leading-relaxed">
        {title && <span className="font-semibold block">{title}</span>}
        <div>{message}</div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="p-0.5 rounded opacity-70 hover:opacity-100"
          aria-label="Dismiss notification"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};
