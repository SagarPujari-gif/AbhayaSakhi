import React from 'react';
import { EmergencyAlertProvider } from '../../context/EmergencyAlertContext';
import { Navbar } from './Navbar';
import { Footer } from './Footer';

export const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <EmergencyAlertProvider>
      <div className="min-h-screen flex flex-col bg-[#F6F8F8] text-[#202B2B]">
        <Navbar />
        <main className="flex-1">{children}</main>
        <Footer />
      </div>
    </EmergencyAlertProvider>
  );
};
