import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Phone } from 'lucide-react';
import { BrandLogo } from '../common/BrandLogo';

const CURRENT_YEAR = new Date().getFullYear();

export const Footer: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();

  const handleHomeAnchor = (e: React.MouseEvent<HTMLAnchorElement>, hash: string) => {
    e.preventDefault();
    if (location.pathname === '/') {
      const target = document.querySelector(hash);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      window.history.replaceState(null, '', hash === '#hero' ? '/' : `/${hash}`);
    } else {
      navigate(hash === '#hero' ? '/' : `/${hash}`);
    }
  };

  return (
    <footer className="bg-[#123C38] text-[#FAF8F3] border-t border-[#1D524C] mt-auto">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-8">
          {/* Brand & Tagline */}
          <div className="lg:col-span-2 space-y-3.5">
            <Link
              to="/"
              onClick={(e) => handleHomeAnchor(e, '#hero')}
              className="inline-flex rounded-xl bg-white/95 px-3 py-1.5 shadow-xs"
            >
              <BrandLogo size="md" />
            </Link>
            <p className="text-xs font-semibold tracking-wide text-[#D8C5A0]">
              Safer journeys. Stronger communities. Accountable places.
            </p>
            <p className="text-xs text-[#C7D6D1] leading-relaxed max-w-sm">
              AbhayaSakhi is a women&apos;s safety platform combining personal readiness, live journey monitoring, community safety visibility, and civic infrastructure accountability.
            </p>
          </div>

          {/* Navigation Links */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-[#D8C5A0]">
              Navigation
            </h3>
            <ul className="space-y-2 text-xs text-[#D5E1DD]">
              <li>
                <a
                  href="/#hero"
                  onClick={(e) => handleHomeAnchor(e, '#hero')}
                  className="hover:text-[#116B68] transition-colors"
                >
                  Home
                </a>
              </li>
              <li>
                <a
                  href="/#features"
                  onClick={(e) => handleHomeAnchor(e, '#features')}
                  className="hover:text-[#116B68] transition-colors"
                >
                  Our Features
                </a>
              </li>
              <li>
                <a
                  href="/#how-it-works"
                  onClick={(e) => handleHomeAnchor(e, '#how-it-works')}
                  className="hover:text-[#116B68] transition-colors"
                >
                  How It Works
                </a>
              </li>
              <li>
                <Link to="/safety-map" className="hover:text-[#116B68] transition-colors">
                  Community Safety
                </Link>
              </li>
              <li>
                <Link to="/safety-map" className="hover:text-[#116B68] transition-colors">
                  Safety Map
                </Link>
              </li>
            </ul>
          </div>

          {/* Product Features & Privacy */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-[#D8C5A0]">
              Platform &amp; Privacy
            </h3>
            <ul className="space-y-2 text-xs text-[#D5E1DD]">
              <li>
                <Link to="/dashboard?action=sos" className="hover:text-[#116B68] transition-colors">
                  Emergency SOS
                </Link>
              </li>
              <li>
                <Link
                  to="/dashboard?action=journey"
                  className="hover:text-[#116B68] transition-colors"
                >
                  Journey Guardian
                </Link>
              </li>
              <li>
                <Link
                  to="/safety-map?view=report"
                  className="hover:text-[#116B68] transition-colors"
                >
                  Infrastructure Accountability
                </Link>
              </li>
              <li>
                <Link to="/privacy" className="hover:text-[#116B68] transition-colors">
                  Privacy &amp; User Controls
                </Link>
              </li>
              <li>
                <Link to="/register" className="hover:text-[#116B68] transition-colors">
                  Create Account
                </Link>
              </li>
            </ul>
          </div>

          {/* Emergency Information */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-[#FCA5A5]">
              Emergency Information
            </h3>
            <ul className="space-y-2 text-xs text-[#D5E1DD]">
              <li>
                <a
                  href="tel:112"
                  className="inline-flex items-center gap-1.5 font-semibold text-[#FCA5A5] hover:underline"
                >
                  <Phone className="w-3.5 h-3.5 text-[#FCA5A5]" />
                  <span>112 — National Emergency</span>
                </a>
              </li>
              <li>
                <a href="tel:1091" className="hover:text-[#D8C5A0] hover:underline">
                  1091 — Women Helpline
                </a>
              </li>
              <li>
                <a href="tel:181" className="hover:text-[#D8C5A0] hover:underline">
                  181 — Women in Distress
                </a>
              </li>
              <li>
                <a href="tel:1930" className="hover:text-[#D8C5A0] hover:underline">
                  1930 — Cyber Crime
                </a>
              </li>
            </ul>
            <p className="text-[11px] text-[#B6C8C2] leading-relaxed">
              AbhayaSakhi does not replace official emergency services. In immediate danger, dial 112.
            </p>
          </div>
        </div>

        <div className="mt-10 pt-5 border-t border-[#1F554F] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#B6C8C2]">
          <p>&copy; {CURRENT_YEAR} AbhayaSakhi. All rights reserved.</p>
          <p>Designed for women's safety and civic infrastructure accountability in India.</p>
        </div>
      </div>
    </footer>
  );
};
