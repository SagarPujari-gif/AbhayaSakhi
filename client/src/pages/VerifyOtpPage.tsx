import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, Mail, Loader2, RotateCcw, Edit2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { Button, Card, FormLabel, Input, Notification } from '../components/ui';

interface VerifyLocationState {
  email?: string;
  message?: string;
  emailDeliveryFailed?: boolean;
  emailDeliveryError?: string;
  reason?: string;
  cooldownSeconds?: number;
}

export const VerifyOtpPage: React.FC = () => {
  useDocumentTitle('Verify Email');
  const { verifyOtp, resendOtp } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const state = (location.state as VerifyLocationState | null) ?? null;
  const stateEmail = state?.email;
  const initialMessage = state?.message;
  const initialDeliveryFailed = state?.emailDeliveryFailed;
  const initialDeliveryError = state?.emailDeliveryError;
  const initialReason = state?.reason;
  const initialCooldown = state?.cooldownSeconds;

  const [email, setEmail] = useState<string>(stateEmail || '');
  const [isEditingEmail, setIsEditingEmail] = useState<boolean>(!stateEmail);

  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(initialMessage || null);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [isMaxAttempts, setIsMaxAttempts] = useState<boolean>(false);
  const [isExpired, setIsExpired] = useState<boolean>(false);
  const [emailDeliveryWarning, setEmailDeliveryWarning] = useState<boolean>(
    Boolean(initialDeliveryFailed)
  );

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isResending, setIsResending] = useState<boolean>(false);
  const [cooldown, setCooldown] = useState<number>(
    typeof initialCooldown === 'number' ? initialCooldown : 0
  );
  const [isSuccess, setIsSuccess] = useState<boolean>(false);

  useEffect(() => {
    if (cooldown <= 0) return;

    const timer = setInterval(() => {
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => clearInterval(timer);
  }, [cooldown]);

  useEffect(() => {
    if (!isEditingEmail && inputRefs.current[0]) {
      inputRefs.current[0].focus();
    }
  }, [isEditingEmail]);

  const handlePastedCode = (code: string) => {
    const chars = code.slice(0, 6).split('');
    const nextDigits = ['', '', '', '', '', ''];
    chars.forEach((c, i) => {
      if (i < 6) nextDigits[i] = c;
    });
    setDigits(nextDigits);

    const focusIndex = Math.min(chars.length, 5);
    inputRefs.current[focusIndex]?.focus();
  };

  const handleDigitChange = (index: number, value: string) => {
    const cleaned = value.replace(/\D/g, '');
    setErrorMessage(null);

    if (cleaned.length === 0) {
      const nextDigits = [...digits];
      nextDigits[index] = '';
      setDigits(nextDigits);
      return;
    }

    if (cleaned.length > 1) {
      handlePastedCode(cleaned);
      return;
    }

    const nextDigits = [...digits];
    nextDigits[index] = cleaned[0];
    setDigits(nextDigits);

    if (index < 5 && inputRefs.current[index + 1]) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pastedData = e.clipboardData.getData('text').replace(/\D/g, '');
    if (pastedData) {
      handlePastedCode(pastedData);
    }
  };

  const currentOtp = digits.join('');
  const isOtpComplete = currentOtp.length === 6 && /^\d{6}$/.test(currentOtp);

  const handleVerify = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isOtpComplete || isSubmitting || isSuccess) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setErrorMessage('Please enter your registered email address.');
      setIsEditingEmail(true);
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);

    const result = await verifyOtp(trimmedEmail, currentOtp);
    setIsSubmitting(false);

    if (result.success) {
      setIsSuccess(true);
      setInfoMessage('Email verified. Redirecting to sign in...');
      navigate('/login', {
        replace: true,
        state: {
          email: trimmedEmail,
          message:
            result.message ||
            'Email verified successfully. Please sign in with your email and password.',
        },
      });
    } else {
      setErrorMessage(result.error);
      if (result.attemptsRemaining !== undefined) {
        setAttemptsRemaining(result.attemptsRemaining);
      }
      if (result.code === 'MAX_ATTEMPTS_EXCEEDED') {
        setIsMaxAttempts(true);
      } else if (result.code === 'EXPIRED') {
        setIsExpired(true);
      }
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || isResending) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setErrorMessage('Please enter your email address.');
      setIsEditingEmail(true);
      return;
    }

    setErrorMessage(null);
    setInfoMessage(null);
    setEmailDeliveryWarning(false);
    setIsResending(true);

    const result = await resendOtp(trimmedEmail);
    setIsResending(false);

    if (result.success) {
      setCooldown(typeof result.retryAfter === 'number' ? result.retryAfter : 60);
      setDigits(['', '', '', '', '', '']);
      setAttemptsRemaining(null);
      setIsMaxAttempts(false);
      setIsExpired(false);
      setInfoMessage(
        result.message || 'Verification code accepted by email provider. Please check your inbox and spam folder.'
      );
      inputRefs.current[0]?.focus();
    } else {
      if (typeof result.retryAfter === 'number') {
        setCooldown(result.retryAfter);
      }
      setErrorMessage(result.error || 'Failed to resend verification code.');
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8F8] flex flex-col justify-center py-10 px-4">
      <div className="sm:mx-auto sm:w-full sm:max-w-md mb-4">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#697575] hover:text-[#116B68] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Home</span>
        </Link>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-2">
        <Link to="/" className="inline-flex justify-center">
          <BrandLogo size="md" />
        </Link>
        <h1 className="text-xl font-bold text-[#202B2B]">Verify your email</h1>
        <p className="text-xs text-[#697575]">
          {emailDeliveryWarning
            ? 'Email delivery failed. Verify your email address and click Resend Code.'
            : initialReason === 'unverified'
            ? 'Enter your active 6-digit code, or click Resend Code to request a new one.'
            : 'Enter the 6-digit verification code for your account.'}
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <Card padding="lg" className="space-y-5">
          {/* Email Display / Edit */}
          <div className="p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
            {isEditingEmail ? (
              <div className="space-y-2">
                <Input
                  id="verifyEmail"
                  type="email"
                  label="Email Address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email"
                  leftIcon={<Mail className="w-4 h-4" />}
                />
                {stateEmail && (
                  <button
                    type="button"
                    onClick={() => setIsEditingEmail(false)}
                    className="text-xs font-medium text-[#116B68] hover:underline"
                  >
                    Done
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Mail className="w-4 h-4 text-[#697575] flex-shrink-0" />
                  <span className="text-xs font-medium text-[#202B2B] truncate">{email}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsEditingEmail(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#116B68] hover:underline flex-shrink-0"
                >
                  <Edit2 className="w-3 h-3" />
                  <span>Change</span>
                </button>
              </div>
            )}
          </div>

          {isSuccess && infoMessage && <Notification tone="success" message={infoMessage} />}

          {infoMessage && !isSuccess && !errorMessage && !emailDeliveryWarning && (
            <Notification tone="info" message={infoMessage} />
          )}

          {emailDeliveryWarning && !errorMessage && (
            <Notification
              tone="warning"
              title="Email could not be sent"
              message={
                initialDeliveryError ||
                initialMessage ||
                'The verification email failed to send. Check your email address and click Resend Code below.'
              }
            />
          )}

          {errorMessage && (
            <Notification
              tone="error"
              title="Verification failed"
              message={
                <div className="space-y-1">
                  <p>{errorMessage}</p>
                  {attemptsRemaining !== null && attemptsRemaining > 0 && (
                    <p>Attempts remaining: {attemptsRemaining}</p>
                  )}
                  {isMaxAttempts && <p>Too many failed attempts. Request a new code below.</p>}
                  {isExpired && <p>This code has expired. Request a new code below.</p>}
                </div>
              }
            />
          )}

          <form onSubmit={handleVerify} noValidate className="space-y-5">
            <div>
              <FormLabel className="text-center mb-2.5">6-Digit Verification Code</FormLabel>
              <div className="flex items-center justify-between gap-1.5 sm:gap-2" onPaste={handlePaste}>
                {digits.map((digit, idx) => (
                  <input
                    key={idx}
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={1}
                    value={digit}
                    disabled={isSubmitting || isSuccess}
                    onChange={(e) => handleDigitChange(idx, e.target.value)}
                    onKeyDown={(e) => handleKeyDown(idx, e)}
                    aria-label={`Digit ${idx + 1}`}
                    className={`w-10 h-12 sm:w-12 sm:h-13 text-center text-xl font-semibold rounded-lg border transition-colors ${
                      digit
                        ? 'border-[#116B68] bg-[#DCEFEB]/50 text-[#202B2B]'
                        : 'border-[#DCE3E2] bg-white text-[#202B2B]'
                    } focus:outline-none focus:ring-2 focus:ring-[#116B68]/25 focus:border-[#116B68]`}
                  />
                ))}
              </div>
              <p className="mt-2 text-center text-xs text-[#697575]">Expires in 5 minutes</p>
            </div>

            <Button
              type="submit"
              variant="primary"
              fullWidth
              disabled={!isOtpComplete || isSuccess}
              isLoading={isSubmitting}
              loadingText="Verifying..."
            >
              {isSuccess ? 'Verified' : 'Verify Email'}
            </Button>
          </form>

          <div className="pt-4 border-t border-[#EDF2F1] flex items-center justify-between text-xs">
            <span className="text-[#697575]">Didn't receive a code?</span>
            <button
              type="button"
              disabled={cooldown > 0 || isResending || isSubmitting || isSuccess}
              onClick={handleResend}
              className={`inline-flex items-center gap-1 font-medium ${
                cooldown > 0 || isResending || isSubmitting || isSuccess
                  ? 'text-[#697575]/60 cursor-not-allowed'
                  : 'text-[#116B68] hover:underline'
              }`}
            >
              {isResending ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Sending...</span>
                </>
              ) : cooldown > 0 ? (
                <>
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Resend in {cooldown}s</span>
                </>
              ) : (
                <>
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Resend Code</span>
                </>
              )}
            </button>
          </div>
        </Card>

        <p className="mt-5 text-center text-xs text-[#697575]">
          Already verified?{' '}
          <Link to="/login" className="font-semibold text-[#116B68] hover:underline">
            Sign In
          </Link>
        </p>
      </div>
    </div>
  );
};
