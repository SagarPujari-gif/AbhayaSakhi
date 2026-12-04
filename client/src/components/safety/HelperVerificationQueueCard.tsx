import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, ShieldX, UserCheck } from 'lucide-react';
import {
  adminUpdateHelperVerificationApi,
  getAdminHelperQueueApi,
} from '../../services/api';
import type { AdminHelperApplication, HelperVerificationStatus } from '../../types/auth';
import { formatIndianDateTime } from '../../utils/formatters';
import { Button, Card, CardHeader, CardTitle, EmptyState, Notification, StatusBadge } from '../ui';

interface HelperVerificationQueueCardProps {
  currentUserId?: string;
  onUpdated?: () => void;
}

export const HelperVerificationQueueCard: React.FC<HelperVerificationQueueCardProps> = ({
  currentUserId,
  onUpdated,
}) => {
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [applications, setApplications] = useState<AdminHelperApplication[]>([]);
  const [schemaReady, setSchemaReady] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [actingUserId, setActingUserId] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setIsLoading(true);
    const res = await getAdminHelperQueueApi(statusFilter);
    setIsLoading(false);
    if (res.success) {
      setSchemaReady(res.data.schemaReady);
      setApplications(res.data.applications);
      setErrorMessage(null);
    } else {
      setErrorMessage(res.error);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleDecision = async (targetUserId: string, nextStatus: HelperVerificationStatus) => {
    if (actingUserId) return;
    setActingUserId(targetUserId);
    setErrorMessage(null);
    setFeedback(null);

    const res = await adminUpdateHelperVerificationApi(
      targetUserId,
      nextStatus,
      reviewNotes[targetUserId]
    );
    setActingUserId(null);

    if (res.success) {
      setFeedback(res.message || `Updated helper status to ${nextStatus}.`);
      setReviewNotes((prev) => ({ ...prev, [targetUserId]: '' }));
      await loadQueue();
      onUpdated?.();
    } else {
      setErrorMessage(res.error);
    }
  };

  return (
    <Card padding="lg" className="space-y-4 border border-[#DCE3E2]">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#EDF2F1]">
        <div className="flex items-center gap-2">
          <UserCheck className="w-5 h-5 text-[#116B68]" />
          <div>
            <CardTitle>Helper Verification Queue (Admin &amp; Moderator)</CardTitle>
            <p className="text-xs text-[#697575]">
              Review opted-in nearby helper applications before they can switch to AVAILABLE or view redacted 1 km requests. Standby coordinates stay hidden.
            </p>
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={() => void loadQueue()} disabled={isLoading}>
          <RefreshCw className={`w-3.5 h-3.5 mr-1 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </Button>
      </CardHeader>

      {feedback && (
        <Notification tone="success" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {errorMessage && (
        <Notification tone="error" message={errorMessage} onDismiss={() => setErrorMessage(null)} />
      )}

      {!schemaReady && (
        <Notification
          tone="warning"
          title="Helper Schema Setup Required"
          message="Database Migration 017 must be applied before helper verification applications can be stored."
        />
      )}

      <div className="flex flex-wrap gap-1.5">
        {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setStatusFilter(tab)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              statusFilter === tab
                ? 'bg-[#116B68] text-white border-[#116B68]'
                : 'bg-[#F6F8F8] text-[#202B2B] border-[#DCE3E2] hover:bg-[#EDF2F1]'
            }`}
          >
            {tab === 'ALL' ? 'All Applications' : tab}
          </button>
        ))}
      </div>

      {isLoading ? (
        <p className="text-xs text-[#697575] py-4">Loading helper verification queue...</p>
      ) : applications.length === 0 ? (
        <EmptyState
          icon={<UserCheck className="w-5 h-5 text-[#697575]" />}
          title="No matching helper applications"
          description="Voluntary helper participation requests will appear here for verification review."
        />
      ) : (
        <div className="space-y-3">
          {applications.map((app) => {
            const isSelf = app.userId === currentUserId;
            return (
              <div
                key={app.userId}
                className="p-3.5 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-[#202B2B] text-sm">{app.fullName}</span>
                    <span className="text-[#697575] ml-2">{app.email}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <StatusBadge
                      tone={
                        app.verificationStatus === 'APPROVED'
                          ? 'success'
                          : app.verificationStatus === 'REJECTED'
                            ? 'emergency'
                            : 'warning'
                      }
                      size="sm"
                    >
                      {app.verificationStatus}
                    </StatusBadge>
                    <StatusBadge tone={app.optedIn ? 'primary' : 'neutral'} size="sm">
                      {app.optedIn ? 'Opted In' : 'Opted Out'}
                    </StatusBadge>
                    <StatusBadge tone={app.standbyFresh ? 'primary' : 'neutral'} size="sm">
                      {app.standbyFresh
                        ? 'Standby GPS Fresh (<4h)'
                        : app.hasStandbyLocation
                          ? 'Standby GPS Stale'
                          : 'No Standby GPS'}
                    </StatusBadge>
                  </div>
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#475569]">
                  <span>
                    Consent:{' '}
                    <strong>
                      {app.consentAcceptedAt ? formatIndianDateTime(app.consentAcceptedAt) : 'Not recorded'}
                    </strong>
                  </span>
                  <span>
                    Availability: <strong>{app.availabilityStatus}</strong>
                  </span>
                  {app.verifiedByName && app.verifiedAt && (
                    <span>
                      Last reviewed by <strong>{app.verifiedByName}</strong> ({formatIndianDateTime(app.verifiedAt)})
                    </span>
                  )}
                </div>

                {app.reviewNote && (
                  <p className="text-[11px] text-[#334155] bg-white px-2.5 py-1.5 rounded border border-[#DCE3E2]">
                    Note: {app.reviewNote}
                  </p>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={reviewNotes[app.userId] ?? ''}
                    onChange={(e) =>
                      setReviewNotes((prev) => ({ ...prev, [app.userId]: e.target.value }))
                    }
                    placeholder="Optional verification note (visible in audit history)"
                    maxLength={300}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#DCE3E2] bg-white text-xs text-[#202B2B]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={isSelf || actingUserId === app.userId || app.verificationStatus === 'APPROVED'}
                      isLoading={actingUserId === app.userId}
                      onClick={() => void handleDecision(app.userId, 'APPROVED')}
                    >
                      <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                      <span>Approve</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="emergency"
                      disabled={isSelf || actingUserId === app.userId || app.verificationStatus === 'REJECTED'}
                      isLoading={actingUserId === app.userId}
                      onClick={() => void handleDecision(app.userId, 'REJECTED')}
                    >
                      <ShieldX className="w-3.5 h-3.5 mr-1" />
                      <span>Reject</span>
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
};
