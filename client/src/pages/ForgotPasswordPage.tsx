import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, Mail } from 'lucide-react';
import { forgotPasswordApi } from '../services/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { Button, Card, Input, Notification } from '../components/ui';

export const ForgotPasswordPage: React.FC = () => {
  useDocumentTitle('Forgot Password');
  const location = useLocation();
  const initialEmail = (location.state as { email?: string } | null)?.email || '';

  const [email, setEmail] = useState(initialEmail);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setIsSubmitting(true);
    const result = await forgotPasswordApi(trimmedEmail);
    setIsSubmitting(false);

    if (result.success) {
      setSuccessMessage(result.message);
    } else {
      setErrorMessage(result.error || 'Unable to process your request right now.');
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8F3] flex flex-col justify-center py-10 px-4">
      <div className="sm:mx-auto sm:w-full sm:max-w-md mb-4">
        <Link
          to="/login"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5E6866] hover:text-[#116B68] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Sign In</span>
        </Link>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center space-y-3">
        <Link to="/" className="inline-flex justify-center">
          <BrandLogo size="md" />
        </Link>
        <h1 className="text-xl font-bold text-[#242B2A]">Reset your password</h1>
        <p className="text-xs text-[#5E6866]">
          Enter your verified account email to receive a single-use recovery link.
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <Card padding="lg" className="space-y-5">
          {successMessage && (
            <Notification tone="success" title="Check your email" message={successMessage} />
          )}

          {errorMessage && (
            <Notification tone="error" title="Recovery error" message={errorMessage} />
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

            <Button
              type="submit"
              variant="primary"
              fullWidth
              isLoading={isSubmitting}
              loadingText="Sending recovery link..."
            >
              Send Recovery Link
            </Button>
          </form>

          <div className="pt-4 border-t border-[#EFECE4] flex items-center justify-between text-xs text-[#5E6866]">
            <Link to="/login" className="font-semibold text-[#116B68] hover:underline">
              Sign In
            </Link>
            <Link to="/reset-password" className="hover:text-[#116B68] hover:underline">
              Have a reset token?
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
};
