import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../../utils/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'emergency' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  loadingText?: string;
  fullWidth?: boolean;
}

const variantStyles: Record<ButtonVariant, string> = {
  primary:
    'bg-[#116B68] text-white border border-transparent shadow-[0_2px_8px_-2px_rgba(17,107,104,0.35)] hover:bg-[#123C38] active:bg-[#0C2B28] focus-visible:ring-2 focus-visible:ring-[#116B68] focus-visible:ring-offset-2',
  secondary:
    'bg-[#E8F0EB] text-[#123C38] border border-[#CDE0D5] hover:bg-[#D8E7DE] focus-visible:ring-2 focus-visible:ring-[#116B68] focus-visible:ring-offset-2',
  outline:
    'bg-white text-[#242B2A] border border-[#E5E0D5] shadow-[0_1px_2px_rgba(18,60,56,0.03)] hover:bg-[#FAF8F3] hover:border-[#C9C2B4] focus-visible:ring-2 focus-visible:ring-[#116B68] focus-visible:ring-offset-2',
  emergency:
    'bg-[#C93B3B] text-white border border-transparent shadow-[0_3px_10px_-2px_rgba(201,59,59,0.4)] hover:bg-[#B12F2F] focus-visible:ring-2 focus-visible:ring-[#C93B3B] focus-visible:ring-offset-2',
  ghost:
    'bg-transparent text-[#5E6866] border border-transparent hover:bg-[#F2EFE6] hover:text-[#242B2A] focus-visible:ring-2 focus-visible:ring-[#116B68]',
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: 'min-h-[36px] px-3.5 py-1.5 text-xs',
  md: 'min-h-[42px] px-4.5 py-2 text-sm',
  lg: 'min-h-[48px] px-6 py-3 text-sm sm:text-base',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  size = 'md',
  isLoading = false,
  loadingText,
  fullWidth = false,
  disabled,
  className,
  type = 'button',
  children,
  ...rest
}) => {
  const isDisabled = Boolean(disabled || isLoading);

  return (
    <button
      type={type}
      disabled={isDisabled}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors select-none',
        'disabled:opacity-55 disabled:cursor-not-allowed',
        variantStyles[variant],
        sizeStyles[size],
        fullWidth && 'w-full',
        className
      )}
      {...rest}
    >
      {isLoading && <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />}
      <span>{isLoading && loadingText ? loadingText : children}</span>
    </button>
  );
};
