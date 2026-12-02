import React from 'react';
import { cn } from '../../utils/cn';

export type StatusTone = 'primary' | 'info' | 'success' | 'warning' | 'emergency' | 'neutral';

export interface StatusBadgeProps {
  tone?: StatusTone;
  size?: 'sm' | 'md';
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

const toneClasses: Record<StatusTone, string> = {
  primary: 'bg-[#DCEFEB] text-[#116B68] border-[#BFDCD6]',
  info: 'bg-[#F6F8F8] text-[#116B68] border-[#BFDCD6]',
  success: 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]',
  warning: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
  emergency: 'bg-[#FDF2F2] text-[#B91C1C] border-[#F5C2C2]',
  neutral: 'bg-[#F6F8F8] text-[#697575] border-[#DCE3E2]',
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone = 'neutral',
  size = 'sm',
  icon,
  children,
  className,
}) => {
  return (
    <span
      className={cn(
        'inline-flex items-center font-medium rounded-md border',
        size === 'sm' ? 'text-[11px] px-2 py-0.5 gap-1' : 'text-xs px-2.5 py-1 gap-1.5',
        toneClasses[tone],
        className
      )}
    >
      {icon}
      <span>{children}</span>
    </span>
  );
};
