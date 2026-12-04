import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Search,
  RefreshCw,
  ArrowLeft,
  X,
  UserCheck,
  ChevronLeft,
  ChevronRight,
  Eye,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { RoleBadge } from '../components/common/RoleBadge';
import { HelperVerificationQueueCard } from '../components/safety/HelperVerificationQueueCard';
import { ProfilePhotoLightbox } from '../components/ui/ProfilePhotoLightbox';
import {
  adminUpdateHelperVerificationApi,
  getAdminChannelsStatusApi,
  getAdminUsersApi,
  updateUserRoleApi,
} from '../services/api';
import type { AdminChannelsStatus, AdminPagination, User, UserRole } from '../types/auth';
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDate, formatIndianDateTime, getInitials } from '../utils/formatters';

export const AdminUsersPage: React.FC = () => {
  useDocumentTitle('User Management');
  const { user: currentAdmin, isAuthenticated } = useAuth();

  const [users, setUsers] = useState<User[]>([]);
  const [totalUsers, setTotalUsers] = useState<number>(0);
  const [pagination, setPagination] = useState<AdminPagination>({
    total: 0,
    page: 1,
    limit: 10,
    totalPages: 1,
  });

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedRole, setSelectedRole] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState<number>(1);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [detailUser, setDetailUser] = useState<User | null>(null);
  const [targetUser, setTargetUser] = useState<User | null>(null);
  const [newRole, setNewRole] = useState<UserRole>('USER');
  const [isUpdatingRole, setIsUpdatingRole] = useState<boolean>(false);
  const [isUpdatingHelper, setIsUpdatingHelper] = useState<boolean>(false);
  const [isConfirmDialogOpen, setIsConfirmDialogOpen] = useState<boolean>(false);
  const [channelsStatus, setChannelsStatus] = useState<AdminChannelsStatus | null>(null);
  const [lightboxUser, setLightboxUser] = useState<{ url: string; name: string } | null>(null);

  const fetchUsers = useCallback(async () => {
    if (!isAuthenticated) return;

    setIsLoading(true);
    setErrorMessage(null);

    const result = await getAdminUsersApi({
      page: currentPage,
      limit: 10,
      search: searchQuery.trim(),
      role: selectedRole,
    });

    setIsLoading(false);

    if (result.success) {
      setUsers(result.users);
      setTotalUsers(result.total);
      setPagination(result.pagination);
    } else {
      setErrorMessage(result.error);
    }
  }, [isAuthenticated, currentPage, searchQuery, selectedRole]);

  useEffect(() => {
    fetchUsers();
    if (isAuthenticated) {
      void getAdminChannelsStatusApi().then((r) => {
        if (r.success) setChannelsStatus(r.data);
      });
    }
  }, [fetchUsers, isAuthenticated]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCurrentPage(1);
    fetchUsers();
  };

  const handleRoleFilterChange = (role: string) => {
    setSelectedRole(role);
    setCurrentPage(1);
  };

  const handleOpenRoleModal = (user: User) => {
    setTargetUser(user);
    setNewRole(user.role || 'USER');
    setIsConfirmDialogOpen(true);
  };

  const handleConfirmRoleChange = async () => {
    if (!isAuthenticated || !targetUser) return;

    if (targetUser.id === currentAdmin?.id) {
      setErrorMessage('You cannot change your own role.');
      setIsConfirmDialogOpen(false);
      return;
    }

    setIsUpdatingRole(true);
    setErrorMessage(null);

    const result = await updateUserRoleApi(targetUser.id, newRole);
    setIsUpdatingRole(false);
    setIsConfirmDialogOpen(false);

    if (result.success) {
      setSuccessMessage(`Updated role for ${targetUser.fullName} to ${newRole}.`);
      setUsers((prev) =>
        prev.map((u) => (u.id === targetUser.id ? { ...u, role: newRole } : u))
      );
      fetchUsers();
    } else {
      setErrorMessage(result.error);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <Link
            to="/admin"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#697575] hover:text-[#116B68] mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Admin Dashboard</span>
          </Link>
          <h1 className="text-xl sm:text-2xl font-bold text-[#202B2B]">User Management</h1>
          <p className="text-xs sm:text-sm text-[#697575]">
            Total registered users: {totalUsers}
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={fetchUsers}
          disabled={isLoading}
          className="self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </Button>
      </div>

      {successMessage && (
        <Notification
          tone="success"
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      )}

      {/* Search & Filter */}
      <Card padding="sm" className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="flex-1 flex items-center gap-2">
          <Input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name or email..."
            leftIcon={<Search className="w-4 h-4" />}
          />
          <Button type="submit" variant="primary">
            Search
          </Button>
          {searchQuery && (
            <Button
              variant="outline"
              onClick={() => {
                setSearchQuery('');
                setCurrentPage(1);
              }}
              title="Clear search"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </Button>
          )}
        </form>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          {(['ALL', 'USER', 'MODERATOR', 'ADMIN'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => handleRoleFilterChange(r)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                selectedRole === r
                  ? 'bg-[#116B68] text-white'
                  : 'bg-[#F6F8F8] text-[#202B2B] border border-[#DCE3E2] hover:bg-[#DCEFEB]/50'
              }`}
            >
              {r === 'ALL' ? 'All Roles' : r}
            </button>
          ))}
        </div>
      </Card>

      {/* Users Table / States */}
      {errorMessage ? (
        <ErrorState message={errorMessage} onRetry={fetchUsers} />
      ) : (
        <Card padding="none" className="overflow-hidden">
          {isLoading ? (
            <LoadingState label="Loading users..." />
          ) : users.length === 0 ? (
            <EmptyState
              icon={<UserCheck className="w-5 h-5 text-[#116B68]" />}
              title="No users found"
              description="Try a different search query or role filter."
            />
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F6F8F8] border-b border-[#DCE3E2] text-xs font-semibold text-[#697575]">
                      <th className="py-3 px-5">User</th>
                      <th className="py-3 px-5">Email</th>
                      <th className="py-3 px-5">Role</th>
                      <th className="py-3 px-5">Status</th>
                      <th className="py-3 px-5">Joined</th>
                      <th className="py-3 px-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EDF2F1] text-sm">
                    {users.map((u) => {
                      const isSelf = u.id === currentAdmin?.id;
                      return (
                        <tr key={u.id} className="hover:bg-[#F6F8F8]/70">
                          <td className="py-3.5 px-5">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full overflow-hidden bg-[#DCEFEB] text-[#116B68] flex items-center justify-center font-semibold text-xs flex-shrink-0">
                                {u.profilePhotoUrl ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLightboxUser({
                                        url: u.profilePhotoUrl!,
                                        name: u.fullName,
                                      })
                                    }
                                    aria-label={`View photo of ${u.fullName}`}
                                    className="w-full h-full cursor-pointer"
                                  >
                                    <img
                                      src={u.profilePhotoUrl}
                                      alt={u.fullName}
                                      className="w-full h-full object-cover"
                                    />
                                  </button>
                                ) : (
                                  <span>{getInitials(u.fullName)}</span>
                                )}
                              </div>
                              <div className="font-medium text-[#202B2B] flex items-center gap-1.5">
                                <span>{u.fullName}</span>
                                {isSelf && (
                                  <StatusBadge tone="primary" size="sm">
                                    You
                                  </StatusBadge>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-5 text-xs text-[#697575]">{u.email}</td>
                          <td className="py-3.5 px-5">
                            <RoleBadge role={u.role} size="sm" />
                          </td>
                          <td className="py-3.5 px-5">
                            <StatusBadge tone={u.isVerified ? 'success' : 'warning'} size="sm">
                              {u.isVerified ? 'Verified' : 'Pending'}
                            </StatusBadge>
                          </td>
                          <td className="py-3.5 px-5 text-xs text-[#697575]">
                            {formatIndianDate(u.createdAt)}
                          </td>
                          <td className="py-3.5 px-5 text-right space-x-2 whitespace-nowrap">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setDetailUser(u)}
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Details</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={isSelf}
                              onClick={() => handleOpenRoleModal(u)}
                              title={isSelf ? 'Cannot change your own role' : 'Change role'}
                            >
                              Change Role
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile View */}
              <div className="md:hidden divide-y divide-[#EDF2F1]">
                {users.map((u) => {
                  const isSelf = u.id === currentAdmin?.id;
                  return (
                    <div key={u.id} className="p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-full overflow-hidden bg-[#DCEFEB] text-[#116B68] flex items-center justify-center font-semibold text-xs flex-shrink-0">
                            {u.profilePhotoUrl ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxUser({ url: u.profilePhotoUrl!, name: u.fullName })
                                }
                                aria-label={`View photo of ${u.fullName}`}
                                className="w-full h-full cursor-pointer"
                              >
                                <img
                                  src={u.profilePhotoUrl}
                                  alt={u.fullName}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ) : (
                              <span>{getInitials(u.fullName)}</span>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#202B2B] truncate">
                              {u.fullName} {isSelf && '(You)'}
                            </p>
                            <p className="text-xs text-[#697575] truncate">{u.email}</p>
                          </div>
                        </div>
                        <RoleBadge role={u.role} size="sm" showIcon={false} />
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EDF2F1]">
                        <Button size="sm" variant="outline" onClick={() => setDetailUser(u)}>
                          Details
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={isSelf}
                          onClick={() => handleOpenRoleModal(u)}
                        >
                          Change Role
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {pagination.totalPages > 1 && (
                <div className="px-5 py-3.5 bg-[#F6F8F8] border-t border-[#DCE3E2] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#697575]">
                  <span>
                    Page {pagination.page} of {pagination.totalPages} ({totalUsers} users)
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage <= 1 || isLoading}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Previous</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setCurrentPage((p) => Math.min(pagination.totalPages, p + 1))}
                      disabled={currentPage >= pagination.totalPages || isLoading}
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>
      )}

      {/* User Details Modal */}
      <Modal
        isOpen={Boolean(detailUser)}
        onClose={() => setDetailUser(null)}
        title="User Details"
      >
        {detailUser && (
          <div className="space-y-4">
            <div className="space-y-2.5 text-xs sm:text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-[#697575]">Full Name</span>
                <span className="font-medium text-[#202B2B] text-right">
                  {detailUser.fullName}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#697575]">Email</span>
                <span className="text-[#202B2B] text-right break-all">{detailUser.email}</span>
              </div>
              <div className="flex justify-between gap-4 items-center">
                <span className="text-[#697575]">Role</span>
                <RoleBadge role={detailUser.role} size="sm" />
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#697575]">Phone</span>
                <span className="text-[#202B2B] text-right">
                  {detailUser.phoneNumber || 'Not set'}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#697575]">Email Verified</span>
                <span className="text-[#202B2B] text-right">
                  {detailUser.isVerified ? 'Yes' : 'No'}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#697575]">Joined</span>
                <span className="text-[#202B2B] text-right">
                  {formatIndianDateTime(detailUser.createdAt)}
                </span>
              </div>
              {detailUser.bio && (
                <div className="pt-2 border-t border-[#EDF2F1]">
                  <span className="text-[#697575] block mb-1 text-xs">Bio</span>
                  <p className="text-xs text-[#202B2B] bg-[#F6F8F8] border border-[#DCE3E2] rounded-lg p-2.5">
                    {detailUser.bio}
                  </p>
                </div>
              )}

              <div className="pt-3 border-t border-[#EDF2F1] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#697575] text-xs font-medium">Nearby Helper (1 km)</span>
                  <StatusBadge
                    tone={
                      detailUser.nearbyHelper?.verificationStatus === 'APPROVED'
                        ? 'success'
                        : detailUser.nearbyHelper?.verificationStatus === 'REJECTED'
                          ? 'emergency'
                          : 'neutral'
                    }
                    size="sm"
                  >
                    {detailUser.nearbyHelper
                      ? `${detailUser.nearbyHelper.verificationStatus}${
                          detailUser.nearbyHelper.optedIn ? ' • Opted In' : ' • Not Opted In'
                        }`
                      : 'Not Enrolled'}
                  </StatusBadge>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={
                      detailUser.id === currentAdmin?.id ||
                      isUpdatingHelper ||
                      detailUser.nearbyHelper?.verificationStatus === 'APPROVED'
                    }
                    isLoading={isUpdatingHelper}
                    onClick={async () => {
                      setIsUpdatingHelper(true);
                      const r = await adminUpdateHelperVerificationApi(detailUser.id, 'APPROVED');
                      setIsUpdatingHelper(false);
                      if (r.success) {
                        setSuccessMessage(r.message || 'Helper approved.');
                        setDetailUser((prev) =>
                          prev
                            ? {
                                ...prev,
                                nearbyHelper: {
                                  optedIn: r.data.optedIn,
                                  verificationStatus: r.data.verificationStatus,
                                  availabilityStatus: r.data.availabilityStatus,
                                },
                              }
                            : null
                        );
                        void fetchUsers();
                      } else {
                        setErrorMessage(r.error);
                      }
                    }}
                  >
                    Approve Helper
                  </Button>
                  <Button
                    size="sm"
                    variant="emergency"
                    disabled={
                      detailUser.id === currentAdmin?.id ||
                      isUpdatingHelper ||
                      detailUser.nearbyHelper?.verificationStatus === 'REJECTED'
                    }
                    onClick={async () => {
                      setIsUpdatingHelper(true);
                      const r = await adminUpdateHelperVerificationApi(detailUser.id, 'REJECTED');
                      setIsUpdatingHelper(false);
                      if (r.success) {
                        setSuccessMessage(r.message || 'Helper rejected.');
                        setDetailUser((prev) =>
                          prev
                            ? {
                                ...prev,
                                nearbyHelper: {
                                  optedIn: r.data.optedIn,
                                  verificationStatus: r.data.verificationStatus,
                                  availabilityStatus: r.data.availabilityStatus,
                                },
                              }
                            : null
                        );
                        void fetchUsers();
                      } else {
                        setErrorMessage(r.error);
                      }
                    }}
                  >
                    Reject Helper
                  </Button>
                </div>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <Button variant="outline" onClick={() => setDetailUser(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Role Change Confirmation Modal */}
      <ConfirmDialog
        isOpen={Boolean(isConfirmDialogOpen && targetUser)}
        onCancel={() => setIsConfirmDialogOpen(false)}
        onConfirm={handleConfirmRoleChange}
        title="Change User Role"
        description={
          targetUser
            ? `Select a new access role for ${targetUser.fullName} (${targetUser.email}).`
            : ''
        }
        confirmLabel="Confirm Change"
        isConfirming={isUpdatingRole}
        disabled={!targetUser || newRole === targetUser.role}
      >
        {targetUser && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              {(['USER', 'MODERATOR', 'ADMIN'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setNewRole(r)}
                  className={`min-h-[38px] py-2 px-3 rounded-lg border text-xs font-medium transition-colors ${
                    newRole === r
                      ? 'border-[#116B68] bg-[#DCEFEB] text-[#116B68]'
                      : 'border-[#DCE3E2] text-[#202B2B] hover:bg-[#F6F8F8]'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>

            {(newRole === 'ADMIN' || newRole === 'MODERATOR') && newRole !== targetUser.role && (
              <Notification
                tone="warning"
                message={
                  newRole === 'ADMIN'
                    ? 'Administrators can view all accounts and assign user roles.'
                    : 'Moderators receive elevated moderation permissions.'
                }
              />
            )}
          </div>
        )}
      </ConfirmDialog>
      {/* Administrator Messaging & Database Setup Diagnostics (Admin Only) */}
      {channelsStatus && (
        <Card padding="lg" className="space-y-3 border border-[#DCE3E2]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#202B2B]">
                Administrator Channel &amp; Provider Configuration
              </h2>
              <p className="text-xs text-[#697575]">
                Server-only provider readiness diagnostics. Ordinary users only see available delivery channels and never see environment setup instructions.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#202B2B]">SMS Gateway ({channelsStatus.sms.provider.toUpperCase()})</span>
                <StatusBadge
                  tone={channelsStatus.sms.configuredForOtp && channelsStatus.sms.configuredForSos ? 'success' : 'warning'}
                  size="sm"
                >
                  {channelsStatus.sms.configuredForOtp && channelsStatus.sms.configuredForSos
                    ? 'Active'
                    : 'Not Configured'}
                </StatusBadge>
              </div>
              <p className="text-[#475569]">{channelsStatus.sms.reason}</p>
              <p className="text-[11px] text-[#697575]">{channelsStatus.sms.dltRequirements}</p>
              {channelsStatus.sms.missingFields.length > 0 && (
                <p className="text-[11px] font-mono text-[#92400E]">
                  Missing env vars: {channelsStatus.sms.missingFields.join(', ')}
                </p>
              )}
            </div>

            <div className="p-3 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#202B2B]">Web Push &amp; Migrations 016 / 017</span>
                <StatusBadge
                  tone={channelsStatus.webPush.activeReady && channelsStatus.nearbyHelpers.schemaReady ? 'success' : 'warning'}
                  size="sm"
                >
                  {channelsStatus.webPush.activeReady && channelsStatus.nearbyHelpers.schemaReady
                    ? 'Ready'
                    : 'Setup Incomplete'}
                </StatusBadge>
              </div>
              <p className="text-[#475569]">
                Web Push: {channelsStatus.webPush.activeReady ? 'VAPID + Migration 016 active' : channelsStatus.webPush.reason}
              </p>
              <p className="text-[#475569]">
                WhatsApp: {channelsStatus.whatsapp.reason}
              </p>
              {(channelsStatus.webPush.missingFields.length > 0 ||
                channelsStatus.nearbyHelpers.missingFields.length > 0) && (
                <p className="text-[11px] font-mono text-[#92400E]">
                  Missing:{' '}
                  {[...channelsStatus.webPush.missingFields, ...channelsStatus.nearbyHelpers.missingFields].join(', ')}
                </p>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Nearby Helper Verification Queue */}
      <HelperVerificationQueueCard
        currentUserId={currentAdmin?.id}
        onUpdated={() => {
          void fetchUsers();
        }}
      />

      <ProfilePhotoLightbox
        isOpen={Boolean(lightboxUser)}
        imageUrl={lightboxUser?.url ?? null}
        alt={lightboxUser?.name ?? 'User avatar'}
        caption={lightboxUser?.name}
        onClose={() => setLightboxUser(null)}
      />
    </div>
  );
};
