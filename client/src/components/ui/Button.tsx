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
    'bg-[#116B68] text-white border border-transparent hover:bg-[#0D5552] active:bg-[#09403E] focus-visible:ring-2 focus-visible:ring-[#116B68] focus-visible:ring-offset-2',
  secondary:
    'bg-[#DCEFEB] text-[#116B68] border border-[#BFDCD6] hover:bg-[#C8E4DF] focus-visible:ring-2 focus-visible:ring-[#116B68] focus-visible:ring-offset-2',
  outline:
    'bg-white text-[#202B2B] border border-[#DCE3E2] hover:bg-[#F6F8F8] hover:border-[#BFCACA] focus-visible:ring-2 focus-visible:ring-[#116B68] focus-visible:ring-offset-2',
  emergency:
    'bg-[#E65D5D] text-white border border-transparent hover:bg-[#D24848] focus-visible:ring-2 focus-visible:ring-[#E65D5D] focus-visible:ring-offset-2',
  ghost:
    'bg-transparent text-[#697575] border border-transparent hover:bg-[#F6F8F8] hover:text-[#202B2B] focus-visible:ring-2 focus-visible:ring-[#116B68]',
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: 'min-h-[36px] px-3 py-1.5 text-xs',
  md: 'min-h-[42px] px-4 py-2 text-sm',
  lg: 'min-h-[46px] px-5 py-2.5 text-sm sm:text-base',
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
