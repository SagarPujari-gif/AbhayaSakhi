import React, { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, CheckCircle2, ShieldAlert } from 'lucide-react';
import {
  getMyPushSubscriptionsApi,
  getWebPushStatusApi,
  subscribePushApi,
  unsubscribePushApi,
} from '../../services/api';
import type { SafePushSubscription } from '../../types/auth';
import { urlBase64ToUint8Array } from '../../utils/sosAlarmAudio';
import { Button, Card, CardHeader, CardTitle, Notification as UiNotification, StatusBadge } from '../ui';

interface PushNotificationCardProps {
  invitationToken?: string;
  ackToken?: string;
  title?: string;
}

export const PushNotificationCard: React.FC<PushNotificationCardProps> = ({
  invitationToken,
  ackToken,
  title = 'Browser Push Emergency Alerts',
}) => {
  const isTokenMode = Boolean(invitationToken || ackToken);
  const [supported] = useState(
    () =>
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
  );
  const [permission, setPermission] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window
      ? window.Notification.permission
      : 'default'
  );
  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [schemaReady, setSchemaReady] = useState<boolean>(true);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [statusReason, setStatusReason] = useState<string>('');
  const [hasCurrentBrowserSub, setHasCurrentBrowserSub] = useState(false);
  const [subscriptions, setSubscriptions] = useState<SafePushSubscription[]>([]);
  const [isWorking, setIsWorking] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'error'; msg: string } | null>(
    null
  );

  const loadState = useCallback(async () => {
    if (!supported) return;

    if (isTokenMode) {
      const statusRes = await getWebPushStatusApi();
      if (statusRes.success) {
        setServerConfigured(statusRes.data.configured);
        setSchemaReady(statusRes.data.schemaReady !== false);
        setPublicKey(statusRes.data.publicKey);
        setStatusReason(statusRes.data.reason);
      }
    } else {
      const res = await getMyPushSubscriptionsApi();
      if (res.success) {
        setSubscriptions(res.data.subscriptions);
        setServerConfigured(res.data.pushStatus.configured);
        setSchemaReady(res.data.pushStatus.schemaReady !== false);
        setPublicKey(res.data.pushStatus.publicKey);
        setStatusReason(res.data.pushStatus.reason);
      }
    }

    if ('Notification' in window) {
      setPermission(window.Notification.permission);
    }

    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (reg) {
        await reg.update().catch(() => undefined);
      }
      const existing = reg ? await reg.pushManager.getSubscription() : null;
      setHasCurrentBrowserSub(Boolean(existing));
    } catch {
      setHasCurrentBrowserSub(false);
    }
  }, [isTokenMode, supported]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadState();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadState]);

  const handleEnablePush = async () => {
    if (!supported || !publicKey) return;
    setIsWorking(true);
    setFeedback(null);

    try {
      const perm = await window.Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setFeedback({
          tone: 'warning',
          msg:
            perm === 'denied'
              ? 'Browser notification permission is blocked. Allow notifications for this site in your browser settings.'
              : 'Notification permission was dismissed. Enable permissions to receive background alerts.',
        });
        setIsWorking(false);
        return;
      }

      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await reg.update().catch(() => undefined);
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('Browser push subscription keys were incomplete.');
      }

      const saveRes = await subscribePushApi({
        subscription: {
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
        },
        deviceLabel: navigator.platform || 'Web Browser',
        invitationToken,
        ackToken,
      });

      if (saveRes.success) {
        setHasCurrentBrowserSub(true);
        setFeedback({
          tone: 'success',
          msg: 'Browser push alerts enabled for this device. Background SOS alerts will appear when the device is online.',
        });
        await loadState();
      } else {
        setFeedback({ tone: 'error', msg: saveRes.error });
      }
    } catch (err: any) {
      setFeedback({
        tone: 'error',
        msg: err?.message || 'Unable to enable Web Push alerts in this browser.',
      });
    } finally {
      setIsWorking(false);
    }
  };

  const handleDisablePush = async () => {
    if (!supported) return;
    setIsWorking(true);
    setFeedback(null);

    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => false);
        await unsubscribePushApi({
          endpoint,
          invitationToken,
          ackToken,
        });
      }
      setHasCurrentBrowserSub(false);
      setFeedback({ tone: 'warning', msg: 'Browser push alerts disabled for this device.' });
      await loadState();
    } catch (err: any) {
      setFeedback({
        tone: 'error',
        msg: err?.message || 'Could not revoke this browser push subscription.',
      });
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <Card padding="md" className="space-y-3">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#116B68]" />
          <CardTitle className="text-sm">{title}</CardTitle>
        </div>
        <StatusBadge
          tone={
            !supported || serverConfigured !== true || !schemaReady
              ? 'neutral'
              : hasCurrentBrowserSub && permission === 'granted'
                ? 'success'
                : permission !== 'granted'
                  ? permission === 'denied'
                    ? 'emergency'
                    : 'warning'
                  : 'warning'
          }
          size="sm"
        >
          {!supported
            ? 'Unsupported Browser'
            : serverConfigured === null
              ? 'Checking Push Availability...'
              : !schemaReady || serverConfigured === false
                ? 'Push Not Configured on Server'
                : permission !== 'granted'
                  ? permission === 'denied'
                    ? 'Permission Denied (Blocked)'
                    : 'Permission Not Granted'
                  : !hasCurrentBrowserSub
                    ? 'Subscription Not Registered'
                    : 'Active Subscription on This Device'}
        </StatusBadge>
      </CardHeader>

      {feedback && (
        <UiNotification
          tone={feedback.tone}
          message={feedback.msg}
          onDismiss={() => setFeedback(null)}
        />
      )}

      <p className="text-xs text-[#697575] leading-relaxed">
        Receive Emergency SOS push alerts when this browser stays running or connectivity returns.
        Push acceptance by a browser service does not prove a recipient saw or heard the alert, and
        powered-off devices cannot ring until connectivity returns.
      </p>

      {(serverConfigured === false || !schemaReady) && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {statusReason ||
              'Browser push notifications are currently unavailable on the server. Verified emergency emails remain active.'}
          </span>
        </div>
      )}

      {!supported && (
        <div className="flex items-start gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs text-[#475569]">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#64748B]" />
          <span>
            This browser does not support Web Push notifications. Email and SMS SOS alerts will still be delivered when configured.
          </span>
        </div>
      )}

      {supported && permission === 'denied' && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-900">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
          <div className="space-y-1">
            <p className="font-medium">
              Notification permission is blocked in your browser settings for this site.
            </p>
            <p>
              To receive background SOS alerts on this device, allow notifications in the browser lock/site-settings icon, then click &ldquo;Re-check Permission&rdquo;.
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {supported && serverConfigured && schemaReady && (
          <>
            {!hasCurrentBrowserSub || permission !== 'granted' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  isLoading={isWorking}
                  loadingText="Enabling..."
                  onClick={() => void handleEnablePush()}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                  <span>
                    {permission === 'denied' ? 'Retry Enabling Push Alerts' : 'Enable Emergency Push Alerts'}
                  </span>
                </Button>
                {permission === 'denied' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isWorking}
                    onClick={() => void loadState()}
                  >
                    <span>Re-check Permission</span>
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  isLoading={isWorking}
                  loadingText="Refreshing..."
                  onClick={() => void handleEnablePush()}
                >
                  <span>Renew Subscription</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  isLoading={isWorking}
                  loadingText="Disabling..."
                  onClick={() => void handleDisablePush()}
                >
                  <BellOff className="w-3.5 h-3.5 mr-1.5" />
                  <span>Disable on This Device</span>
                </Button>
              </>
            )}
          </>
        )}

        {!isTokenMode && subscriptions.length > 0 && (
          <span className="text-xs text-[#697575]">
            Active registered devices: <strong>{subscriptions.length}</strong>
          </span>
        )}
      </div>
    </Card>
  );
};
