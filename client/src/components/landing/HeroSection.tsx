import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  PhoneCall,
  Shield,
  Users,
  Clock,
  MapPin,
  CheckCircle2,
  Bell,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { StatusBadge } from '../ui';

export const HeroSection: React.FC = () => {
  const { isAuthenticated } = useAuth();

  return (
    <section
      id="hero"
      className="bg-white border-b border-[#DCE3E2] py-12 sm:py-16 lg:py-20"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left Column: Core Narrative & Actions */}
          <div className="lg:col-span-6 space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#DCEFEB]/75 border border-[#BFDCD6] text-[#116B68] text-xs font-semibold">
              <Shield className="w-3.5 h-3.5" />
              <span>Safer journeys. Stronger communities. Accountable places.</span>
            </div>

            <div className="space-y-4">
              <h1 className="text-3xl sm:text-4xl lg:text-[2.75rem] font-bold tracking-tight text-[#202B2B] leading-[1.15]">
                Your safety deserves more than a button.
              </h1>
              <p className="text-base sm:text-lg text-[#697575] leading-relaxed max-w-xl">
                AbhayaSakhi brings emergency assistance, trusted journey monitoring and community-powered safety intelligence together in one companion designed for women.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to={isAuthenticated ? '/dashboard' : '/register'}
                className="inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 rounded-lg bg-[#116B68] text-white text-sm font-semibold hover:bg-[#0D5552] transition-colors"
              >
                <span>Get Started</span>
                <ArrowRight className="w-4 h-4" />
              </Link>

              <a
                href="#features"
                onClick={(e) => {
                  e.preventDefault();
                  const el = document.querySelector('#features');
                  if (el) {
                    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    window.history.replaceState(null, '', '/#features');
                  }
                }}
                className="inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 rounded-lg bg-[#DCEFEB]/65 text-[#116B68] border border-[#BFDCD6] text-sm font-semibold hover:bg-[#DCEFEB] transition-colors"
              >
                <span>Explore Safety Features</span>
              </a>
            </div>

            {/* Emergency 112 Shortcut */}
            <div className="pt-2">
              <div className="inline-flex flex-wrap items-center gap-3 p-3 rounded-lg bg-[#FDF2F2] border border-[#F5C2C2]">
                <a
                  href="tel:112"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#E65D5D] text-white text-xs font-semibold hover:bg-[#D24848] transition-colors"
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>Emergency 112</span>
                </a>
                <span className="text-xs text-[#7F1D1D]">
                  In an active emergency, dial official Indian helpline <strong>112</strong> directly.
                </span>
              </div>
            </div>
          </div>

          {/* Right Column: Illustrative Safety Product Preview */}
          <div className="lg:col-span-6">
            <div className="bg-[#F6F8F8] border border-[#DCE3E2] rounded-xl p-4 sm:p-5 shadow-[0_6px_20px_-6px_rgba(32,43,43,0.08)] space-y-4">
              {/* Preview Top Bar */}
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#DCE3E2]">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-md bg-[#116B68] text-white flex items-center justify-center">
                    <Shield className="w-3.5 h-3.5" />
                  </div>
                  <span className="text-xs font-semibold text-[#202B2B]">
                    Safety Companion Workspace
                  </span>
                </div>
                <StatusBadge tone="neutral" size="sm">
                  Illustrative Preview
                </StatusBadge>
              </div>

              {/* Journey & SOS Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Journey Status Preview */}
                <div className="bg-white border border-[#DCE3E2] rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#202B2B]">
                      <Clock className="w-3.5 h-3.5 text-[#116B68]" />
                      Journey Monitor
                    </span>
                    <StatusBadge tone="primary" size="sm">
                      Sample Mode
                    </StatusBadge>
                  </div>
                  <div className="space-y-1 text-xs">
                    <p className="font-medium text-[#202B2B]">Planned Evening Transit</p>
                    <p className="text-[#697575]">Check-in cadence: Every 15 min</p>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#DCEFEB] overflow-hidden">
                    <div className="h-full w-2/3 rounded-full bg-[#116B68]" />
                  </div>
                </div>

                {/* SOS Buffer Concept Preview */}
                <div className="bg-white border border-[#F5C2C2] rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#202B2B]">
                      <Bell className="w-3.5 h-3.5 text-[#E65D5D]" />
                      SOS Safeguard
                    </span>
                    <StatusBadge tone="emergency" size="sm">
                      Buffered
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[#697575]">
                    Confirmation countdown helps prevent accidental triggers before alerting contacts.
                  </p>
                  <div className="flex items-center justify-between text-[11px] font-medium text-[#B91C1C] bg-[#FDF2F2] px-2.5 py-1.5 rounded-md">
                    <span>Countdown Safeguard</span>
                    <span>Cancel Anytime</span>
                  </div>
                </div>
              </div>

              {/* Trusted Contacts Concept */}
              <div className="bg-white border border-[#DCE3E2] rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#202B2B]">
                    <Users className="w-3.5 h-3.5 text-[#116B68]" />
                    Trusted Contact Circle (Sample Layout)
                  </span>
                  <span className="text-[11px] text-[#697575]">User-Controlled</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="flex items-center justify-between p-2 rounded-md bg-[#F6F8F8] border border-[#DCE3E2] text-xs">
                    <span className="font-medium text-[#202B2B]">Primary Companion</span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#15803D] font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      Opted In
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-md bg-[#F6F8F8] border border-[#DCE3E2] text-xs">
                    <span className="font-medium text-[#202B2B]">Family Contact</span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#116B68] font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      Ready
                    </span>
                  </div>
                </div>
              </div>

              {/* Community Safety Map Mini Preview */}
              <div className="bg-white border border-[#DCE3E2] rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#202B2B]">
                    <MapPin className="w-3.5 h-3.5 text-[#116B68]" />
                    Community Safety Map Preview
                  </span>
                  <span className="text-[11px] text-[#697575]">Illustrative Categories</span>
                </div>
                <div className="relative h-20 rounded-md bg-[#F6F8F8] border border-[#DCE3E2] overflow-hidden flex items-center justify-between px-4">
                  <div className="flex flex-wrap gap-2">
                    <span className="text-[11px] px-2 py-0.5 rounded bg-white border border-[#DCE3E2] text-[#202B2B] font-medium">
                      Streetlight Outage
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded bg-[#DCEFEB] border border-[#BFDCD6] text-[#116B68] font-medium">
                      Moderated Review
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded bg-[#FDF2F2] border border-[#F5C2C2] text-[#B91C1C] font-medium">
                      Reported Hazard
                    </span>
                  </div>
                  <Link
                    to="/safety-map"
                    className="text-xs font-semibold text-[#116B68] hover:underline whitespace-nowrap ml-2"
                  >
                    Open Map &rarr;
                  </Link>
                </div>
              </div>

              <p className="text-[11px] text-[#697575]">
                Interface preview shown for architectural illustration only — not live telemetry or real incident data.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
