import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HandHeart,
  LocateFixed,
  Navigation,
  PhoneCall,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  acceptHelperOfferApi,
  declineHelperOfferApi,
  getHelperOffersApi,
  postNearbyHelpMessageApi,
  updateNearbyHelperProfileApi,
} from '../services/api';
import type { NearbyHelperProfile, NearbyHelpOfferHelperView } from '../types/auth';
import { useAuth } from '../context/AuthContext';
import { useEmergencyAlerts } from '../context/EmergencyAlertContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { JourneyLiveMap } from '../components/safety/JourneyLiveMap';
import { PushNotificationCard } from '../components/safety/PushNotificationCard';
import { HelperVerificationQueueCard } from '../components/safety/HelperVerificationQueueCard';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  LoadingState,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';

export const NearbyHelpPage: React.FC = () => {
  useDocumentTitle('Nearby Verified Helpers (1 km)');
  const { user } = useAuth();
  const isReviewer = user?.role === 'ADMIN' || user?.role === 'MODERATOR';

  const [profile, setProfile] = useState<NearbyHelperProfile | null>(null);
  const [offers, setOffers] = useState<NearbyHelpOfferHelperView[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [actingOfferId, setActingOfferId] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [messageDrafts, setMessageDrafts] = useState<Record<string, string>>({});
  const [sendingMsgRequestId, setSendingMsgRequestId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { subscribeNearbyHelpUpdates } = useEmergencyAlerts();

  const loadData = useCallback(async () => {
    setIsLoading(true);
    const res = await getHelperOffersApi();
    setIsLoading(false);
    if (res.success) {
      setProfile(res.data.profile);
      setOffers(res.data.offers);
      setConsentChecked(res.data.profile.optedIn);
      setErrorMessage(null);
    } else {
      setErrorMessage(res.error);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    return subscribeNearbyHelpUpdates((eventName) => {
      if (
        eventName === 'nearby-help:request' ||
        eventName === 'nearby-help:cleared' ||
        eventName === 'nearby-help:message'
      ) {
        void getHelperOffersApi().then((res) => {
          if (res.success) {
            setProfile(res.data.profile);
            setOffers(res.data.offers);
          }
        });
      }
    });
  }, [subscribeNearbyHelpUpdates]);

  const handleSaveHelperPreferences = async (
    nextOptedIn: boolean,
    nextAvailability: 'OFFLINE' | 'AVAILABLE' | 'BUSY',
    withStandbyGps: boolean
  ) => {
    if (isSaving) return;
    if (nextOptedIn && !consentChecked) {
      setErrorMessage('Please confirm helper participation consent before opting in.');
      return;
    }

    setErrorMessage(null);
    setFeedback(null);

    if (withStandbyGps) {
      if (!navigator.geolocation) {
        setErrorMessage('Browser geolocation is unavailable on this device.');
        return;
      }
      setIsSaving(true);
      setGpsStatus('Requesting device GPS to update your 1 km standby radius...');
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lng = Number(pos.coords.longitude.toFixed(6));
          const accuracyMeters = Math.round(pos.coords.accuracy);
          const res = await updateNearbyHelperProfileApi({
            optedIn: nextOptedIn,
            availabilityStatus: nextAvailability,
            consentAccepted: true,
            lat,
            lng,
            accuracyMeters,
          });
          setIsSaving(false);
          if (res.success) {
            setProfile(res.data);
            setGpsStatus(`Standby position captured (${lat.toFixed(4)}, ${lng.toFixed(4)} • ±${accuracyMeters}m).`);
            setFeedback(res.message || 'Helper standby status and GPS area updated.');
            void loadData();
          } else {
            setErrorMessage(res.error);
          }
        },
        (err) => {
          setIsSaving(false);
          setGpsStatus(null);
          setErrorMessage(`Unable to read device GPS (${err.message}).`);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
      );
      return;
    }

    setIsSaving(true);
    const res = await updateNearbyHelperProfileApi({
      optedIn: nextOptedIn,
      availabilityStatus: nextAvailability,
      consentAccepted: nextOptedIn ? consentChecked : false,
      clearLocation: !nextOptedIn,
    });
    setIsSaving(false);

    if (res.success) {
      setProfile(res.data);
      if (!nextOptedIn) setGpsStatus(null);
      setFeedback(res.message || 'Helper preferences saved.');
      void loadData();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleRespondOffer = async (offerId: string, decision: 'ACCEPT' | 'DECLINE') => {
    if (actingOfferId) return;
    setActingOfferId(offerId);
    setErrorMessage(null);
    setFeedback(null);

    const res =
      decision === 'ACCEPT'
        ? await acceptHelperOfferApi(offerId)
        : await declineHelperOfferApi(offerId);
    setActingOfferId(null);

    if (res.success) {
      setFeedback(res.message || `Offer ${decision === 'ACCEPT' ? 'accepted' : 'declined'}.`);
      await loadData();
    } else {
      setErrorMessage(res.error);
      await loadData();
    }
  };

  const handleSendMessage = async (requestId: string) => {
    const text = (messageDrafts[requestId] || '').trim();
    if (!text || sendingMsgRequestId) return;
    setSendingMsgRequestId(requestId);
    const res = await postNearbyHelpMessageApi(requestId, text);
    setSendingMsgRequestId(null);

    if (res.success) {
      setMessageDrafts((prev) => ({ ...prev, [requestId]: '' }));
      await loadData();
    } else {
      setErrorMessage(res.error);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <WorkspaceNav />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-[#202B2B]">
              Nearby Verified Helpers (Within 1 km)
            </h1>
            <StatusBadge tone="primary" size="sm">
              Opt-In &amp; Admin Verified
            </StatusBadge>
          </div>
          <p className="text-xs sm:text-sm text-[#697575]">
            Strict separation from Trusted Contacts and OpenStreetMap Public Facilities: only approved, available volunteers within 1 km receive redacted help alerts.
          </p>
        </div>

        <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={isLoading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </Button>
      </div>

      <Notification
        tone="info"
        title="Privacy & Verification Safeguards"
        message="Unverified users never see SOS requests. Before acceptance, alerts show only distance band (~within 1 km) with zero phone number, email, home address, or profile exposure. Precise live location and owner display name unlock only after explicit acceptance and owner consent."
      />

      {feedback && (
        <Notification tone="success" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {errorMessage && (
        <Notification
          tone="error"
          title="Nearby Helper Action"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      )}

      {isLoading || !profile ? (
        <LoadingState label="Loading helper verification status and nearby offers..." />
      ) : (
        <>
          {!profile.schemaReady && (
            <Notification
              tone="warning"
              title="Nearby Verified Helper Service Unavailable"
              message={
                isReviewer
                  ? 'Database Migration 017 is pending in Neon before Nearby Verified Helper profiles and 1 km requests can be stored.'
                  : 'Nearby Verified Helper participation is currently unavailable on the server. Your trusted contacts and manual 112 calling remain active.'
              }
            />
          )}

          {/* HELPER OPT-IN & VERIFICATION CARD */}
          <Card padding="lg" className="space-y-4">
            <CardHeader className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EDF2F1]">
              <div className="flex items-center gap-2">
                <HandHeart className="w-5 h-5 text-[#116B68]" />
                <CardTitle>Your Verified Helper Participation Status</CardTitle>
              </div>
              <div className="flex flex-wrap gap-2">
                <StatusBadge
                  tone={
                    profile.verificationStatus === 'APPROVED'
                      ? 'success'
                      : profile.verificationStatus === 'REJECTED'
                        ? 'emergency'
                        : 'warning'
                  }
                  size="sm"
                >
                  Verification: {profile.verificationStatus}
                </StatusBadge>
                <StatusBadge
                  tone={profile.availabilityStatus === 'AVAILABLE' ? 'primary' : 'neutral'}
                  size="sm"
                >
                  Status: {profile.availabilityStatus}
                </StatusBadge>
              </div>
            </CardHeader>

            {profile.verificationStatus !== 'APPROVED' && (
              <div className="p-3 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E] flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    {profile.verificationStatus === 'REJECTED'
                      ? 'Helper application was rejected or suspended by an administrator/moderator.'
                      : profile.optedIn
                        ? 'Application Submitted — Pending Admin/Moderator Approval'
                        : 'Verification Required Before Receiving Requests'}
                  </p>
                  <p className="mt-0.5">
                    Submit voluntary participation below. An AbhayaSakhi Administrator or Moderator must approve your account before you can switch to AVAILABLE or receive redacted 1 km assistance requests.
                  </p>
                  {profile.reviewNote && (
                    <p className="mt-1 font-medium text-[#78350F]">
                      Reviewer note: {profile.reviewNote}
                    </p>
                  )}
                </div>
              </div>
            )}

            {profile.verifiedByName && profile.verifiedAt && (
              <p className="text-[11px] text-[#475569]">
                Verification decision (<strong>{profile.verificationStatus}</strong>) recorded by{' '}
                <strong>{profile.verifiedByName}</strong> on {formatIndianDateTime(profile.verifiedAt)}.
              </p>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span className="text-[#202B2B]">
                <strong>Helper Participation Consent:</strong> I voluntarily opt in to respond safely to verified nearby emergency requests within 1 km when marked AVAILABLE, and understand my own standby area is used solely for 1 km distance matching and is never shared publicly.
              </span>
            </label>

            {gpsStatus && (
              <p className="text-xs text-[#116B68] font-medium">{gpsStatus}</p>
            )}
            {profile.consentAcceptedAt && (
              <p className="text-[11px] text-[#475569]">
                Participation consent recorded: <strong>{formatIndianDateTime(profile.consentAcceptedAt)}</strong>
              </p>
            )}
            {profile.locationUpdatedAt && (
              <p className="text-xs text-[#697575]">
                Last standby GPS check-in: <strong>{formatIndianDateTime(profile.locationUpdatedAt)}</strong>{' '}
                ({profile.standbyFresh === false ? 'stale — refresh GPS before going AVAILABLE' : 'valid 4 hours while AVAILABLE'})
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              {(!profile.optedIn || profile.verificationStatus !== 'APPROVED') && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!profile.schemaReady || isSaving}
                  isLoading={isSaving}
                  onClick={() => void handleSaveHelperPreferences(true, 'OFFLINE', false)}
                >
                  <ShieldCheck className="w-4 h-4 mr-1.5" />
                  <span>{profile.optedIn ? 'Update Participation Request' : 'Request Helper Participation'}</span>
                </Button>
              )}

              {profile.verificationStatus === 'APPROVED' && (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!profile.schemaReady || isSaving}
                    isLoading={isSaving}
                    onClick={() => void handleSaveHelperPreferences(true, 'AVAILABLE', true)}
                  >
                    <LocateFixed className="w-4 h-4 mr-1.5" />
                    <span>Go Available &amp; Update Standby GPS</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!profile.schemaReady || isSaving || !profile.optedIn || profile.availabilityStatus === 'OFFLINE'}
                    onClick={() => void handleSaveHelperPreferences(true, 'OFFLINE', false)}
                  >
                    <span>Go Offline (Pause Alerts)</span>
                  </Button>
                </>
              )}

              {profile.optedIn && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!profile.schemaReady || isSaving}
                  onClick={() => void handleSaveHelperPreferences(false, 'OFFLINE', false)}
                >
                  <span>Opt Out &amp; Clear Location</span>
                </Button>
              )}
            </div>
          </Card>

          <PushNotificationCard title="Helper Browser Push Alerts on This Device" />

          {/* ACTIVE INCOMING / ACCEPTED NEARBY REQUESTS */}
          <Card padding="lg" className="space-y-4">
            <CardHeader className="flex items-center justify-between gap-2 pb-2 border-b border-[#EDF2F1]">
              <CardTitle>Active Nearby Assistance Requests ({offers.length})</CardTitle>
              <Link
                to="/emergency-support"
                className="text-xs font-semibold text-[#116B68] hover:underline"
              >
                Open SOS Console
              </Link>
            </CardHeader>

            {offers.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="w-6 h-6 text-[#697575]" />}
                title="No active nearby requests for your account"
                description={
                  profile.verificationStatus === 'APPROVED'
                    ? 'When a verified user within 1 km requests assistance while you are AVAILABLE, the redacted alert appears here immediately.'
                    : 'Only approved, opted-in, AVAILABLE helpers with a recent standby GPS fix within 1 km can receive requests.'
                }
              />
            ) : (
              <div className="space-y-4">
                {offers.map((offer) => (
                  <div
                    key={offer.offerId}
                    className={`p-4 rounded-xl border-2 space-y-3 text-xs ${
                      offer.status === 'ACCEPTED'
                        ? 'bg-[#F0FDFA] border-[#116B68]'
                        : 'bg-[#FDF2F2] border-[#E65D5D]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <AlertTriangle
                          className={`w-4 h-4 ${
                            offer.status === 'ACCEPTED' ? 'text-[#116B68]' : 'text-[#DC2626]'
                          }`}
                        />
                        <span className="text-sm font-bold text-[#202B2B]">
                          {offer.status === 'ACCEPTED'
                            ? 'Accepted Nearby Assistance Request'
                            : 'Emergency Assistance Requested Nearby'}
                        </span>
                        <StatusBadge
                          tone={offer.status === 'ACCEPTED' ? 'success' : 'emergency'}
                          size="sm"
                        >
                          {offer.status}
                        </StatusBadge>
                      </div>
                      <span className="text-[#697575] inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        Expires {formatIndianDateTime(offer.expiresAt)}
                      </span>
                    </div>

                    <p className="text-[#202B2B] font-medium">{offer.approximateAreaLabel}</p>

                    {offer.status === 'NOTIFIED' ? (
                      <div className="space-y-3">
                        <p className="text-[#697575]">
                          Identity, contact details, and exact coordinates are withheld until you accept this request.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="emergency"
                            size="sm"
                            disabled={actingOfferId === offer.offerId}
                            isLoading={actingOfferId === offer.offerId}
                            onClick={() => void handleRespondOffer(offer.offerId, 'ACCEPT')}
                          >
                            <CheckCircle2 className="w-4 h-4 mr-1.5" />
                            <span>Accept &amp; Assist</span>
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={actingOfferId === offer.offerId}
                            onClick={() => void handleRespondOffer(offer.offerId, 'DECLINE')}
                          >
                            <XCircle className="w-4 h-4 mr-1.5" />
                            <span>Decline</span>
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 pt-2 border-t border-[#BFDCD6]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-0.5">
                            <p className="font-semibold text-[#202B2B]">
                              Requester: {offer.ownerDisplayName || 'Protected by Owner Privacy Setting'}
                            </p>
                            {offer.ownerPhone && (
                              <a
                                href={`tel:${offer.ownerPhone}`}
                                className="inline-flex items-center gap-1 font-semibold text-[#116B68] hover:underline"
                              >
                                <PhoneCall className="w-3.5 h-3.5" />
                                <span>{offer.ownerPhone}</span>
                              </a>
                            )}
                          </div>
                          {offer.preciseLocation && (
                            <a
                              href={`https://www.openstreetmap.org/directions?to=${offer.preciseLocation.lat}%2C${offer.preciseLocation.lng}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#116B68] text-white font-semibold hover:bg-[#0D5552]"
                            >
                              <Navigation className="w-3.5 h-3.5" />
                              <span>Directions to Location</span>
                            </a>
                          )}
                        </div>

                        {offer.preciseLocation ? (
                          <JourneyLiveMap
                            lat={offer.preciseLocation.lat}
                            lng={offer.preciseLocation.lng}
                            accuracyMeters={offer.preciseLocation.accuracyMeters}
                            points={[]}
                            updatedAt={offer.preciseLocation.updatedAt}
                            sharingState="LIVE"
                            compact
                          />
                        ) : (
                          <p className="text-[#697575] bg-white border border-[#DCE3E2] rounded-lg p-2.5">
                            Precise coordinates are hidden or stopped by the requester.
                          </p>
                        )}

                        {/* Secure owner <-> helper coordination messages */}
                        <div className="space-y-2 bg-white border border-[#DCE3E2] rounded-lg p-3">
                          <p className="font-semibold text-[#202B2B]">Direct Assistance Coordination</p>
                          <div className="space-y-1.5 max-h-40 overflow-y-auto">
                            {offer.messages.length === 0 ? (
                              <p className="text-[#697575]">No messages yet. Share a brief arrival note if safe.</p>
                            ) : (
                              offer.messages.map((m) => (
                                <div key={m.id} className="p-2 rounded bg-[#F6F8F8]">
                                  <span className="font-semibold text-[#116B68]">
                                    {m.senderRole === 'HELPER' ? 'You (Helper)' : m.senderLabel}:
                                  </span>{' '}
                                  <span className="text-[#202B2B]">{m.message}</span>
                                </div>
                              ))
                            )}
                          </div>
                          <div className="flex gap-2">
                            <Input
                              id={`msg-${offer.requestId}`}
                              type="text"
                              value={messageDrafts[offer.requestId] || ''}
                              onChange={(e) =>
                                setMessageDrafts((prev) => ({
                                  ...prev,
                                  [offer.requestId]: e.target.value,
                                }))
                              }
                              placeholder="e.g., Wearing blue jacket, approaching Gate 2..."
                            />
                            <Button
                              size="sm"
                              variant="primary"
                              isLoading={sendingMsgRequestId === offer.requestId}
                              onClick={() => void handleSendMessage(offer.requestId)}
                            >
                              <Send className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {isReviewer && (
            <HelperVerificationQueueCard
              currentUserId={user?.id}
              onUpdated={() => {
                void loadData();
              }}
            />
          )}
        </>
      )}
    </div>
  );
};
