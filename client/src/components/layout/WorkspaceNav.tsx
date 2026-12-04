import React from 'react';
import { NavLink } from 'react-router-dom';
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
  return (
    <nav
      aria-label="Personal safety workspace navigation"
      className="bg-white border border-[#DCE3E2] rounded-xl p-1.5 shadow-[0_1px_2px_0_rgba(32,43,43,0.03)] overflow-x-auto"
    >
      <div className="flex items-center gap-1 min-w-max">
        {WORKSPACE_LINKS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? item.emergency
                      ? 'bg-[#FDF2F2] text-[#B91C1C] border border-[#F5C2C2]'
                      : 'bg-[#DCEFEB] text-[#116B68]'
                    : item.emergency
                      ? 'text-[#B91C1C] hover:bg-[#FDF2F2]'
                      : 'text-[#697575] hover:text-[#202B2B] hover:bg-[#F6F8F8]'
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
