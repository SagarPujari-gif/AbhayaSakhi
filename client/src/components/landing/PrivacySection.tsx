import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  MapPinOff,
  Users,
  EyeOff,
  ToggleRight,
  UserCheck,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Card, StatusBadge } from '../ui';

export const PrivacySection: React.FC = () => {
  const { isAuthenticated } = useAuth();

  const privacyCommitments = [
    {
      icon: <ToggleRight className="w-5 h-5 text-[#116B68]" />,
      title: 'Permission-based location sharing',
      description:
        'Location sharing is off by default. Journey Guardian runs locally in your browser without server-side GPS tracking.',
    },
    {
      icon: <Users className="w-5 h-5 text-[#116B68]" />,
      title: 'Control over trusted contacts',
      description:
        'Trusted-contact workflows are designed to remain strictly opt-in and editable by you—never shared publicly.',
    },
    {
      icon: <EyeOff className="w-5 h-5 text-[#116B68]" />,
      title: 'No public live location feeds',
      description:
        'Live user coordinates are never shown on community maps or shared with unapproved community members.',
    },
    {
      icon: <MapPinOff className="w-5 h-5 text-[#116B68]" />,
      title: 'Stop sharing at any moment',
      description:
        'End local journey timers immediately from your Dashboard, remove profile photos, or revoke active sessions on sign out.',
    },
    {
      icon: <UserCheck className="w-5 h-5 text-[#116B68]" />,
      title: 'Identity-conscious public reporting',
      description:
        'Community hazard reports focus on public physical fixtures and are designed to avoid exposing reporter identities.',
    },
    {
      icon: <ShieldAlert className="w-5 h-5 text-[#116B68]" />,
      title: 'Moderation for community integrity',
      description:
        'Public submissions undergo moderation review to reduce abuse, duplication, and accidental personal disclosure.',
    },
  ];

  return (
    <section
      id="privacy"
      className="bg-[#FAF8F3] border-b border-[#E5E0D5] py-14 sm:py-20"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl space-y-2.5">
            <StatusBadge tone="primary" size="md">
              Privacy &amp; Trust
            </StatusBadge>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#242B2A]">
              Built around consent, boundaries, and personal control.
            </h2>
            <p className="text-sm sm:text-base text-[#5E6866] leading-relaxed">
              Safety tools should respect your autonomy as carefully as your journey. While no software can promise absolute security, AbhayaSakhi keeps control in your hands.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
            <Link
              to="/privacy"
              className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-semibold hover:bg-[#0D5552] transition-colors"
            >
              <span>Read Full Privacy Page</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              to={isAuthenticated ? '/profile' : '/login'}
              className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-white border border-[#E5E0D5] text-[#242B2A] text-sm font-medium hover:bg-[#EFECE4] transition-colors"
            >
              <SlidersHorizontal className="w-4 h-4 text-[#116B68]" />
              <span>{isAuthenticated ? 'Manage Account Settings' : 'Sign In for Settings'}</span>
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {privacyCommitments.map((item) => (
            <Card key={item.title} padding="md" className="space-y-3">
              <div className="w-9 h-9 rounded-lg bg-[#E8F0EB]/80 flex items-center justify-center">
                {item.icon}
              </div>
              <h3 className="text-sm sm:text-base font-semibold text-[#242B2A]">
                {item.title}
              </h3>
              <p className="text-xs sm:text-sm text-[#5E6866] leading-relaxed">
                {item.description}
              </p>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
};
