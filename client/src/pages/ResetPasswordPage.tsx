import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock } from 'lucide-react';
import { resetPasswordApi } from '../services/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { Button, Card, Input, Notification } from '../components/ui';

export const ResetPasswordPage: React.FC = () => {
  useDocumentTitle('Set New Password');
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialToken = searchParams.get('token') || '';
  const hasUrlToken = Boolean(initialToken.trim());

  const [token, setToken] = useState(initialToken);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    const trimmedToken = token.trim();
    if (trimmedToken.length < 32) {
      setErrorMessage('A valid password reset token is required. Use the link from your email.');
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

    setIsSubmitting(true);
    const result = await resetPasswordApi(trimmedToken, password);
    setIsSubmitting(false);

    if (result.success) {
      navigate('/login', {
        state: {
          message: result.message || 'Password updated. Please sign in with your new password.',
        },
        replace: true,
      });
    } else {
      setErrorMessage(result.error || 'Unable to reset password. The link may have expired.');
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
        <h1 className="text-xl font-bold text-[#242B2A]">Choose a new password</h1>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <Card padding="lg" className="space-y-5">
          {errorMessage && (
            <Notification tone="error" title="Reset failed" message={errorMessage} />
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {!hasUrlToken && (
              <Input
                id="token"
                type="text"
                label="Recovery Token"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste your recovery token"
                leftIcon={<KeyRound className="w-4 h-4" />}
              />
            )}

            <Input
              id="password"
              type={showPassword ? 'text' : 'password'}
              label="New Password"
              labelHint="(min. 8 chars, letter & number)"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter new password"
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

            <Input
              id="confirmPassword"
              type={showConfirmPassword ? 'text' : 'password'}
              label="Confirm New Password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repeat new password"
              leftIcon={<Lock className="w-4 h-4" />}
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="text-[#5E6866] hover:text-[#242B2A]"
                  aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              }
            />

            <Button
              type="submit"
              variant="primary"
              fullWidth
              isLoading={isSubmitting}
              loadingText="Updating password..."
            >
              Reset Password
            </Button>
          </form>

          <div className="pt-4 border-t border-[#EFECE4] text-center">
            <p className="text-xs text-[#5E6866]">
              Need a new link?{' '}
              <Link to="/forgot-password" className="font-semibold text-[#116B68] hover:underline">
                Request Password Reset
              </Link>
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
};
