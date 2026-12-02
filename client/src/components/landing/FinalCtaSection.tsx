import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Map } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export const FinalCtaSection: React.FC = () => {
  const { isAuthenticated } = useAuth();

  return (
    <section className="bg-[#F6F8F8] py-14 sm:py-20">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
        <div className="bg-white border border-[#DCE3E2] rounded-xl p-8 sm:p-12 shadow-[0_1px_2px_0_rgba(32,43,43,0.04)] space-y-6">
          <div className="space-y-2.5">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#202B2B]">
              Take a step towards safer journeys.
            </h2>
            <p className="text-sm sm:text-base text-[#697575] max-w-xl mx-auto">
              Build your safety circle. Stay informed. Help strengthen your community.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
            <Link
              to={isAuthenticated ? '/dashboard' : '/register'}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[46px] px-6 py-2.5 rounded-lg bg-[#116B68] text-white text-sm font-semibold hover:bg-[#0D5552] transition-colors"
            >
              <span>{isAuthenticated ? 'Open Your Dashboard' : 'Create Your Account'}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>

            <Link
              to="/safety-map"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[46px] px-6 py-2.5 rounded-lg bg-[#DCEFEB]/65 text-[#116B68] border border-[#BFDCD6] text-sm font-semibold hover:bg-[#DCEFEB] transition-colors"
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
