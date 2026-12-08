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
          'rounded-lg bg-white border border-[#E5E0D5] overflow-hidden flex items-center justify-center flex-shrink-0',
          iconBoxSize
        )}
      >
        <img
          src="/abhaya-logo.png"
          alt="AbhayaSakhi"
          className="w-full h-full object-contain p-0.5"
        />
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
