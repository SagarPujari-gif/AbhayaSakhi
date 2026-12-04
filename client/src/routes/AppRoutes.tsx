import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AppLayout } from '../components/layout/AppLayout';
import { HomePage } from '../pages/HomePage';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';
import { VerifyOtpPage } from '../pages/VerifyOtpPage';
import { ForgotPasswordPage } from '../pages/ForgotPasswordPage';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';
import { DashboardPage } from '../pages/DashboardPage';
import { JourneyGuardianPage } from '../pages/JourneyGuardianPage';
import { TrustedContactsPage } from '../pages/TrustedContactsPage';
import { EmergencySupportPage } from '../pages/EmergencySupportPage';
import { NearbyHelpPage } from '../pages/NearbyHelpPage';
import { ProfilePage } from '../pages/ProfilePage';
import { CommunitySafetyMapPage } from '../pages/CommunitySafetyMapPage';
import { PrivacyPage } from '../pages/PrivacyPage';
import { ContactInvitationPage } from '../pages/ContactInvitationPage';
import { EmergencyAckPage } from '../pages/EmergencyAckPage';
import { RecipientJourneyPage } from '../pages/RecipientJourneyPage';
import { AdminDashboardPage } from '../pages/AdminDashboardPage';
import { AdminUsersPage } from '../pages/AdminUsersPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { ProtectedRoute } from './ProtectedRoute';
import { PublicRoute } from './PublicRoute';
import { AdminRoute } from './AdminRoute';

const ScrollManager: React.FC = () => {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (hash) {
      const target = document.querySelector(hash);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [pathname, hash]);

  return null;
};

export const AppRoutes: React.FC = () => {
  return (
    <BrowserRouter>
      <ScrollManager />
      <Routes>
        {/* Public Pages */}
        <Route
          path="/"
          element={
            <AppLayout>
              <HomePage />
            </AppLayout>
          }
        />
        <Route
          path="/safety-map"
          element={
            <AppLayout>
              <CommunitySafetyMapPage />
            </AppLayout>
          }
        />
        <Route
          path="/privacy"
          element={
            <AppLayout>
              <PrivacyPage />
            </AppLayout>
          }
        />
        <Route
          path="/contact-invitation"
          element={
            <AppLayout>
              <ContactInvitationPage />
            </AppLayout>
          }
        />
        <Route
          path="/emergency-ack"
          element={
            <AppLayout>
              <EmergencyAckPage />
            </AppLayout>
          }
        />
        <Route
          path="/journey-live"
          element={
            <AppLayout>
              <RecipientJourneyPage />
            </AppLayout>
          }
        />

        {/* Guest-Only Authentication Routes */}
        <Route element={<PublicRoute />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/verify-otp" element={<VerifyOtpPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
        </Route>

        {/* Authenticated User Routes */}
        <Route element={<ProtectedRoute />}>
          <Route
            path="/dashboard"
            element={
              <AppLayout>
                <DashboardPage />
              </AppLayout>
            }
          />
          <Route
            path="/journey-guardian"
            element={
              <AppLayout>
                <JourneyGuardianPage />
              </AppLayout>
            }
          />
          <Route
            path="/trusted-contacts"
            element={
              <AppLayout>
                <TrustedContactsPage />
              </AppLayout>
            }
          />
          <Route
            path="/emergency-support"
            element={
              <AppLayout>
                <EmergencySupportPage />
              </AppLayout>
            }
          />
          <Route
            path="/nearby-help"
            element={
              <AppLayout>
                <NearbyHelpPage />
              </AppLayout>
            }
          />
          <Route
            path="/profile"
            element={
              <AppLayout>
                <ProfilePage />
              </AppLayout>
            }
          />
        </Route>

        {/* Administrator Routes */}
        <Route element={<AdminRoute />}>
          <Route
            path="/admin"
            element={
              <AppLayout>
                <AdminDashboardPage />
              </AppLayout>
            }
          />
          <Route
            path="/admin/users"
            element={
              <AppLayout>
                <AdminUsersPage />
              </AppLayout>
            }
          />
        </Route>

        {/* 404 Not Found */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  );
};
