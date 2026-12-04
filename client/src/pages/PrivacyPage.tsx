import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Database,
  EyeOff,
  Lock,
  MapPinOff,
  ShieldCheck,
  SlidersHorizontal,
  ToggleRight,
  UserCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { Button, Card, LoadingState, Notification, StatusBadge } from '../components/ui';
import {
  getPrivacySettingsApi,
  stopAllLocationSharingApi,
  updatePrivacySettingsApi,
} from '../services/api';
import type { PrivacySettings } from '../types/auth';

export const PrivacyPage: React.FC = () => {
  useDocumentTitle('Privacy & User Controls');
  const { isAuthenticated, user } = useAuth();

  const [privacy, setPrivacy] = useState<PrivacySettings | null>(null);
  const [isLoadingSettings, setIsLoadingSettings] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null
  );

  useEffect(() => {
    if (!isAuthenticated) {
      setPrivacy(null);
      return;
    }
    let active = true;
    const loadSettings = async () => {
      setIsLoadingSettings(true);
      const res = await getPrivacySettingsApi();
      if (!active) return;
      setIsLoadingSettings(false);
      if (res.success) {
        setPrivacy(res.data);
      } else {
        setFeedback({ tone: 'error', message: res.error });
      }
    };
    void loadSettings();
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  const handleToggleSetting = async (
    field: 'locationPermissionGranted' | 'shareJourneyWithContacts'
  ) => {
    if (!privacy || isSaving) return;
    setIsSaving(true);
    setFeedback(null);
    const res = await updatePrivacySettingsApi({
      [field]: !privacy[field],
    });
    setIsSaving(false);

    if (res.success) {
      setPrivacy(res.data);
      setFeedback({ tone: 'success', message: 'Privacy permission saved to your account.' });
    } else {
      setFeedback({ tone: 'error', message: res.error });
    }
  };

  const handleStopAllSharing = async () => {
    if (isSaving) return;
    setIsSaving(true);
    setFeedback(null);
    const res = await stopAllLocationSharingApi();
    setIsSaving(false);

    if (res.success) {
      setPrivacy(res.data.privacy);
      setFeedback({
        tone: 'success',
        message:
          res.message ||
          `Stopped live location sharing across ${res.data.stoppedCount} active journey(s) and cleared coordinates.`,
      });
    } else {
      setFeedback({ tone: 'error', message: res.error });
    }
  };

  const sections = [
    {
      icon: <ToggleRight className="w-5 h-5 text-[#116B68]" />,
      title: '1. Location Permissions & Explicit Consent',
      status: 'Off by Default',
      statusTone: 'primary' as const,
      summary:
        'AbhayaSakhi keeps location-sharing off by default. Preferences below record your consent setting in PostgreSQL without transmitting continuous GPS telemetry.',
      details: [
        'Journey Guardian logs expected arrival times and check-in timestamps without broadcasting live coordinates.',
      ],
    },
    {
      icon: <Users className="w-5 h-5 text-[#116B68]" />,
      title: '2. Trusted Contact Permissions',
      status: 'Per-Contact Controls',
      statusTone: 'success' as const,
      summary:
        'You control each trusted contact separately, including whether they appear for journey visibility or emergency SOS calling.',
      details: [
        'Manage or delete any trusted contact at any time from your Trusted Contacts page.',
      ],
    },
    {
      icon: <EyeOff className="w-5 h-5 text-[#116B68]" />,
      title: '3. Live Location Visibility Boundaries',
      status: 'Never Public',
      statusTone: 'success' as const,
      summary:
        'Personal coordinates are never plotted on the Community Safety Map or visible to unapproved community users.',
      details: [
        'The safety map tracks civic infrastructure categories (streetlights, bus stops, pathways) only.',
      ],
    },
    {
      icon: <MapPinOff className="w-5 h-5 text-[#116B68]" />,
      title: '4. Stop Sharing & Revoke Sessions',
      status: 'Active Controls',
      statusTone: 'success' as const,
      summary:
        'End active journeys immediately on Dashboard or Journey Guardian, turn off consent toggles below, delete profile photos, or sign out.',
      details: [
        'Signing out clears HttpOnly cookies and bumps your PostgreSQL token_version so prior session tokens stop working.',
      ],
    },
    {
      icon: <UserCheck className="w-5 h-5 text-[#116B68]" />,
      title: '5. Community Report Privacy',
      status: 'Moderated Design',
      statusTone: 'primary' as const,
      summary:
        'Community hazard submissions focus on public physical spaces and avoid exposing personal identities publicly.',
      details: [
        'Pending backend concern APIs are explicitly disclosed on the Safety Map rather than simulated.',
      ],
    },
    {
      icon: <Database className="w-5 h-5 text-[#116B68]" />,
      title: '6. Data Retention & Stored Records',
      status: 'PostgreSQL + Cookies',
      statusTone: 'neutral' as const,
      summary:
        'Account records are stored in PostgreSQL with bcrypt password hashing and HttpOnly session cookies, though no system can claim absolute security.',
      details: [
        'Stored user-scoped records: profile fields, consent settings, trusted contacts, journey logs, and user activity history.',
      ],
    },
  ];

  return (
    <div id="privacy-top" className="bg-[#FAF8F3] min-h-screen py-8">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
        {isAuthenticated && <WorkspaceNav />}

        <div className="space-y-2">
          <Link
            to={isAuthenticated ? '/dashboard' : '/'}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5E6866] hover:text-[#116B68] transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{isAuthenticated ? 'Back to Dashboard' : 'Back to Home'}</span>
          </Link>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl sm:text-3xl font-bold text-[#242B2A]">
              Privacy &amp; User Controls
            </h1>
            <StatusBadge tone="primary" size="md">
              Consent-First Design
            </StatusBadge>
          </div>
          <p className="text-xs sm:text-sm text-[#5E6866] max-w-2xl leading-relaxed">
            Transparent privacy commitments and live permission settings for your AbhayaSakhi account.
          </p>
        </div>

        {/* Live Authenticated Consent Controls */}
        {isAuthenticated && (
          <Card id="permissions" padding="lg" className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center flex-shrink-0">
                <SlidersHorizontal className="w-5 h-5 text-[#116B68]" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-semibold text-[#242B2A]">
                  Your Live Privacy &amp; Location Permissions
                </h2>
                <p className="text-xs sm:text-sm text-[#5E6866]">
                  Changes below persist directly to PostgreSQL for {user?.email}.
                </p>
              </div>
            </div>

            {feedback && (
              <Notification
                tone={feedback.tone}
                message={feedback.message}
                onDismiss={() => setFeedback(null)}
              />
            )}

            {isLoadingSettings || !privacy ? (
              <LoadingState label="Loading your privacy permissions..." />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] cursor-pointer">
                  <div className="space-y-1">
                    <span className="text-sm font-semibold text-[#242B2A] block">
                      Location-Sharing Permission Preference
                    </span>
                    <span className="text-xs text-[#5E6866] block">
                      Indicates explicit user consent preference for future opt-in location safety tools (off by default).
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={privacy.locationPermissionGranted}
                    disabled={isSaving}
                    onChange={() => void handleToggleSetting('locationPermissionGranted')}
                    className="mt-1 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68] focus:ring-[#116B68]"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] cursor-pointer">
                  <div className="space-y-1">
                    <span className="text-sm font-semibold text-[#242B2A] block">
                      Allow Journey Status Visibility for Approved Contacts
                    </span>
                    <span className="text-xs text-[#5E6866] block">
                      Controls whether contacts marked with journey permission may view your commute status once sharing is enabled.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={privacy.shareJourneyWithContacts}
                    disabled={isSaving}
                    onChange={() => void handleToggleSetting('shareJourneyWithContacts')}
                    className="mt-1 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68] focus:ring-[#116B68]"
                  />
                </label>
              </div>
            )}

            {isAuthenticated && privacy && (
              <div className="pt-3 border-t border-[#EFECE4] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-[#5E6866]">
                  Need to halt everything immediately? Stop all active Journey Guardian location sharing, clear stored GPS breadcrumbs, and switch location permission OFF.
                </div>
                <div className="flex flex-wrap gap-2 flex-shrink-0">
                  <Button
                    size="sm"
                    variant="emergency"
                    isLoading={isSaving}
                    onClick={() => void handleStopAllSharing()}
                  >
                    <MapPinOff className="w-3.5 h-3.5 mr-1.5" />
                    <span>Stop All Active Sharing</span>
                  </Button>
                  <Link
                    to="/journey-guardian"
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border border-[#E5E0D5] bg-white text-xs font-medium text-[#242B2A] hover:bg-[#FAF8F3]"
                  >
                    Review Active Journey
                  </Link>
                </div>
              </div>
            )}
          </Card>
        )}

        {/* Policy Breakdown Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {sections.map((section) => (
            <Card key={section.title} padding="md" className="flex flex-col justify-between gap-3">
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-[#E8F0EB]/80 flex items-center justify-center flex-shrink-0">
                      {section.icon}
                    </div>
                    <h2 className="text-sm sm:text-base font-semibold text-[#242B2A]">
                      {section.title}
                    </h2>
                  </div>
                  <StatusBadge tone={section.statusTone} size="sm">
                    {section.status}
                  </StatusBadge>
                </div>

                <p className="text-xs sm:text-sm text-[#242B2A] leading-relaxed">
                  {section.summary}
                </p>

                <ul className="space-y-1.5 text-xs text-[#5E6866] list-disc pl-4">
                  {section.details.map((detail) => (
                    <li key={detail} className="leading-relaxed">
                      {detail}
                    </li>
                  ))}
                </ul>
              </div>
            </Card>
          ))}
        </div>

        {/* Account Control Links */}
        <Card padding="lg" className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-base sm:text-lg font-semibold text-[#242B2A]">
              Connected Account &amp; Workspace Controls
            </h2>
            <p className="text-xs sm:text-sm text-[#5E6866]">
              {isAuthenticated
                ? 'Jump directly to profile details, trusted contacts, or your journey workspace.'
                : 'Sign in or create an account to configure your personal privacy permissions and trusted contacts.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isAuthenticated ? (
              <>
                <Link
                  to="/profile"
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552] transition-colors"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>Manage Profile &amp; Photo</span>
                </Link>
                <Link
                  to="/trusted-contacts"
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg border border-[#CDE0D5] bg-[#E8F0EB]/65 text-[#116B68] text-sm font-medium hover:bg-[#E8F0EB] transition-colors"
                >
                  <span>Trusted Contacts</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </>
            ) : (
              <>
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552] transition-colors"
                >
                  <Lock className="w-4 h-4" />
                  <span>Sign In to Privacy Controls</span>
                </Link>
                <Link
                  to="/register"
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg border border-[#CDE0D5] bg-[#E8F0EB]/65 text-[#116B68] text-sm font-medium hover:bg-[#E8F0EB] transition-colors"
                >
                  <span>Create Verified Account</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </>
            )}

            <Link
              to="/safety-map"
              className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg border border-[#E5E0D5] bg-white text-[#242B2A] text-sm font-medium hover:bg-[#FAF8F3] transition-colors"
            >
              <span>View Community Safety Map</span>
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
};
