import React from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../utils/cn';
import { FormLabel } from './Input';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  options?: SelectOption[];
  error?: string | null;
}

export const Select: React.FC<SelectProps> = ({
  id,
  label,
  options,
  error,
  className,
  children,
  ...rest
}) => {
  return (
    <div className="w-full">
      {label && <FormLabel htmlFor={id}>{label}</FormLabel>}
      <div className="relative">
        <select
          id={id}
          className={cn(
            'block w-full min-h-[42px] appearance-none rounded-lg border bg-white pl-3 pr-9 py-2 text-sm text-[#202B2B]',
            'transition-colors focus:outline-none focus:ring-2',
            error
              ? 'border-[#E65D5D] focus:border-[#E65D5D] focus:ring-[#E65D5D]/25'
              : 'border-[#DCE3E2] focus:border-[#116B68] focus:ring-[#116B68]/20',
            rest.disabled && 'bg-[#F6F8F8] text-[#697575] cursor-not-allowed',
            className
          )}
          {...rest}
        >
          {options
            ? options.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))
            : children}
        </select>
        <ChevronDown className="w-4 h-4 text-[#697575] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
      </div>
      {error && <p className="mt-1 text-xs text-[#E65D5D]">{error}</p>}
    </div>
  );
};
