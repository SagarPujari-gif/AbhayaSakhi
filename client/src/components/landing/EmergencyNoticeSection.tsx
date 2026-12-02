import React from 'react';
import { PhoneCall, AlertCircle } from 'lucide-react';

export const EmergencyNoticeSection: React.FC = () => {
  return (
    <section
      aria-label="Official Indian emergency information"
      className="bg-white border-b border-[#DCE3E2] py-10"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start gap-4 max-w-2xl">
            <div className="w-10 h-10 rounded-lg bg-[#E65D5D] text-white flex items-center justify-center flex-shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base sm:text-lg font-bold text-[#202B2B]">
                In immediate danger, always contact official emergency services first.
              </h2>
              <p className="text-xs sm:text-sm text-[#697575] leading-relaxed">
                AbhayaSakhi is a personal companion and civic reporting platform. It does not replace police, ambulance, or government emergency response teams, and clicking emergency links on this page dials your device directly rather than sending an automated backend dispatch.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 flex-shrink-0">
            <a
              href="tel:112"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-[#E65D5D] text-white text-sm font-semibold hover:bg-[#D24848] transition-colors"
            >
              <PhoneCall className="w-4 h-4" />
              <span>Dial 112 (Emergency)</span>
            </a>
            <a
              href="tel:1091"
              className="inline-flex items-center justify-center min-h-[44px] px-4 py-2.5 rounded-lg bg-white border border-[#F5C2C2] text-[#B91C1C] text-sm font-semibold hover:bg-[#FCE5E5] transition-colors"
            >
              Women Helpline: 1091
            </a>
          </div>
        </div>
      </div>
    </section>
  );
};
