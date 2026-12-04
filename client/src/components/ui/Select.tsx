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
            'block w-full min-h-[44px] appearance-none rounded-xl border bg-white pl-3.5 pr-9 py-2 text-sm text-[#242B2A]',
            'transition-all focus:outline-none focus:ring-2',
            error
              ? 'border-[#C93B3B] focus:border-[#C93B3B] focus:ring-[#C93B3B]/20'
              : 'border-[#E5E0D5] focus:border-[#116B68] focus:ring-[#116B68]/15',
            rest.disabled && 'bg-[#FAF8F3] text-[#5E6866] cursor-not-allowed',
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
        <ChevronDown className="w-4 h-4 text-[#5E6866] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
      </div>
      {error && <p className="mt-1 text-xs text-[#E65D5D]">{error}</p>}
    </div>
  );
};
