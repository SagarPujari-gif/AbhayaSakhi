import React from 'react';
import { EmergencyAlertProvider } from '../../context/EmergencyAlertContext';
import { Navbar } from './Navbar';
import { Footer } from './Footer';

export const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <EmergencyAlertProvider>
      <div className="min-h-screen flex flex-col bg-[#FAF8F3] text-[#242B2A]">
        <Navbar />
        <main className="flex-1">{children}</main>
        <Footer />
      </div>
    </EmergencyAlertProvider>
  );
};
