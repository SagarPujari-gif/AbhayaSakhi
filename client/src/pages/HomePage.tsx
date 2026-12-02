import React from 'react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { HeroSection } from '../components/landing/HeroSection';
import { TrustStrip } from '../components/landing/TrustStrip';
import { FeaturesSection } from '../components/landing/FeaturesSection';
import { HowItWorksSection } from '../components/landing/HowItWorksSection';
import { CommunitySafetySection } from '../components/landing/CommunitySafetySection';
import { PrivacySection } from '../components/landing/PrivacySection';
import { EmergencyNoticeSection } from '../components/landing/EmergencyNoticeSection';
import { FinalCtaSection } from '../components/landing/FinalCtaSection';

export const HomePage: React.FC = () => {
  useDocumentTitle('Safer Journeys. Stronger Communities. Accountable Places.');

  return (
    <>
      <HeroSection />
      <TrustStrip />
      <FeaturesSection />
      <HowItWorksSection />
      <CommunitySafetySection />
      <PrivacySection />
      <EmergencyNoticeSection />
      <FinalCtaSection />
    </>
  );
};
