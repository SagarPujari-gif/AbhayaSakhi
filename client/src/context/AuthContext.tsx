import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useActivityTracker } from '../hooks/useActivityTracker';
import type {
  User,
  AuthContextType,
  LoginResult,
  RegisterResult,
  VerifyOtpResult,
  ResendOtpResult,
  UpdateProfileInput,
  ProfileResult,
} from '../types/auth';
import {
  loginApi,
  logoutApi,
  registerApi,
  verifyOtpApi,
  resendOtpApi,
  getMeApi,
  updateProfileApi,
  uploadPhotoApi,
  deletePhotoApi,
} from '../services/api';

const LEGACY_TOKEN_KEY = 'abhayasakhi_auth_token';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const restoreSession = useCallback(async () => {
    // Clean up any legacy localStorage JWT from older builds
    try {
      localStorage.removeItem(LEGACY_TOKEN_KEY);
    } catch {
      // Ignore storage access restrictions
    }

    const res = await getMeApi();

    if (res.success) {
      setUser(res.user);
    } else {
      setUser(null);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    restoreSession();
  }, [restoreSession]);

  const login = async (email: string, password: string): Promise<LoginResult> => {
    const res = await loginApi(email, password);

    if (res.success) {
      setUser(res.user);
    } else {
      setUser(null);
    }

    return res;
  };

  /**
   * Registration creates the user account in unverified status.
   * NEVER stores a token or sets authenticated session.
   */
  const register = async (
    fullName: string,
    email: string,
    password: string,
    acceptedTerms: boolean
  ): Promise<RegisterResult> => {
    return await registerApi(fullName, email, password, acceptedTerms);
  };

  /**
   * Verifies 6-digit OTP and marks the account verified.
   * Does NOT issue a login session; user must explicitly sign in on /login.
   */
  const verifyOtp = async (email: string, otp: string): Promise<VerifyOtpResult> => {
    return await verifyOtpApi(email, otp);
  };

  const resendOtp = async (email: string): Promise<ResendOtpResult> => {
    return await resendOtpApi(email);
  };

  const updateProfile = async (data: UpdateProfileInput): Promise<ProfileResult> => {
    if (!user) {
      return { success: false, error: 'User is not authenticated' };
    }
    const res = await updateProfileApi(data);
    if (res.success) {
      setUser(res.user);
    }
    return res;
  };

  const uploadPhoto = async (file: File): Promise<ProfileResult> => {
    if (!user) {
      return { success: false, error: 'User is not authenticated' };
    }
    const res = await uploadPhotoApi(file);
    if (res.success) {
      setUser(res.user);
    }
    return res;
  };

  const deletePhoto = async (): Promise<ProfileResult> => {
    if (!user) {
      return { success: false, error: 'User is not authenticated' };
    }
    const res = await deletePhotoApi();
    if (res.success) {
      setUser(res.user);
    }
    return res;
  };

  const refreshUser = async (): Promise<void> => {
    const res = await getMeApi();
    if (res.success) {
      setUser(res.user);
    }
  };

  const logout = async (): Promise<void> => {
    await logoutApi();
    setUser(null);
  };

  const value: AuthContextType = {
    user,
    isLoading,
    isAuthenticated: Boolean(user),
    login,
    register,
    verifyOtp,
    resendOtp,
    updateProfile,
    uploadPhoto,
    deletePhoto,
    refreshUser,
    logout,
  };

  useActivityTracker(Boolean(user), user?.id);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
