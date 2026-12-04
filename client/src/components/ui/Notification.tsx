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
    container: 'bg-[#EFF8F3] border-[#BCE3CC] text-[#14532D]',
    icon: <CheckCircle2 className="w-4 h-4 text-[#157347] flex-shrink-0 mt-0.5" />,
  },
  error: {
    container: 'bg-[#FDF4F4] border-[#F2CCCC] text-[#7F1D1D]',
    icon: <AlertCircle className="w-4 h-4 text-[#C93B3B] flex-shrink-0 mt-0.5" />,
  },
  warning: {
    container: 'bg-[#FEF9EC] border-[#F6DFA2] text-[#78350F]',
    icon: <AlertTriangle className="w-4 h-4 text-[#A16207] flex-shrink-0 mt-0.5" />,
  },
  info: {
    container: 'bg-[#E8F0EB]/80 border-[#CDE0D5] text-[#123C38]',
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
        'p-3.5 rounded-xl border text-xs sm:text-sm flex items-start gap-2.5 shadow-2xs',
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
