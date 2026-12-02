import React from 'react';
import { ShieldCheck, Shield, User } from 'lucide-react';
import type { UserRole } from '../../types/auth';
import { StatusBadge } from '../ui/StatusBadge';

interface RoleBadgeProps {
  role?: UserRole | string;
  size?: 'sm' | 'md';
  showIcon?: boolean;
}

export const RoleBadge: React.FC<RoleBadgeProps> = ({
  role = 'USER',
  size = 'sm',
  showIcon = true,
}) => {
  const normalizedRole = (role || 'USER').toUpperCase() as UserRole;
  const iconClass = size === 'sm' ? 'w-3 h-3' : 'w-3.5 h-3.5';

  if (normalizedRole === 'ADMIN') {
    return (
      <StatusBadge
        tone="primary"
        size={size}
        icon={showIcon ? <ShieldCheck className={iconClass} /> : undefined}
      >
        Admin
      </StatusBadge>
    );
  }

  if (normalizedRole === 'MODERATOR') {
    return (
      <StatusBadge
        tone="info"
        size={size}
        icon={showIcon ? <Shield className={iconClass} /> : undefined}
      >
        Moderator
      </StatusBadge>
    );
  }

  return (
    <StatusBadge
      tone="neutral"
      size={size}
      icon={showIcon ? <User className={iconClass} /> : undefined}
    >
      User
    </StatusBadge>
  );
};
