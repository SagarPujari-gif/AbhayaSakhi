import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bell,
  Navigation,
  Map,
  Building2,
  Check,
  Clock,
  LightbulbOff,
  Bus,
  Footprints,
  PhoneCall,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Card, StatusBadge } from '../ui';

export const FeaturesSection: React.FC = () => {
  const { isAuthenticated } = useAuth();

  return (
    <section id="features" className="bg-[#FAF8F3] border-b border-[#E5E0D5] py-16 sm:py-24">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        <div className="max-w-2xl space-y-3">
          <StatusBadge tone="info" size="md">
            Our Features
          </StatusBadge>
          <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#123C38]">
            One companion. Multiple layers of safety.
          </h2>
          <p className="text-sm sm:text-base text-[#5E6866] leading-relaxed">
            Personal emergency readiness, proactive commute check-ins, community hazard visibility, and civic infrastructure tracking organized clearly.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* A. Emergency SOS */}
          <Card padding="lg" className="flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-[#FDF2F2] border border-[#F5C2C2] flex items-center justify-center">
                    <Bell className="w-5 h-5 text-[#E65D5D]" />
                  </div>
                  <h3 className="text-lg font-semibold text-[#242B2A]">Emergency SOS</h3>
                </div>
                <StatusBadge tone="emergency" size="sm">
                  Prototype UI
                </StatusBadge>
              </div>

              <ul className="space-y-2 text-sm text-[#5E6866]">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>5-second confirmation countdown buffer prevents accidental panic triggers</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Cancel anytime before confirmation or tap directly to dial official 112 services</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>No automated server alert dispatch is active yet; actions open local confirmation and device dialer</span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] p-3.5 flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-[11px] font-medium text-[#5E6866]">
                    Confirmation Buffer Flow
                  </span>
                  <p className="text-xs font-semibold text-[#242B2A]">
                    Open SOS &rarr; 5s Countdown &rarr; Cancel or Dial 112
                  </p>
                </div>
                <a
                  href="tel:112"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#E65D5D] text-white text-xs font-semibold hover:bg-[#D24848] transition-colors flex-shrink-0"
                >
                  <PhoneCall className="w-3 h-3" />
                  <span>Dial 112</span>
                </a>
              </div>

              <Link
                to="/dashboard?action=sos"
                className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-[#FDF2F2] border border-[#F5C2C2] text-[#B91C1C] text-sm font-semibold hover:bg-[#FCE5E5] transition-colors"
              >
                <span>
                  {isAuthenticated
                    ? 'Open Emergency SOS in Dashboard'
                    : 'Sign In to Open Emergency SOS'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </Card>

          {/* B. Journey Guardian */}
          <Card padding="lg" className="flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center">
                    <Navigation className="w-5 h-5 text-[#116B68]" />
                  </div>
                  <h3 className="text-lg font-semibold text-[#242B2A]">Journey Guardian</h3>
                </div>
                <StatusBadge tone="primary" size="sm">
                  Local Timer
                </StatusBadge>
              </div>

              <ul className="space-y-2 text-sm text-[#5E6866]">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Set a destination label and 10-, 15-, or 30-minute check-in reminder interval</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Confirm safe check-ins or end your active journey timer at arrival</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Runs locally in your browser right now—no live GPS coordinates are tracked or transmitted</span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Clock className="w-4 h-4 text-[#116B68] flex-shrink-0" />
                  <div>
                    <span className="text-[11px] font-medium text-[#5E6866] block">
                      Device Check-In Workflow
                    </span>
                    <p className="text-xs font-semibold text-[#242B2A]">
                      Set Interval &rarr; Timed Reminder &rarr; Check In Safe
                    </p>
                  </div>
                </div>
                <StatusBadge tone="success" size="sm">
                  User-Controlled
                </StatusBadge>
              </div>

              <Link
                to="/dashboard?action=journey"
                className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-semibold hover:bg-[#0D5552] transition-colors"
              >
                <span>
                  {isAuthenticated
                    ? 'Open Journey Guardian in Dashboard'
                    : 'Sign In to Open Journey Guardian'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </Card>

          {/* C. Community Safety Intelligence */}
          <Card padding="lg" className="flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center">
                    <Map className="w-5 h-5 text-[#116B68]" />
                  </div>
                  <h3 className="text-lg font-semibold text-[#242B2A]">
                    Community Safety Intelligence
                  </h3>
                </div>
                <StatusBadge tone="primary" size="sm">
                  Live OpenStreetMap
                </StatusBadge>
              </div>

              <ul className="space-y-2 text-sm text-[#5E6866]">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Browse real OpenStreetMap safety concerns filtered by category, time window, and area search</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Strict distinction between unverified reports and moderator-verified findings</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Never displays live personal locations on community maps</span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge tone="warning" size="sm">
                    Reported
                  </StatusBadge>
                  <StatusBadge tone="primary" size="sm">
                    Under Review
                  </StatusBadge>
                  <StatusBadge tone="success" size="sm">
                    Verified Finding
                  </StatusBadge>
                </div>
                <span className="text-[11px] text-[#5E6866]">Transparent Status Model</span>
              </div>

              <Link
                to="/safety-map"
                className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-[#E8F0EB]/70 border border-[#CDE0D5] text-[#116B68] text-sm font-semibold hover:bg-[#E8F0EB] transition-colors"
              >
                <span>Open Community Safety Map</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </Card>

          {/* D. Safety Infrastructure Accountability */}
          <Card padding="lg" className="flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center">
                    <Building2 className="w-5 h-5 text-[#116B68]" />
                  </div>
                  <h3 className="text-lg font-semibold text-[#242B2A]">
                    Safety Infrastructure Accountability
                  </h3>
                </div>
                <StatusBadge tone="success" size="sm">
                  Moderated Intake
                </StatusBadge>
              </div>

              <ul className="space-y-2 text-sm text-[#5E6866]">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Pin-drop reporting for broken streetlights, unsafe bus shelters, and damaged footpaths</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Nearby OpenStreetMap safety infrastructure &amp; Safe Exit walking navigation helper</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-[#116B68] mt-0.5 flex-shrink-0" />
                  <span>Persists to PostgreSQL with unverified-concern vs. moderator-reviewed transparency</span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] p-3 grid grid-cols-3 gap-2 text-center text-[11px] font-medium text-[#242B2A]">
                <Link
                  to="/safety-map?category=STREETLIGHT"
                  className="flex items-center justify-center gap-1 bg-white border border-[#E5E0D5] rounded py-1.5 px-2 hover:border-[#116B68] hover:text-[#116B68] transition-colors"
                >
                  <LightbulbOff className="w-3.5 h-3.5 text-[#116B68]" />
                  <span>Lighting</span>
                </Link>
                <Link
                  to="/safety-map?category=BUS_STOP"
                  className="flex items-center justify-center gap-1 bg-white border border-[#E5E0D5] rounded py-1.5 px-2 hover:border-[#116B68] hover:text-[#116B68] transition-colors"
                >
                  <Bus className="w-3.5 h-3.5 text-[#116B68]" />
                  <span>Bus Stops</span>
                </Link>
                <Link
                  to="/safety-map?category=PATHWAY"
                  className="flex items-center justify-center gap-1 bg-white border border-[#E5E0D5] rounded py-1.5 px-2 hover:border-[#116B68] hover:text-[#116B68] transition-colors"
                >
                  <Footprints className="w-3.5 h-3.5 text-[#116B68]" />
                  <span>Footpaths</span>
                </Link>
              </div>

              <Link
                to="/safety-map?view=report"
                className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg border border-[#E5E0D5] bg-white text-[#242B2A] text-sm font-semibold hover:bg-[#FAF8F3] transition-colors"
              >
                <span>Explore Hazard Reporting Flow</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
};
