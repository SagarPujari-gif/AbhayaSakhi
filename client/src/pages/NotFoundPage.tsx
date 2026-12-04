import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { Card } from '../components/ui';

export const NotFoundPage: React.FC = () => {
  useDocumentTitle('Page Not Found');
  const { isAuthenticated } = useAuth();

  return (
    <div className="min-h-screen bg-[#FAF8F3] flex flex-col items-center justify-center px-4 py-12">
      <Card padding="lg" className="max-w-md w-full text-center space-y-4">
        <div className="flex justify-center">
          <BrandLogo size="md" />
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#116B68]">404 Error</p>
          <h1 className="text-xl font-bold text-[#242B2A]">Page not found</h1>
          <p className="text-sm text-[#5E6866]">
            The page you requested does not exist or has been moved.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-2">
          <Link
            to={isAuthenticated ? '/dashboard' : '/'}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{isAuthenticated ? 'Back to Dashboard' : 'Back to Home'}</span>
          </Link>
        </div>
      </Card>
    </div>
  );
};
