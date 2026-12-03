import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, ShieldCheck, UserCheck, XCircle } from 'lucide-react';
import {
  getContactInvitationApi,
  respondToContactInvitationApi,
} from '../services/api';
import type { ContactInvitationPreview } from '../types/auth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { PushNotificationCard } from '../components/safety/PushNotificationCard';
import {
  Button,
  Card,
  LoadingState,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';

export const ContactInvitationPage: React.FC = () => {
  useDocumentTitle('Trusted Contact Invitation');
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';

  const [invitation, setInvitation] = useState<ContactInvitationPreview | null>(null);
  const [isLoading, setIsLoading] = useState(Boolean(token));
  const [errorMessage, setErrorMessage] = useState<string | null>(
    token ? null : 'Missing invitation token. Open the full link from your email.'
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [completedDecision, setCompletedDecision] = useState<{
    decision: 'ACCEPTED' | 'DECLINED';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    const loadInvitation = async () => {
      setIsLoading(true);
      const res = await getContactInvitationApi(token);
      if (!active) return;
      setIsLoading(false);
      if (res.success) {
        setInvitation(res.data);
      } else {
        setErrorMessage(res.error);
      }
    };
    void loadInvitation();
    return () => {
      active = false;
    };
  }, [token]);

  const handleDecision = async (decision: 'ACCEPTED' | 'DECLINED') => {
    if (!token || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    const res = await respondToContactInvitationApi(token, decision);
    setIsSubmitting(false);

    if (res.success) {
      setCompletedDecision({
        decision: res.data.decision,
        message: res.message || `Invitation ${decision.toLowerCase()}.`,
      });
    } else {
      setErrorMessage(res.error);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8F8] py-10 px-4">
      <div className="max-w-lg mx-auto space-y-5">
        <div className="flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#697575] hover:text-[#116B68]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to AbhayaSakhi</span>
          </Link>
          <BrandLogo size="sm" />
        </div>

        <Card padding="lg" className="space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#DCEFEB] border border-[#BFDCD6] flex items-center justify-center">
              <UserCheck className="w-5 h-5 text-[#116B68]" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-[#202B2B]">
                Trusted Contact Invitation
              </h1>
              <p className="text-xs text-[#697575]">
                Explicit consent review before any safety information is shared
              </p>
            </div>
          </div>

          {isLoading ? (
            <LoadingState label="Validating invitation link..." />
          ) : completedDecision ? (
            <div className="space-y-4">
              <Notification
                tone={completedDecision.decision === 'ACCEPTED' ? 'success' : 'info'}
                title={
                  completedDecision.decision === 'ACCEPTED'
                    ? 'Invitation Accepted'
                    : 'Invitation Declined'
                }
                message={completedDecision.message}
              />
              {completedDecision.decision === 'ACCEPTED' && token && (
                <PushNotificationCard
                  invitationToken={token}
                  title="Enable Browser Push Alerts for Emergency SOS"
                />
              )}
              <Link
                to="/"
                className="w-full inline-flex items-center justify-center min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552]"
              >
                Return to Home
              </Link>
            </div>
          ) : errorMessage || !invitation ? (
            <div className="space-y-4">
              <Notification
                tone="error"
                title="Invitation Unavailable"
                message={errorMessage || 'Invalid or expired invitation link.'}
              />
              <Link
                to="/"
                className="w-full inline-flex items-center justify-center min-h-[42px] px-4 py-2 rounded-lg border border-[#DCE3E2] bg-white text-[#202B2B] text-sm font-medium hover:bg-[#F6F8F8]"
              >
                Return to Home
              </Link>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="p-4 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-2 text-xs sm:text-sm">
                <p className="text-[#202B2B]">
                  <strong>{invitation.inviterName}</strong> invited you (
                  <strong>{invitation.contactName}</strong>
                  {invitation.relationship ? `, ${invitation.relationship}` : ''}) to act as a{' '}
                  <strong>Trusted Contact</strong> on AbhayaSakhi.
                </p>
                <p className="text-xs text-[#697575]">
                  Being a Trusted Contact means you consent to receive safety updates according to the permissions listed below. Accepting or declining is recorded immediately and can be revoked anytime.
                </p>
              </div>

              <div className="space-y-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#202B2B]">
                  Information Permissions Requested
                </h2>
                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between p-2.5 rounded-lg border border-[#DCE3E2]">
                    <span>Emergency SOS notifications</span>
                    <StatusBadge
                      tone={invitation.permissions.canReceiveSos ? 'primary' : 'neutral'}
                      size="sm"
                    >
                      {invitation.permissions.canReceiveSos ? 'Included' : 'Not Included'}
                    </StatusBadge>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-lg border border-[#DCE3E2]">
                    <span>Journey check-in updates</span>
                    <StatusBadge
                      tone={invitation.permissions.canViewJourney ? 'primary' : 'neutral'}
                      size="sm"
                    >
                      {invitation.permissions.canViewJourney ? 'Included' : 'Not Included'}
                    </StatusBadge>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-lg border border-[#DCE3E2]">
                    <span>Shared journey location visibility</span>
                    <StatusBadge
                      tone={invitation.permissions.canViewLocation ? 'primary' : 'neutral'}
                      size="sm"
                    >
                      {invitation.permissions.canViewLocation ? 'Included' : 'Off'}
                    </StatusBadge>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs text-[#697575]">
                <ShieldCheck className="w-4 h-4 text-[#116B68] flex-shrink-0" />
                <span>
                  This invitation expires on {formatIndianDateTime(invitation.expiresAt)}.
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                <Button
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => void handleDecision('DECLINED')}
                >
                  <XCircle className="w-4 h-4 mr-1.5" />
                  <span>Decline</span>
                </Button>
                <Button
                  variant="primary"
                  isLoading={isSubmitting}
                  loadingText="Submitting..."
                  onClick={() => void handleDecision('ACCEPTED')}
                >
                  <CheckCircle2 className="w-4 h-4 mr-1.5" />
                  <span>Accept &amp; Consent</span>
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};
