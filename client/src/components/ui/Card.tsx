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
  default: 'bg-white border-[#DCE3E2]',
  subtle: 'bg-[#F6F8F8] border-[#DCE3E2]',
  mutedTeal: 'bg-[#DCEFEB]/55 border-[#BFDCD6]',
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
      'rounded-xl border shadow-[0_1px_2px_0_rgba(32,43,43,0.04)]',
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
  <div className={cn('pb-4 border-b border-[#EDF2F1] mb-4', className)} {...rest}>
    {children}
  </div>
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement>> = ({
  className,
  children,
  ...rest
}) => (
  <h2 className={cn('text-base font-semibold text-[#202B2B]', className)} {...rest}>
    {children}
  </h2>
);
