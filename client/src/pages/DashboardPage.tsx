import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Bell,
  CheckCircle2,
  Clock,
  Lock,
  Map,
  Navigation,
  PhoneCall,
  Plus,
  Shield,
  SlidersHorizontal,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { RoleBadge } from '../components/common/RoleBadge';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { EmergencySosModal } from '../components/safety/EmergencySosModal';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  Notification,
  Select,
  StatusBadge,
} from '../components/ui';
import {
  checkInJourneyApi,
  endJourneyApi,
  getEligibleEmergencyContactsApi,
  getWorkspaceOverviewApi,
  startJourneyApi,
} from '../services/api';
import type { ActivityCategory, EmergencyEvent, WorkspaceOverview } from '../types/auth';
import { formatIndianDate, formatIndianDateTime, getInitials } from '../utils/formatters';

function formatRemaining(ms: number): string {
  const absSec = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const mins = Math.floor(absSec / 60);
  const secs = absSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const DashboardPage: React.FC = () => {
  useDocumentTitle('Dashboard');
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = user?.role === 'ADMIN';

  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [activeEmergency, setActiveEmergency] = useState<EmergencyEvent | null>(null);
  const [eligibleSosCount, setEligibleSosCount] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState<number>(() => Date.now());

  const [sosModalManual, setSosModalManual] = useState(false);
  const [journeyModalManual, setJourneyModalManual] = useState(false);

  const [journeyOrigin, setJourneyOrigin] = useState('');
  const [journeyDest, setJourneyDest] = useState('');
  const [journeyInterval, setJourneyInterval] = useState('15');
  const [journeyDuration, setJourneyDuration] = useState('45');
  const [isSubmittingJourney, setIsSubmittingJourney] = useState(false);

  const [activityFilter, setActivityFilter] = useState<'ALL' | ActivityCategory>('ALL');

  const fetchOverview = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    const [res, sosRes] = await Promise.all([
      getWorkspaceOverviewApi(),
      getEligibleEmergencyContactsApi(),
    ]);
    setIsLoading(false);

    if (res.success) {
      setOverview(res.data);
    } else {
      setErrorMessage(res.error);
    }

    if (sosRes.success) {
      setEligibleSosCount(sosRes.data.eligibleContacts.length);
      setActiveEmergency(sosRes.data.activeEvent);
    }
  }, []);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  const activeJourney = overview?.activeJourney ?? null;
  useEffect(() => {
    if (!activeJourney) return;
    const timer = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeJourney]);

  const actionParam = searchParams.get('action');
  const isSosOpen = sosModalManual || actionParam === 'sos';
  const isJourneyModalOpen =
    journeyModalManual || (actionParam === 'journey' && !activeJourney && !isLoading);

  const clearActionParam = () => {
    if (searchParams.has('action')) {
      const next = new URLSearchParams(searchParams);
      next.delete('action');
      setSearchParams(next, { replace: true });
    }
  };

  const handleCloseSos = () => {
    setSosModalManual(false);
    clearActionParam();
  };

  const handleCloseJourneyModal = () => {
    setJourneyModalManual(false);
    clearActionParam();
  };

  const handleStartJourney = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingJourney) return;
    setErrorMessage(null);

    if (journeyDest.trim().length < 2) {
      setErrorMessage('Enter a destination (at least 2 characters).');
      return;
    }

    setIsSubmittingJourney(true);
    const res = await startJourneyApi({
      originLabel: journeyOrigin.trim() || null,
      destinationLabel: journeyDest.trim(),
      intervalMinutes: Number(journeyInterval),
      estimatedDurationMinutes: Number(journeyDuration),
    });
    setIsSubmittingJourney(false);

    if (res.success) {
      setJourneyOrigin('');
      setJourneyDest('');
      handleCloseJourneyModal();
      setFeedbackNotice('Journey Guardian check-in session started.');
      await fetchOverview();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleCheckIn = async () => {
    if (!activeJourney || isSubmittingJourney) return;
    setIsSubmittingJourney(true);
    const res = await checkInJourneyApi(activeJourney.id);
    setIsSubmittingJourney(false);
    if (res.success) {
      setFeedbackNotice('Safety check-in recorded and timer reset.');
      await fetchOverview();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleEndJourney = async (status: 'COMPLETED' | 'CANCELLED') => {
    if (!activeJourney || isSubmittingJourney) return;
    setIsSubmittingJourney(true);
    const res = await endJourneyApi(activeJourney.id, status);
    setIsSubmittingJourney(false);
    if (res.success) {
      setFeedbackNotice(
        status === 'COMPLETED' ? 'Journey marked as safely completed.' : 'Journey cancelled.'
      );
      await fetchOverview();
    } else {
      setErrorMessage(res.error);
    }
  };

  const displayUser = overview?.user ?? user;
  const contacts = overview?.contacts ?? [];
  const journeyHistory = overview?.journeyHistory ?? [];
  const activityLogs = overview?.activityLogs ?? [];
  const privacy = overview?.privacy;

  const filteredActivities =
    activityFilter === 'ALL'
      ? activityLogs
      : activityLogs.filter((item) => item.category === activityFilter);

  const remainingMs = activeJourney
    ? new Date(activeJourney.nextCheckInAt).getTime() - nowTs
    : 0;
  const isOverdue = activeJourney ? remainingMs <= 0 : false;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <WorkspaceNav />

      {/* Welcome & Verification Header */}
      <Card
        padding="md"
        tone="subtle"
        className="border-[#D8C5A0]/80 shadow-[0_6px_24px_-10px_rgba(18,60,56,0.12)] flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full overflow-hidden bg-[#123C38] text-[#D8C5A0] flex items-center justify-center font-semibold text-base sm:text-lg border-2 border-[#D8C5A0] flex-shrink-0">
            {displayUser?.profilePhotoUrl ? (
              <img
                src={displayUser.profilePhotoUrl}
                alt={displayUser.fullName}
                className="w-full h-full object-cover"
              />
            ) : (
              <span>{getInitials(displayUser?.fullName)}</span>
            )}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-display text-xl sm:text-2xl lg:text-[1.75rem] font-semibold text-[#123C38] truncate">
                Welcome, {displayUser?.fullName}
              </h1>
              <RoleBadge role={displayUser?.role} size="sm" />
              <StatusBadge tone={displayUser?.isVerified ? 'success' : 'warning'} size="sm">
                {displayUser?.isVerified ? 'Email Verified' : 'Pending Verification'}
              </StatusBadge>
            </div>
            <p className="text-xs sm:text-sm text-[#5E6866] truncate">
              {displayUser?.email}
              {displayUser?.emailVerifiedAt
                ? ` • Verified ${formatIndianDate(displayUser.emailVerifiedAt)}`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="emergency"
            size="sm"
            onClick={() => setSosModalManual(true)}
            className="min-h-[40px]"
          >
            <Bell className="w-4 h-4 mr-1.5" />
            <span>Emergency SOS</span>
          </Button>

          <Link
            to="/profile"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl border border-[#E5E0D5] bg-white text-[#123C38] text-xs sm:text-sm font-semibold hover:bg-[#E8F0EB]/60 transition-colors"
          >
            <UserIcon className="w-4 h-4 text-[#116B68]" />
            <span>Profile</span>
          </Link>

          {isAdmin && (
            <Link
              to="/admin"
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-[#CDE0D5] bg-[#E8F0EB] text-[#116B68] text-xs sm:text-sm font-medium hover:bg-[#C8E4DF] transition-colors"
            >
              <Shield className="w-4 h-4" />
              <span>Admin Portal</span>
            </Link>
          )}
        </div>
      </Card>

      {feedbackNotice && (
        <Notification
          tone="success"
          message={feedbackNotice}
          onDismiss={() => setFeedbackNotice(null)}
        />
      )}

      {errorMessage && (
        <Notification
          tone="error"
          title="Workspace sync issue"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      )}

      {/* Active Emergency Alert Banner */}
      {activeEmergency && (
        <Card padding="md" className="border-2 border-[#E65D5D] bg-[#FDF2F2]">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <Bell className="w-4 h-4 text-[#E65D5D]" />
                <span className="text-sm font-bold text-[#991B1B]">
                  Emergency SOS Event in Progress ({activeEmergency.status})
                </span>
              </div>
              <p className="text-xs text-[#7F1D1D]">
                Activated {formatIndianDateTime(activeEmergency.activatedAt)} &bull;{' '}
                {activeEmergency.recipients?.length ?? 0} selected recipient(s)
              </p>
            </div>
            <Link
              to="/emergency-support"
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-4 py-1.5 rounded-lg bg-[#E65D5D] text-white text-xs sm:text-sm font-semibold hover:bg-[#D24848]"
            >
              <span>View Active Emergency</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </Card>
      )}

      {/* Active Journey Status Banner */}
      {activeJourney && (
        <Card
          padding="md"
          tone={isOverdue ? 'default' : 'mutedTeal'}
          className={isOverdue ? 'border-[#FDE68A] bg-[#FFFBEB]' : ''}
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Clock
                className={`w-5 h-5 mt-0.5 flex-shrink-0 ${
                  isOverdue ? 'text-[#B45309]' : 'text-[#116B68]'
                }`}
              />
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-semibold text-[#242B2A]">
                    {activeJourney.status === 'DRAFT'
                      ? 'Draft Journey'
                      : activeJourney.status === 'ESCALATED'
                      ? 'Escalated Journey'
                      : isOverdue || activeJourney.status === 'OVERDUE_WARNING'
                      ? 'Check-In / Arrival Due'
                      : 'Active Journey'}
                    :{' '}
                    {activeJourney.originLabel
                      ? `${activeJourney.originLabel} -> ${activeJourney.destinationLabel}`
                      : activeJourney.destinationLabel}
                  </p>
                  <StatusBadge
                    tone={
                      activeJourney.status === 'ESCALATED'
                        ? 'emergency'
                        : isOverdue || activeJourney.status === 'OVERDUE_WARNING'
                        ? 'warning'
                        : activeJourney.status === 'DRAFT'
                        ? 'primary'
                        : 'success'
                    }
                    size="sm"
                  >
                    {activeJourney.status}
                  </StatusBadge>
                  {activeJourney.sharingState && (
                    <StatusBadge
                      tone={
                        activeJourney.sharingState === 'LIVE'
                          ? 'success'
                          : activeJourney.sharingState === 'PAUSED'
                          ? 'warning'
                          : 'neutral'
                      }
                      size="sm"
                    >
                      GPS: {activeJourney.sharingState}
                    </StatusBadge>
                  )}
                </div>
                <p className="text-xs text-[#5E6866]">
                  {isOverdue
                    ? `Overdue by ${formatRemaining(remainingMs)}`
                    : `Next check-in in ${formatRemaining(remainingMs)}`}
                  {' • '}ETA: {formatIndianDateTime(activeJourney.estimatedArrivalAt)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={isSubmittingJourney}
                onClick={() => void handleCheckIn()}
              >
                <CheckCircle2 className="w-4 h-4 mr-1" />
                <span>Check In Safe</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={isSubmittingJourney}
                onClick={() => void handleEndJourney('COMPLETED')}
              >
                Complete Journey
              </Button>
              <Link
                to="/journey-guardian"
                className="text-xs font-semibold text-[#116B68] hover:underline px-2"
              >
                Full View &rarr;
              </Link>
            </div>
          </div>
        </Card>
      )}

      {isLoading ? (
        <LoadingState label="Loading your personal safety workspace..." />
      ) : (
        <>
          {/* Core Personal Safety Cards (2x2 on desktop, SOS first on mobile) */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* 1. Prominent Emergency SOS Card */}
            <Card
              padding="lg"
              className="flex flex-col justify-between gap-4 border-[#F5C2C2] bg-white"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-[#FDF2F2] border border-[#F5C2C2] flex items-center justify-center">
                      <Bell className="w-5 h-5 text-[#E65D5D]" />
                    </div>
                    <h2 className="text-base sm:text-lg font-semibold text-[#242B2A]">
                      Emergency SOS
                    </h2>
                  </div>
                  <StatusBadge tone="emergency" size="sm">
                    5s Safety Buffer
                  </StatusBadge>
                </div>

                <p className="text-xs sm:text-sm text-[#5E6866] leading-relaxed">
                  Select verified, consenting trusted contacts ({eligibleSosCount} currently eligible), optionally share coordinates, or use the manual 112 dialer after a 5-second safeguard.
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to="/emergency-support"
                    className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#E65D5D] text-white text-sm font-semibold hover:bg-[#D24848] transition-colors"
                  >
                    <Bell className="w-4 h-4" />
                    <span>Open SOS Console</span>
                  </Link>
                  <a
                    href="tel:112"
                    className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg border border-[#F5C2C2] bg-[#FDF2F2] text-[#B91C1C] text-sm font-semibold hover:bg-[#FCE5E5] transition-colors"
                  >
                    <PhoneCall className="w-4 h-4" />
                    <span>Dial 112</span>
                  </a>
                </div>
                <Link
                  to="/emergency-support"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#B91C1C] hover:underline"
                >
                  <span>
                    {activeEmergency
                      ? 'View Active Emergency Status & History'
                      : 'Select Recipients & Configure Emergency Alert'}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </Card>

            {/* 2. Journey Guardian Card */}
            <Card padding="lg" className="flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center">
                      <Navigation className="w-5 h-5 text-[#116B68]" />
                    </div>
                    <h2 className="text-base sm:text-lg font-semibold text-[#242B2A]">
                      Journey Guardian
                    </h2>
                  </div>
                  <StatusBadge
                    tone={
                      activeJourney
                        ? activeJourney.status === 'ESCALATED'
                          ? 'emergency'
                          : activeJourney.status === 'OVERDUE_WARNING'
                          ? 'warning'
                          : activeJourney.status === 'DRAFT'
                          ? 'primary'
                          : 'success'
                        : 'primary'
                    }
                    size="sm"
                  >
                    {activeJourney
                      ? activeJourney.status === 'DRAFT'
                        ? 'Draft Ready'
                        : activeJourney.sharingState
                        ? `${activeJourney.status} • GPS ${activeJourney.sharingState}`
                        : activeJourney.status
                      : `${journeyHistory.length} History`}
                  </StatusBadge>
                </div>

                {activeJourney ? (
                  <div className="p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-xs space-y-1">
                    <p className="font-semibold text-[#242B2A]">
                      Destination: {activeJourney.destinationLabel}
                    </p>
                    <p className="text-[#5E6866]">
                      Status: {activeJourney.status} &bull; GPS:{' '}
                      {activeJourney.sharingState ?? 'OFF'} &bull; ETA:{' '}
                      {formatIndianDateTime(activeJourney.estimatedArrivalAt)}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs sm:text-sm text-[#5E6866] leading-relaxed">
                    Create a monitored journey, select verified trusted contacts, share live browser GPS updates with explicit consent, and trigger missed-ETA escalation alerts.
                  </p>
                )}
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {activeJourney ? (
                    <Button
                      variant="primary"
                      className="flex-1"
                      disabled={isSubmittingJourney}
                      onClick={() => void handleCheckIn()}
                    >
                      Check In Safe
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      className="flex-1"
                      onClick={() => setJourneyModalManual(true)}
                    >
                      <Plus className="w-4 h-4 mr-1" />
                      <span>Start a Journey</span>
                    </Button>
                  )}
                  <Link
                    to="/journey-guardian"
                    className="inline-flex items-center justify-center min-h-[42px] px-4 py-2 rounded-lg border border-[#E5E0D5] bg-white text-[#242B2A] text-sm font-medium hover:bg-[#FAF8F3] transition-colors"
                  >
                    {activeJourney ? 'View Details' : 'History'}
                  </Link>
                </div>
                <Link
                  to="/journey-guardian"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#116B68] hover:underline"
                >
                  <span>Open Journey Guardian Workspace</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </Card>

            {/* 3. Trusted Contacts Card */}
            <Card padding="lg" className="flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center">
                      <Users className="w-5 h-5 text-[#116B68]" />
                    </div>
                    <h2 className="text-base sm:text-lg font-semibold text-[#242B2A]">
                      Trusted Contacts
                    </h2>
                  </div>
                  <StatusBadge tone="neutral" size="sm">
                    {contacts.length} Saved
                  </StatusBadge>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5]">
                    <span className="text-[#5E6866] block">Total Contacts</span>
                    <span className="text-base font-bold text-[#242B2A]">
                      {overview?.contactStats?.total ?? contacts.length}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5]">
                    <span className="text-[#5E6866] block">Verified Emails</span>
                    <span className="text-base font-bold text-[#116B68]">
                      {overview?.contactStats?.verified ??
                        contacts.filter((c) => c.emailVerified).length}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5]">
                    <span className="text-[#5E6866] block">Pending Invites</span>
                    <span className="text-base font-bold text-[#B45309]">
                      {overview?.contactStats?.pendingInvitations ??
                        contacts.filter((c) => c.invitationStatus === 'PENDING').length}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5]">
                    <span className="text-[#5E6866] block">SOS Permitted</span>
                    <span className="text-base font-bold text-[#B91C1C]">
                      {overview?.contactStats?.emergencyPermitted ??
                        contacts.filter((c) => c.canReceiveSos).length}
                    </span>
                  </div>
                </div>

                {contacts.length === 0 ? (
                  <p className="text-xs sm:text-sm text-[#5E6866] leading-relaxed">
                    No trusted contacts added yet. Add contacts, verify their email, and request invitation consent.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {contacts.slice(0, 2).map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-[#242B2A] truncate">
                            {c.contactName}
                            {c.relationship ? ` (${c.relationship})` : ''}
                          </p>
                          <p className="text-[#5E6866] truncate">
                            {c.email || c.phoneNumber} &bull; Invite: {c.invitationStatus}
                          </p>
                        </div>
                        <StatusBadge
                          tone={c.isActiveTrusted ? 'success' : c.emailVerified ? 'primary' : 'warning'}
                          size="sm"
                        >
                          {c.isActiveTrusted
                            ? 'Active Trusted'
                            : c.emailVerified
                              ? 'Email Verified'
                              : 'Unverified'}
                        </StatusBadge>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/trusted-contacts"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#E8F0EB]/75 border border-[#CDE0D5] text-[#116B68] text-sm font-semibold hover:bg-[#E8F0EB] transition-colors"
                >
                  <span>
                    {contacts.length === 0 ? 'Add Trusted Contact' : 'Manage Contacts & Permissions'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </div>
            </Card>

            {/* 4. Community Safety Card */}
            <Card padding="lg" className="flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-[#E8F0EB] border border-[#CDE0D5] flex items-center justify-center">
                      <Map className="w-5 h-5 text-[#116B68]" />
                    </div>
                    <h2 className="text-base sm:text-lg font-semibold text-[#242B2A]">
                      Community Safety
                    </h2>
                  </div>
                  <StatusBadge tone="primary" size="sm">
                    {overview?.safetyReportsCount ?? 0} Reports Live
                  </StatusBadge>
                </div>

                <p className="text-xs sm:text-sm text-[#5E6866] leading-relaxed">
                  Explore the interactive OpenStreetMap Safety Intelligence Map, inspect OSM public facilities, view community-submitted concerns vs. moderator-reviewed findings, or request a Safe Exit route.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/safety-map"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552] transition-colors"
                >
                  <Map className="w-4 h-4" />
                  <span>Explore Safety Map</span>
                </Link>
                <Link
                  to="/safety-map?view=report"
                  className="flex-1 inline-flex items-center justify-center min-h-[42px] px-4 py-2 rounded-lg border border-[#CDE0D5] bg-[#E8F0EB]/65 text-[#116B68] text-sm font-semibold hover:bg-[#E8F0EB] transition-colors"
                >
                  Report Concern
                </Link>
              </div>
            </Card>
          </section>

          {/* Bottom Split: Real Recent Activity + Privacy & Profile Shortcuts */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Real User-Specific Recent Activity */}
            <Card padding="lg" className="lg:col-span-2 space-y-4">
              <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="w-5 h-5 text-[#116B68]" />
                  <CardTitle>Recent Activity</CardTitle>
                </div>
                <div className="flex flex-wrap gap-1 text-xs">
                  {(['ALL', 'ACCOUNT', 'JOURNEY', 'EMERGENCY', 'CONTACT', 'PRIVACY'] as const).map(
                    (cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setActivityFilter(cat)}
                        className={`px-2 py-1 rounded-md font-medium transition-colors ${
                          activityFilter === cat
                            ? 'bg-[#116B68] text-white'
                            : 'bg-[#FAF8F3] text-[#5E6866] hover:text-[#242B2A]'
                        }`}
                      >
                        {cat === 'ALL'
                          ? 'All'
                          : cat.charAt(0) + cat.slice(1).toLowerCase()}
                      </button>
                    )
                  )}
                </div>
              </CardHeader>

              {filteredActivities.length === 0 ? (
                <EmptyState
                  icon={<Activity className="w-6 h-6 text-[#5E6866]" />}
                  title={
                    activityFilter === 'ALL'
                      ? 'No safety workspace activity recorded yet'
                      : `No ${activityFilter.toLowerCase()} events recorded`
                  }
                  description="Your real account updates, journey check-ins, contact changes, and privacy updates appear here as you use AbhayaSakhi."
                />
              ) : (
                <div className="divide-y divide-[#EFECE4]">
                  {filteredActivities.map((item) => (
                    <div
                      key={item.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs sm:text-sm"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-[#242B2A]">{item.title}</span>
                          <StatusBadge tone="neutral" size="sm">
                            {item.category}
                          </StatusBadge>
                        </div>
                        {item.detail && <p className="text-xs text-[#5E6866]">{item.detail}</p>}
                      </div>
                      <span className="text-xs text-[#5E6866] whitespace-nowrap">
                        {formatIndianDateTime(item.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* Privacy & Profile Shortcuts */}
            <Card padding="lg" className="space-y-4">
              <CardHeader className="flex items-center gap-2">
                <Lock className="w-5 h-5 text-[#116B68]" />
                <CardTitle>Privacy &amp; Account Shortcuts</CardTitle>
              </CardHeader>

              <div className="p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[#5E6866]">Location Consent</span>
                  <StatusBadge
                    tone={privacy?.locationPermissionGranted ? 'success' : 'neutral'}
                    size="sm"
                  >
                    {privacy?.locationPermissionGranted ? 'Granted' : 'Off by Default'}
                  </StatusBadge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#5E6866]">Phone Number</span>
                  <span className="font-medium text-[#242B2A]">
                    {displayUser?.phoneNumber || 'Not set'}
                  </span>
                </div>
              </div>

              <div className="space-y-2 text-xs sm:text-sm">
                <Link
                  to="/profile"
                  className="flex items-center justify-between p-2.5 rounded-lg border border-[#E5E0D5] hover:border-[#116B68] hover:bg-[#FAF8F3] transition-colors"
                >
                  <span className="inline-flex items-center gap-2 font-medium text-[#242B2A]">
                    <UserIcon className="w-4 h-4 text-[#116B68]" />
                    <span>Profile &amp; Account Settings</span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-[#5E6866]" />
                </Link>

                <Link
                  to="/privacy#permissions"
                  className="flex items-center justify-between p-2.5 rounded-lg border border-[#E5E0D5] hover:border-[#116B68] hover:bg-[#FAF8F3] transition-colors"
                >
                  <span className="inline-flex items-center gap-2 font-medium text-[#242B2A]">
                    <SlidersHorizontal className="w-4 h-4 text-[#116B68]" />
                    <span>Location-Sharing Permissions</span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-[#5E6866]" />
                </Link>

                <Link
                  to="/privacy"
                  className="flex items-center justify-between p-2.5 rounded-lg border border-[#E5E0D5] hover:border-[#116B68] hover:bg-[#FAF8F3] transition-colors"
                >
                  <span className="inline-flex items-center gap-2 font-medium text-[#242B2A]">
                    <Shield className="w-4 h-4 text-[#116B68]" />
                    <span>Privacy Settings &amp; Controls</span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-[#5E6866]" />
                </Link>

                <Link
                  to="/trusted-contacts"
                  className="flex items-center justify-between p-2.5 rounded-lg border border-[#E5E0D5] hover:border-[#116B68] hover:bg-[#FAF8F3] transition-colors"
                >
                  <span className="inline-flex items-center gap-2 font-medium text-[#242B2A]">
                    <Users className="w-4 h-4 text-[#116B68]" />
                    <span>Trusted Contacts ({contacts.length})</span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-[#5E6866]" />
                </Link>
              </div>
            </Card>
          </div>
        </>
      )}

      {/* Shared Emergency SOS Confirmation Modal */}
      <EmergencySosModal
        isOpen={isSosOpen}
        onClose={handleCloseSos}
        contacts={contacts}
      />

      {/* Start Journey Modal */}
      <Modal
        isOpen={isJourneyModalOpen}
        onClose={handleCloseJourneyModal}
        title="Start Journey Guardian Session"
        subtitle="Creates a check-in schedule with estimated arrival in PostgreSQL"
      >
        <form onSubmit={handleStartJourney} className="space-y-4">
          <Input
            id="dashOrigin"
            type="text"
            label="Starting Point (optional)"
            value={journeyOrigin}
            onChange={(e) => setJourneyOrigin(e.target.value)}
            placeholder="e.g., Library, Office Gate"
          />

          <Input
            id="dashDest"
            type="text"
            label="Destination"
            required
            value={journeyDest}
            onChange={(e) => setJourneyDest(e.target.value)}
            placeholder="e.g., Home, Hostel, Metro Station"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              id="dashInterval"
              label="Check-In Interval"
              value={journeyInterval}
              onChange={(e) => setJourneyInterval(e.target.value)}
              options={[
                { value: '10', label: 'Every 10 minutes' },
                { value: '15', label: 'Every 15 minutes' },
                { value: '30', label: 'Every 30 minutes' },
                { value: '60', label: 'Every 60 minutes' },
              ]}
            />
            <Select
              id="dashDuration"
              label="Estimated Duration"
              value={journeyDuration}
              onChange={(e) => setJourneyDuration(e.target.value)}
              options={[
                { value: '20', label: '20 minutes' },
                { value: '30', label: '30 minutes' },
                { value: '45', label: '45 minutes' },
                { value: '60', label: '60 minutes' },
                { value: '90', label: '90 minutes' },
              ]}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={handleCloseJourneyModal}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              isLoading={isSubmittingJourney}
              loadingText="Starting..."
            >
              Start Journey
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
