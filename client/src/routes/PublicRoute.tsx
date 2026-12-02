import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { LoadingState } from '../components/ui/States';

export const PublicRoute: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <LoadingState fullScreen label="Loading session..." />;
  }

  if (isAuthenticated) {
    const fromLoc = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from;
    const rawPath = fromLoc?.pathname;
    const destination =
      rawPath &&
      rawPath !== '/login' &&
      rawPath !== '/register' &&
      rawPath !== '/verify-otp' &&
      rawPath !== '/forgot-password' &&
      rawPath !== '/reset-password'
        ? `${rawPath}${fromLoc?.search || ''}`
        : '/dashboard';
    return <Navigate to={destination} replace />;
  }

  return <Outlet />;
};
