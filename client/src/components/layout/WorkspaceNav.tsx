import React, { useEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Bell,
  HandHeart,
  LayoutDashboard,
  Map,
  Navigation,
  Shield,
  User as UserIcon,
  Users,
} from 'lucide-react';

const WORKSPACE_LINKS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/journey-guardian', label: 'Journey Guardian', icon: Navigation },
  { to: '/trusted-contacts', label: 'Trusted Contacts', icon: Users },
  { to: '/emergency-support', label: 'Emergency Support', icon: Bell, emergency: true },
  { to: '/nearby-help', label: 'Nearby Help (1 km)', icon: HandHeart },
  { to: '/safety-map', label: 'Safety Map', icon: Map },
  { to: '/profile', label: 'Profile', icon: UserIcon },
  { to: '/privacy', label: 'Privacy Settings', icon: Shield },
];

export const WorkspaceNav: React.FC = () => {
  const navRef = useRef<HTMLElement | null>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    const activeEl = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [pathname]);

  return (
    <nav
      ref={navRef}
      aria-label="Personal safety workspace navigation"
      className="bg-white/95 border border-[#E5E0D5] rounded-2xl p-1.5 shadow-[0_1px_3px_rgba(18,60,56,0.04)] overflow-x-auto"
    >
      <div className="flex items-center gap-1 min-w-max">
        {WORKSPACE_LINKS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all whitespace-nowrap ${
                  isActive
                    ? item.emergency
                      ? 'bg-[#C93B3B] text-white shadow-xs'
                      : 'bg-[#123C38] text-white shadow-xs'
                    : item.emergency
                      ? 'text-[#B12F2F] hover:bg-[#FDF4F4]'
                      : 'text-[#5E6866] hover:text-[#242B2A] hover:bg-[#FAF8F3]'
                }`
              }
            >
              <Icon className="w-4 h-4 flex-shrink-0" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
};
