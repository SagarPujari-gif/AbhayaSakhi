import React from 'react';
import { cn } from '../../utils/cn';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
  tone?: 'default' | 'subtle' | 'mutedTeal';
}

const paddingMap = {
  none: '',
  sm: 'p-4',
  md: 'p-5 sm:p-6',
  lg: 'p-6 sm:p-8',
};

const toneMap = {
  default: 'bg-white border-[#E5E0D5]',
  subtle: 'bg-[#FAF8F3] border-[#E5E0D5]',
  mutedTeal: 'bg-[#E8F0EB]/75 border-[#CDE0D5]',
};

export const Card: React.FC<CardProps> = ({
  padding = 'md',
  tone = 'default',
  className,
  children,
  ...rest
}) => (
  <div
    className={cn(
      'rounded-2xl border shadow-[0_1px_3px_rgba(18,60,56,0.04),0_8px_24px_-10px_rgba(18,60,56,0.07)] transition-shadow duration-200',
      toneMap[tone],
      paddingMap[padding],
      className
    )}
    {...rest}
  >
    {children}
  </div>
);

export const CardHeader: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  children,
  ...rest
}) => (
  <div className={cn('pb-4 border-b border-[#EFECE4] mb-4', className)} {...rest}>
    {children}
  </div>
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement>> = ({
  className,
  children,
  ...rest
}) => (
  <h2 className={cn('text-base sm:text-lg font-semibold text-[#242B2A] tracking-tight', className)} {...rest}>
    {children}
  </h2>
);
