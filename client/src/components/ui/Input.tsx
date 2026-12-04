import React from 'react';
import { cn } from '../../utils/cn';

export interface FormLabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
  requiredMark?: boolean;
  hint?: string;
}

export const FormLabel: React.FC<FormLabelProps> = ({
  children,
  requiredMark = false,
  hint,
  className,
  ...rest
}) => (
  <label
    className={cn('block text-xs font-semibold text-[#242B2A] tracking-wide mb-1.5', className)}
    {...rest}
  >
    <span>{children}</span>
    {requiredMark && <span className="text-[#C93B3B] ml-0.5">*</span>}
    {hint && <span className="text-[#5E6866] font-normal ml-1">{hint}</span>}
  </label>
);

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  labelHint?: string;
  error?: string | null;
  helperText?: string;
  leftIcon?: React.ReactNode;
  rightElement?: React.ReactNode;
}

export const Input: React.FC<InputProps> = ({
  id,
  label,
  labelHint,
  error,
  helperText,
  leftIcon,
  rightElement,
  className,
  required,
  ...rest
}) => {
  return (
    <div className="w-full">
      {label && (
        <FormLabel htmlFor={id} requiredMark={required} hint={labelHint}>
          {label}
        </FormLabel>
      )}
      <div className="relative">
        {leftIcon && (
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#697575]">
            {leftIcon}
          </div>
        )}
        <input
          id={id}
          required={required}
          className={cn(
            'block w-full min-h-[44px] rounded-xl border bg-white text-sm text-[#242B2A] placeholder:text-[#8E9694]',
            'transition-all focus:outline-none focus:ring-2',
            leftIcon ? 'pl-9' : 'pl-3.5',
            rightElement ? 'pr-10' : 'pr-3.5',
            'py-2',
            error
              ? 'border-[#C93B3B] focus:border-[#C93B3B] focus:ring-[#C93B3B]/20'
              : 'border-[#E5E0D5] focus:border-[#116B68] focus:ring-[#116B68]/15',
            rest.disabled && 'bg-[#FAF8F3] text-[#5E6866] cursor-not-allowed',
            className
          )}
          {...rest}
        />
        {rightElement && (
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center">
            {rightElement}
          </div>
        )}
      </div>
      {error ? (
        <p className="mt-1 text-xs text-[#E65D5D]">{error}</p>
      ) : helperText ? (
        <p className="mt-1 text-xs text-[#697575]">{helperText}</p>
      ) : null}
    </div>
  );
};
