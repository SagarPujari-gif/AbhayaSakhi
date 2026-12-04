import React from 'react';
import { cn } from '../../utils/cn';

interface BrandLogoProps {
  showTagline?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Original AbhayaSakhi emblem: protective shield enclosing two companion arcs,
 * representing fearlessness with a trusted companion.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  showTagline = false,
  size = 'md',
  className,
}) => {
  const iconBoxSize =
    size === 'sm' ? 'w-8 h-8' : size === 'lg' ? 'w-11 h-11' : 'w-9 h-9';
  const textSize =
    size === 'sm' ? 'text-base' : size === 'lg' ? 'text-2xl' : 'text-lg';

  return (
    <div className={cn('inline-flex items-center gap-2.5', className)}>
      <div
        className={cn(
          'rounded-lg bg-[#116B68] text-white flex items-center justify-center flex-shrink-0',
          iconBoxSize
        )}
      >
        <svg
          viewBox="0 0 24 24"
          className="w-5 h-5"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 2.75L4.5 5.85V11.6C4.5 16.35 7.68 20.38 12 21.5C16.32 20.38 19.5 16.35 19.5 11.6V5.85L12 2.75Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <circle cx="10" cy="10.25" r="1.4" fill="#E8F0EB" />
          <circle cx="14.2" cy="10.85" r="1.15" fill="#E65D5D" />
          <path
            d="M7.8 15.1C8.35 13.55 9.6 12.8 10.9 12.8C12.1 12.8 13.1 13.4 13.65 14.55"
            stroke="#E8F0EB"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M12.5 15.35C12.95 14.25 13.8 13.7 14.75 13.7C15.55 13.7 16.25 14.15 16.65 15"
            stroke="#FFFFFF"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </div>

      <div className="leading-tight">
        <span className={cn('font-bold tracking-tight text-[#242B2A]', textSize)}>
          Abhaya<span className="text-[#116B68]">Sakhi</span>
        </span>
        {showTagline && (
          <p className="text-[11px] text-[#5E6866] hidden sm:block">
            Safer journeys. Stronger communities.
          </p>
        )}
      </div>
    </div>
  );
};
