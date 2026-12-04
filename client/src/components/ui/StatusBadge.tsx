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
  primary: 'bg-[#E8F0EB] text-[#123C38] border-[#CDE0D5]',
  info: 'bg-[#FAF8F3] text-[#116B68] border-[#D8C5A0]',
  success: 'bg-[#EFF8F3] text-[#157347] border-[#BCE3CC]',
  warning: 'bg-[#FEF9EC] text-[#A16207] border-[#F6DFA2]',
  emergency: 'bg-[#FDF4F4] text-[#B12F2F] border-[#F2CCCC]',
  neutral: 'bg-[#FAF8F3] text-[#5E6866] border-[#E5E0D5]',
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
