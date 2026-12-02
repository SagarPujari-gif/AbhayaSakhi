import React from 'react';
import { Link } from 'react-router-dom';
import { Users, Shield, ArrowRight, ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { Card, StatusBadge } from '../components/ui';
import { RoleBadge } from '../components/common/RoleBadge';

export const AdminDashboardPage: React.FC = () => {
  useDocumentTitle('Admin Dashboard');
  const { user } = useAuth();

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#697575] hover:text-[#116B68] mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>User Dashboard</span>
          </Link>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-[#202B2B]">
              Admin Dashboard
            </h1>
            <RoleBadge role={user?.role} size="md" />
          </div>
          <p className="text-xs sm:text-sm text-[#697575] mt-1">
            Platform administration and role-based access governance.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card padding="md" className="flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-[#DCEFEB] text-[#116B68] flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <StatusBadge tone="success" size="sm">
                Active
              </StatusBadge>
            </div>
            <h2 className="text-base font-semibold text-[#202B2B]">User & Role Management</h2>
            <p className="text-xs sm:text-sm text-[#697575]">
              Inspect registered accounts in PostgreSQL, filter by role, and assign USER, MODERATOR, or ADMIN privileges.
            </p>
          </div>
          <Link
            to="/admin/users"
            className="inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552] transition-colors"
          >
            <span>Open User Management</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </Card>

        <Card padding="md" tone="subtle" className="flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-white border border-[#DCE3E2] text-[#116B68] flex items-center justify-center">
                <Shield className="w-5 h-5" />
              </div>
              <StatusBadge tone="neutral" size="sm">
                Upcoming Stage
              </StatusBadge>
            </div>
            <h2 className="text-base font-semibold text-[#202B2B]">Civic Hazard Moderation Queue</h2>
            <p className="text-xs sm:text-sm text-[#697575]">
              Moderation tools for reviewing community infrastructure reports will appear here once hazard reporting is connected.
            </p>
          </div>
          <Link
            to="/safety-map"
            className="inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg bg-white border border-[#DCE3E2] text-[#202B2B] text-sm font-medium hover:bg-[#EDF2F1] transition-colors"
          >
            <span>View Safety Map Shell</span>
          </Link>
        </Card>
      </div>
    </div>
  );
};
