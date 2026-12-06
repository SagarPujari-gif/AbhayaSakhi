import React, { useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Menu,
  X,
  PhoneCall,
  LogOut,
  LayoutDashboard,
  User as UserIcon,
  Shield,
  Map,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { BrandLogo } from '../common/BrandLogo';
import { RoleBadge } from '../common/RoleBadge';
import { getInitials } from '../../utils/formatters';

const SECTION_LINKS = [
  { label: 'Home', hash: '#hero' },
  { label: 'Our Features', hash: '#features' },
  { label: 'How It Works', hash: '#how-it-works' },
];

export const Navbar: React.FC = () => {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { user, isAuthenticated, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const closeMenu = () => setIsMobileMenuOpen(false);

  const handleLogout = async () => {
    await logout();
    closeMenu();
    navigate('/login');
  };

  const handleSectionClick = (e: React.MouseEvent<HTMLAnchorElement>, hash: string) => {
    e.preventDefault();
    closeMenu();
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

  const isAdmin = user?.role === 'ADMIN';

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
      isActive
        ? 'bg-[#E8F0EB] text-[#123C38] shadow-2xs'
        : 'text-[#5E6866] hover:text-[#123C38] hover:bg-[#F2EFE6]/70'
    }`;

  return (
    <header className="sticky top-0 z-40 bg-[#FAF8F3]/92 backdrop-blur-md border-b border-[#E5E0D5]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 sm:h-[70px] gap-4">
          {/* Left: Brand Logo & Name */}
          <Link
            to="/"
            onClick={(e) => handleSectionClick(e, '#hero')}
            className="flex-shrink-0 focus-visible:outline-2 focus-visible:outline-[#116B68] rounded-lg"
          >
            <BrandLogo size="md" />
          </Link>

          {/* Centre: Core Landing & Route Navigation */}
          <nav
            className="hidden lg:flex items-center gap-1 text-sm font-medium text-[#5E6866]"
            aria-label="Primary navigation"
          >
            {SECTION_LINKS.map((item) => (
              <a
                key={item.hash}
                href={`/${item.hash}`}
                onClick={(e) => handleSectionClick(e, item.hash)}
                className="px-3.5 py-2 rounded-xl hover:text-[#123C38] hover:bg-[#F2EFE6]/70 transition-all whitespace-nowrap"
              >
                {item.label}
              </a>
            ))}
            <NavLink to="/safety-map" className={navLinkClass}>
              <span>Community Safety</span>
            </NavLink>
            <NavLink to="/privacy" className={navLinkClass}>
              <span>Privacy</span>
            </NavLink>
          </nav>

          {/* Right: Safety Map + Auth Actions */}
          <div className="hidden lg:flex items-center gap-2 flex-shrink-0">
            <NavLink to="/safety-map" className={navLinkClass}>
              <Map className="w-4 h-4" />
              <span>Safety Map</span>
            </NavLink>

            {isAuthenticated && user ? (
              <div className="flex items-center gap-1.5 pl-2 border-l border-[#E5E0D5]">
                <NavLink to="/dashboard" className={navLinkClass}>
                  <LayoutDashboard className="w-4 h-4" />
                  <span>Dashboard</span>
                </NavLink>
                {isAdmin && (
                  <NavLink to="/admin" className={navLinkClass}>
                    <Shield className="w-4 h-4" />
                    <span>Admin</span>
                  </NavLink>
                )}
                <Link
                  to="/profile"
                  className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-[#FAF8F3] transition-colors"
                  title="Profile"
                >
                  <div className="w-7 h-7 rounded-full overflow-hidden bg-[#E8F0EB] text-[#116B68] flex items-center justify-center text-xs font-semibold border border-[#CDE0D5]">
                    {user.profilePhotoUrl ? (
                      <img
                        src={user.profilePhotoUrl}
                        alt={user.fullName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span>{getInitials(user.fullName)}</span>
                    )}
                  </div>
                  <RoleBadge role={user.role} size="sm" showIcon={false} />
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="p-2 rounded-lg text-[#5E6866] hover:text-[#B91C1C] hover:bg-[#FDF2F2] transition-colors"
                  title="Sign out"
                  aria-label="Sign out"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 pl-2 border-l border-[#E5E0D5]">
                <Link
                  to="/login"
                  className="px-3.5 py-2 rounded-lg text-sm font-medium text-[#242B2A] hover:bg-[#FAF8F3] transition-colors whitespace-nowrap"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552] transition-colors whitespace-nowrap"
                >
                  Create Account
                </Link>
              </div>
            )}
          </div>

          {/* Mobile & Tablet Controls */}
          <div className="flex lg:hidden items-center gap-2">
            <Link
              to="/safety-map"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#116B68] bg-[#E8F0EB]/80 border border-[#CDE0D5]"
            >
              <Map className="w-3.5 h-3.5" />
              <span>Map</span>
            </Link>
            <a
              href="tel:112"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#B91C1C] bg-[#FDF2F2] border border-[#F5C2C2]"
            >
              <PhoneCall className="w-3.5 h-3.5 text-[#E65D5D]" />
              <span>112</span>
            </a>
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="inline-flex items-center justify-center min-w-[48px] min-h-[48px] p-2.5 rounded-xl text-[#242B2A] hover:bg-[#FAF8F3] active:bg-[#E8F0EB] touch-manipulation select-none transition-colors"
              aria-expanded={isMobileMenuOpen}
              aria-label="Toggle navigation menu"
            >
              {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile & Tablet Hamburger Drawer */}
      {isMobileMenuOpen && (
        <>
          <div
            className="lg:hidden fixed inset-0 z-40 bg-black/20"
            aria-hidden="true"
            onClick={closeMenu}
          />
          <div className="lg:hidden relative z-50 border-t border-[#E5E0D5] bg-white px-4 py-4 space-y-3 shadow-lg">
          {isAuthenticated && user && (
            <div className="flex items-center justify-between p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-full overflow-hidden bg-[#E8F0EB] text-[#116B68] flex items-center justify-center text-xs font-semibold flex-shrink-0">
                  {user.profilePhotoUrl ? (
                    <img
                      src={user.profilePhotoUrl}
                      alt={user.fullName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span>{getInitials(user.fullName)}</span>
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#242B2A] truncate">{user.fullName}</p>
                  <p className="text-xs text-[#5E6866] truncate">{user.email}</p>
                </div>
              </div>
              <RoleBadge role={user.role} size="sm" showIcon={false} />
            </div>
          )}

          <nav className="flex flex-col space-y-1" aria-label="Mobile navigation">
            {SECTION_LINKS.map((item) => (
              <a
                key={item.hash}
                href={`/${item.hash}`}
                onClick={(e) => handleSectionClick(e, item.hash)}
                className="px-3 py-2 rounded-lg text-sm font-medium text-[#5E6866] hover:text-[#116B68] hover:bg-[#FAF8F3]"
              >
                {item.label}
              </a>
            ))}
            <NavLink to="/safety-map" onClick={closeMenu} className={navLinkClass}>
              <Map className="w-4 h-4" />
              <span>Community Safety / Safety Map</span>
            </NavLink>
            <NavLink to="/privacy" onClick={closeMenu} className={navLinkClass}>
              <Shield className="w-4 h-4" />
              <span>Privacy &amp; Controls</span>
            </NavLink>

            {isAuthenticated && user && (
              <>
                <NavLink to="/dashboard" onClick={closeMenu} className={navLinkClass}>
                  <LayoutDashboard className="w-4 h-4" />
                  <span>Dashboard</span>
                </NavLink>
                <NavLink to="/profile" onClick={closeMenu} className={navLinkClass}>
                  <UserIcon className="w-4 h-4" />
                  <span>Profile</span>
                </NavLink>
                {isAdmin && (
                  <NavLink to="/admin" onClick={closeMenu} className={navLinkClass}>
                    <Shield className="w-4 h-4" />
                    <span>Admin</span>
                  </NavLink>
                )}
              </>
            )}
          </nav>

          {isAuthenticated ? (
            <button
              type="button"
              onClick={handleLogout}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-[#F5C2C2] bg-[#FDF2F2] text-sm font-medium text-[#B91C1C]"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#EFECE4]">
              <Link
                to="/login"
                onClick={closeMenu}
                className="text-center px-3 py-2.5 rounded-lg border border-[#E5E0D5] text-sm font-medium text-[#242B2A] hover:bg-[#FAF8F3]"
              >
                Sign In
              </Link>
              <Link
                to="/register"
                onClick={closeMenu}
                className="text-center px-3 py-2.5 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552]"
              >
                Create Account
              </Link>
            </div>
          )}
        </div>
        </>
      )}
    </header>
  );
};
