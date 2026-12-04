import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Map } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export const FinalCtaSection: React.FC = () => {
  const { isAuthenticated } = useAuth();

  return (
    <section className="bg-[#FAF8F3] py-16 sm:py-24">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
        <div className="bg-[#123C38] text-[#FAF8F3] border border-[#1E544E] rounded-3xl p-8 sm:p-14 shadow-[0_20px_48px_-16px_rgba(18,60,56,0.35)] space-y-6">
          <div className="space-y-3">
            <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-white">
              Take a step towards safer journeys.
            </h2>
            <p className="text-sm sm:text-base text-[#D5E1DD] max-w-xl mx-auto">
              Build your safety circle. Stay informed. Help strengthen your community.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3.5 pt-2">
            <Link
              to={isAuthenticated ? '/dashboard' : '/register'}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 rounded-xl bg-[#D8C5A0] text-[#123C38] text-sm font-semibold hover:bg-[#E4D5B8] transition-colors shadow-sm"
            >
              <span>{isAuthenticated ? 'Open Your Dashboard' : 'Create Your Account'}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>

            <Link
              to="/safety-map"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 rounded-xl bg-white/10 text-white border border-white/25 text-sm font-semibold hover:bg-white/20 transition-colors"
            >
              <Map className="w-4 h-4" />
              <span>Explore Safety Map</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
};
