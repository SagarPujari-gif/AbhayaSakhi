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
    className={cn('block text-xs font-medium text-[#202B2B] mb-1.5', className)}
    {...rest}
  >
    <span>{children}</span>
    {requiredMark && <span className="text-[#E65D5D] ml-0.5">*</span>}
    {hint && <span className="text-[#697575] font-normal ml-1">{hint}</span>}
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
            'block w-full min-h-[42px] rounded-lg border bg-white text-sm text-[#202B2B] placeholder:text-[#96A2A2]',
            'transition-colors focus:outline-none focus:ring-2',
            leftIcon ? 'pl-9' : 'pl-3',
            rightElement ? 'pr-10' : 'pr-3',
            'py-2',
            error
              ? 'border-[#E65D5D] focus:border-[#E65D5D] focus:ring-[#E65D5D]/25'
              : 'border-[#DCE3E2] focus:border-[#116B68] focus:ring-[#116B68]/20',
            rest.disabled && 'bg-[#F6F8F8] text-[#697575] cursor-not-allowed',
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
