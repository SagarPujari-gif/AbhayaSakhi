import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Eye, EyeOff, ArrowLeft, Lock, Mail } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { Button, Card, Input, Notification } from '../components/ui';

export const LoginPage: React.FC = () => {
  useDocumentTitle('Sign In');
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const fromLoc = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from;
  const rawFrom = fromLoc?.pathname;
  const from =
    rawFrom &&
    rawFrom !== '/login' &&
    rawFrom !== '/register' &&
    rawFrom !== '/verify-otp' &&
    rawFrom !== '/forgot-password' &&
    rawFrom !== '/reset-password'
      ? `${rawFrom}${fromLoc?.search || ''}`
      : '/dashboard';
  const locationState = location.state as { message?: string; email?: string } | null;
  const locationMessage = locationState?.message;
  const prefilledEmail = locationState?.email;

  const [email, setEmail] = useState(prefilledEmail || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    const result = await login(trimmedEmail, password);
    setIsSubmitting(false);

    if (result.success) {
      navigate(from, { replace: true });
    } else if (result.requiresVerification) {
      navigate('/verify-otp', {
        state: {
          email: result.email || trimmedEmail,
          reason: 'unverified',
          cooldownSeconds: result.cooldownRemaining ?? 0,
          message: 'Verify your email first. Enter your active 6-digit code or click Resend Code below.',
        },
        replace: true,
      });
    } else {
      setErrorMessage(result.error || 'Invalid email or password.');
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-[#FAF8F3] to-[#F2EFE6] flex flex-col justify-center py-12 px-4">
      <div className="sm:mx-auto sm:w-full sm:max-w-md mb-4">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5E6866] hover:text-[#123C38] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Home</span>
        </Link>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-3">
        <Link to="/" className="inline-flex justify-center">
          <BrandLogo size="md" />
        </Link>
        <h1 className="text-xl font-bold text-[#242B2A]">Sign in to your account</h1>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <Card padding="lg" className="space-y-5">
          {locationMessage && !errorMessage && (
            <Notification tone="info" message={locationMessage} />
          )}

          {errorMessage && (
            <Notification tone="error" title="Sign in failed" message={errorMessage} />
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <Input
              id="email"
              type="email"
              label="Email Address"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              leftIcon={<Mail className="w-4 h-4" />}
            />

            <Input
              id="password"
              type={showPassword ? 'text' : 'password'}
              label="Password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              leftIcon={<Lock className="w-4 h-4" />}
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="text-[#5E6866] hover:text-[#242B2A]"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              }
            />

            <div className="flex justify-end -mt-1">
              <Link
                to="/forgot-password"
                state={{ email: email.trim() }}
                className="text-xs font-medium text-[#116B68] hover:underline"
              >
                Forgot password?
              </Link>
            </div>

            <Button
              type="submit"
              variant="primary"
              fullWidth
              isLoading={isSubmitting}
              loadingText="Signing in..."
            >
              Sign In
            </Button>
          </form>

          <div className="pt-4 border-t border-[#EFECE4] text-center">
            <p className="text-xs text-[#5E6866]">
              Need an account?{' '}
              <Link to="/register" className="font-semibold text-[#116B68] hover:underline">
                Create Account
              </Link>
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
};
