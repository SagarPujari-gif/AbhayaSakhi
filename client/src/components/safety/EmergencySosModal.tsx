import React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, PhoneCall, Users } from 'lucide-react';
import { Button, Modal, Notification } from '../ui';
import type { TrustedContact } from '../../types/auth';

interface EmergencySosModalProps {
  isOpen: boolean;
  onClose: () => void;
  contacts?: TrustedContact[];
}

export const EmergencySosModal: React.FC<EmergencySosModalProps> = ({
  isOpen,
  onClose,
  contacts = [],
}) => {
  const eligibleCount = contacts.filter(
    (c) => c.email && c.emailVerified && c.invitationStatus === 'ACCEPTED' && c.canReceiveSos
  ).length;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Emergency SOS Options"
      subtitle="Select recipients for email alerts or call official helplines"
      icon={<AlertTriangle className="w-5 h-5 text-[#E65D5D]" />}
    >
      <div className="space-y-4">
        <Notification
          tone="info"
          message={`You have ${eligibleCount} verified, consenting contact(s) eligible for recipient-selected Emergency SOS alerts via Gmail SMTP. Opening the SOS Console lets you choose exact recipients, optional location sharing, and the 5-second safety buffer.`}
        />

        <div className="space-y-2.5">
          <Link
            to="/emergency-support"
            onClick={onClose}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-4 py-2.5 rounded-lg bg-[#E65D5D] text-white text-sm font-semibold hover:bg-[#D24848] transition-colors"
          >
            <Users className="w-4 h-4" />
            <span>Open SOS Console &amp; Select Recipients</span>
            <ArrowRight className="w-4 h-4" />
          </Link>

          <a
            href="tel:112"
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg border border-[#F5C2C2] bg-[#FDF2F2] text-[#B91C1C] text-sm font-semibold hover:bg-[#FCE5E5] transition-colors"
          >
            <PhoneCall className="w-4 h-4" />
            <span>Call 112 Now (Device Dialer)</span>
          </a>
        </div>

        <div className="flex justify-end pt-1">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
};
