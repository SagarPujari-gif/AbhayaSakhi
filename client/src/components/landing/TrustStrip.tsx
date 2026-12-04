import React from 'react';
import { Lock, SlidersHorizontal, Users, MessageSquareWarning } from 'lucide-react';

export const TrustStrip: React.FC = () => {
  const items = [
    {
      icon: <Lock className="w-4 h-4 text-[#116B68]" />,
      label: 'Privacy-conscious design',
    },
    {
      icon: <SlidersHorizontal className="w-4 h-4 text-[#116B68]" />,
      label: 'User-controlled location sharing',
    },
    {
      icon: <Users className="w-4 h-4 text-[#116B68]" />,
      label: 'Trusted contact support',
    },
    {
      icon: <MessageSquareWarning className="w-4 h-4 text-[#116B68]" />,
      label: 'Community-powered reporting',
    },
  ];

  return (
    <section
      aria-label="Platform principles"
      className="bg-white border-b border-[#E5E0D5] py-6"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {items.map((item) => (
            <div
              key={item.label}
              className="flex items-center gap-3 px-4 py-3.5 rounded-2xl bg-[#FAF8F3] border border-[#E5E0D5]"
            >
              <div className="w-8 h-8 rounded-xl bg-[#E8F0EB] flex items-center justify-center flex-shrink-0">
                {item.icon}
              </div>
              <span className="text-xs sm:text-sm font-medium text-[#242B2A]">
                {item.label}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
