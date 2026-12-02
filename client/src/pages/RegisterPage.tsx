import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, ArrowLeft, Lock, Mail, User as UserIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { Button, Card, Input, Notification } from '../components/ui';

export const RegisterPage: React.FC = () => {
  useDocumentTitle('Create Account');
  const { register } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [showTermsSummary, setShowTermsSummary] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      setErrorMessage('Full name must be at least 2 characters long.');
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      setErrorMessage('Password must be at least 8 characters and include a letter and a number.');
      return;
    }

    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    if (!acceptedTerms) {
      setErrorMessage('Please accept the Privacy Policy and Terms of Service to create an account.');
      return;
    }

    setIsSubmitting(true);
    const result = await register(trimmedName, trimmedEmail, password, acceptedTerms);
    setIsSubmitting(false);

    if (result.success) {
      navigate('/verify-otp', {
        state: {
          email: trimmedEmail,
          message: result.message,
          emailDeliveryFailed: result.emailDeliveryFailed,
          emailDeliveryError: result.emailDeliveryError,
          cooldownSeconds: result.retryAfter ?? (result.emailDeliveryFailed ? 0 : 60),
        },
        replace: true,
      });
    } else {
      setErrorMessage(result.error || 'Failed to register account.');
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

      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-3">
        <Link to="/" className="inline-flex justify-center">
          <BrandLogo size="md" />
        </Link>
        <h1 className="text-xl font-bold text-[#202B2B]">Create your account</h1>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <Card padding="lg" className="space-y-5">
          {errorMessage && (
            <Notification tone="error" title="Registration error" message={errorMessage} />
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <Input
              id="fullName"
              type="text"
              label="Full Name"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Enter your full name"
              leftIcon={<UserIcon className="w-4 h-4" />}
            />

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
              labelHint="(min. 8 chars, letter & number)"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters with a number"
              leftIcon={<Lock className="w-4 h-4" />}
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="text-[#697575] hover:text-[#202B2B]"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              }
            />

            <Input
              id="confirmPassword"
              type={showConfirmPassword ? 'text' : 'password'}
              label="Confirm Password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repeat your password"
              leftIcon={<Lock className="w-4 h-4" />}
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="text-[#697575] hover:text-[#202B2B]"
                  aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              }
            />

            <div className="space-y-2">
              <label className="flex items-start gap-2.5 text-xs text-[#4C5858] cursor-pointer select-none">
                <input
                  id="acceptedTerms"
                  type="checkbox"
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68] focus:ring-[#116B68]"
                />
                <span>
                  I accept the{' '}
                  <button
                    type="button"
                    onClick={() => setShowTermsSummary((prev) => !prev)}
                    className="font-semibold text-[#116B68] hover:underline"
                  >
                    Privacy Policy &amp; Terms of Service
                  </button>
                  .
                </span>
              </label>

              {showTermsSummary && (
                <div className="rounded-lg border border-[#E2E8E7] bg-[#F6F8F8] p-3 text-xs text-[#4C5858] space-y-1">
                  <p className="font-semibold text-[#202B2B]">Privacy &amp; Safety Commitments</p>
                  <p>
                    AbhayaSakhi stores your account details strictly for verification, profile safety tools,
                    and emergency support. Passwords are hashed, emails are verified via single-use codes,
                    and you retain control of your profile and session.
                  </p>
                </div>
              )}
            </div>

            <Button
              type="submit"
              variant="primary"
              fullWidth
              isLoading={isSubmitting}
              loadingText="Creating account..."
            >
              Create Account
            </Button>
          </form>

          <div className="pt-4 border-t border-[#EDF2F1] text-center">
            <p className="text-xs text-[#697575]">
              Already have an account?{' '}
              <Link to="/login" className="font-semibold text-[#116B68] hover:underline">
                Sign In
              </Link>
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
};
