import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  UserPlus,
  Users,
  Navigation,
  MapPin,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Card, StatusBadge } from '../ui';

export const HowItWorksSection: React.FC = () => {
  const { isAuthenticated } = useAuth();

  const steps = [
    {
      step: '01',
      title: 'Create an account',
      description:
        'Register with your email, verify via a 6-digit OTP code, and accept clear privacy terms before signing in.',
      icon: <UserPlus className="w-5 h-5 text-[#116B68]" />,
      ctaLabel: isAuthenticated ? 'Open Your Dashboard' : 'Create Account',
      to: isAuthenticated ? '/dashboard' : '/register',
    },
    {
      step: '02',
      title: 'Set up trusted contacts and privacy permissions',
      description:
        'Review consent boundaries for location permissions, planned trusted-contact controls, and active account settings.',
      icon: <Users className="w-5 h-5 text-[#116B68]" />,
      ctaLabel: 'Review Privacy & Controls',
      to: '/privacy',
    },
    {
      step: '03',
      title: 'Start a journey or use emergency assistance',
      description:
        'Use the device-local check-in timer during commutes or open the 5-second Emergency SOS preview and 112 shortcut.',
      icon: <Navigation className="w-5 h-5 text-[#116B68]" />,
      ctaLabel: isAuthenticated ? 'Open Journey & SOS' : 'Sign In for Journey & SOS',
      to: '/dashboard?action=journey',
    },
    {
      step: '04',
      title: 'Submit and follow up on community safety concerns',
      description:
        'Inspect hazard categories on the Safety Map and follow the structured public-space concern reporting workflow.',
      icon: <MapPin className="w-5 h-5 text-[#116B68]" />,
      ctaLabel: 'Open Safety Map & Reporting',
      to: '/safety-map?view=report',
    },
  ];

  return (
    <section
      id="how-it-works"
      className="bg-white border-b border-[#E5E0D5] py-16 sm:py-24"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        <div className="max-w-2xl space-y-3">
          <StatusBadge tone="info" size="md">
            How It Works
          </StatusBadge>
          <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#123C38]">
            Four clear steps from verified setup to everyday safety.
          </h2>
          <p className="text-sm sm:text-base text-[#5E6866]">
            Follow each step directly to configure your account, review privacy controls, use commute tools, or inspect the community map.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {steps.map((item) => (
            <Card key={item.step} padding="md" className="flex flex-col justify-between gap-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold tracking-wider text-[#116B68] bg-[#E8F0EB] px-2.5 py-1 rounded-md">
                    Step {item.step}
                  </span>
                  <div className="w-9 h-9 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] flex items-center justify-center">
                    {item.icon}
                  </div>
                </div>
                <h3 className="text-sm sm:text-base font-semibold text-[#242B2A]">
                  {item.title}
                </h3>
                <p className="text-xs sm:text-sm text-[#5E6866] leading-relaxed">
                  {item.description}
                </p>
              </div>

              <Link
                to={item.to}
                className="inline-flex items-center justify-between gap-2 pt-3 border-t border-[#EFECE4] text-xs font-semibold text-[#116B68] hover:text-[#0D5552] group"
              >
                <span>{item.ctaLabel}</span>
                <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
};
