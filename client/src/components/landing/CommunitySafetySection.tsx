import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FileText,
  Layers,
  ShieldCheck,
  History,
  MapPin,
  ArrowRight,
  Map,
  MessageSquarePlus,
} from 'lucide-react';
import { Card, StatusBadge } from '../ui';

type SampleCategory = 'ALL' | 'STREETLIGHT' | 'BUS_STOP' | 'PATHWAY';

interface SampleItem {
  id: string;
  category: Exclude<SampleCategory, 'ALL'>;
  title: string;
  statusLabel: 'Reported' | 'Under Review' | 'Verified';
  statusTone: 'warning' | 'primary' | 'success';
  note: string;
}

const SAMPLE_ITEMS: SampleItem[] = [
  {
    id: 'lighting',
    category: 'STREETLIGHT',
    title: 'Sample Streetlight Outage',
    statusLabel: 'Reported',
    statusTone: 'warning',
    note: 'Awaiting moderator review — clearly marked unverified until checked.',
  },
  {
    id: 'transit',
    category: 'BUS_STOP',
    title: 'Sample Bus Shelter Illumination',
    statusLabel: 'Verified',
    statusTone: 'success',
    note: 'Verified infrastructure finding with logged civic review history.',
  },
  {
    id: 'walkway',
    category: 'PATHWAY',
    title: 'Sample Footpath Obstruction',
    statusLabel: 'Under Review',
    statusTone: 'primary',
    note: 'Grouped reports along corridor undergoing moderator verification.',
  },
];

export const CommunitySafetySection: React.FC = () => {
  const [selectedCategory, setSelectedCategory] = useState<SampleCategory>('ALL');

  const categories: { id: SampleCategory; label: string }[] = [
    { id: 'ALL', label: 'All Categories' },
    { id: 'STREETLIGHT', label: 'Broken Streetlights' },
    { id: 'BUS_STOP', label: 'Unsafe Bus Stops' },
    { id: 'PATHWAY', label: 'Damaged Footpaths' },
  ];

  const visibleSamples =
    selectedCategory === 'ALL'
      ? SAMPLE_ITEMS.slice(0, 2)
      : SAMPLE_ITEMS.filter((item) => item.category === selectedCategory);

  const mapDestination =
    selectedCategory === 'ALL'
      ? '/safety-map'
      : `/safety-map?category=${selectedCategory}`;

  const workflowItems = [
    {
      icon: <FileText className="w-4 h-4 text-[#116B68]" />,
      title: '1. Categorized Submission',
      description:
        'Reports target physical infrastructure categories: broken streetlights, unsafe bus shelters, and damaged walkways.',
    },
    {
      icon: <Layers className="w-4 h-4 text-[#116B68]" />,
      title: '2. Issue Grouping',
      description:
        'Repeated concerns in the same corridor are structured to highlight persistent civic hazards cleanly.',
    },
    {
      icon: <ShieldCheck className="w-4 h-4 text-[#116B68]" />,
      title: '3. Moderator Verification',
      description:
        'Moderators screen out spam or personal identifiers and separate raw submissions from verified findings.',
    },
    {
      icon: <History className="w-4 h-4 text-[#116B68]" />,
      title: '4. Lifecycle Statuses',
      description:
        'Statuses move transparently through Reported, Under Review, Verified Finding, and Resolved.',
    },
  ];

  return (
    <section
      id="community-safety"
      className="bg-white border-b border-[#DCE3E2] py-14 sm:py-20"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* Left Column: Workflow & Direct Entry Points */}
          <div className="lg:col-span-6 space-y-6">
            <div className="space-y-2.5">
              <StatusBadge tone="primary" size="md">
                Community Safety
              </StatusBadge>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#202B2B]">
                Community safety intelligence with clear moderation boundaries.
              </h2>
              <p className="text-sm sm:text-base text-[#697575] leading-relaxed">
                Explore how public infrastructure hazards are categorized, reviewed, and distinguished between newly reported concerns and verified findings.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {workflowItems.map((item) => (
                <div
                  key={item.title}
                  className="p-4 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-2"
                >
                  <div className="w-8 h-8 rounded-lg bg-white border border-[#DCE3E2] flex items-center justify-center">
                    {item.icon}
                  </div>
                  <h3 className="text-sm font-semibold text-[#202B2B]">{item.title}</h3>
                  <p className="text-xs text-[#697575] leading-relaxed">{item.description}</p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to={mapDestination}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-[#116B68] text-white text-sm font-semibold hover:bg-[#0D5552] transition-colors"
              >
                <Map className="w-4 h-4" />
                <span>View Safety Map</span>
              </Link>
              <Link
                to="/safety-map?view=report"
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-[#DCEFEB]/65 border border-[#BFDCD6] text-[#116B68] text-sm font-semibold hover:bg-[#DCEFEB] transition-colors"
              >
                <MessageSquarePlus className="w-4 h-4" />
                <span>Report a Concern</span>
              </Link>
            </div>
          </div>

          {/* Right Column: Interactive Category & Status Preview */}
          <div className="lg:col-span-6">
            <Card padding="md" tone="subtle" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#DCE3E2]">
                <div>
                  <h3 className="text-sm font-semibold text-[#202B2B]">
                    Community Safety Map Preview
                  </h3>
                  <p className="text-xs text-[#697575]">
                    Filter sample categories below before opening the full Safety Map workspace
                  </p>
                </div>
                <StatusBadge tone="neutral" size="sm">
                  Sample Preview
                </StatusBadge>
              </div>

              {/* Functional Category Filter Buttons */}
              <div className="flex flex-wrap gap-2 text-xs" role="group" aria-label="Filter sample hazard category">
                {categories.map((cat) => {
                  const isActive = selectedCategory === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategory(cat.id)}
                      aria-pressed={isActive}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                        isActive
                          ? 'bg-[#116B68] text-white'
                          : 'bg-white border border-[#DCE3E2] text-[#202B2B] hover:border-[#116B68] hover:text-[#116B68]'
                      }`}
                    >
                      {cat.label}
                    </button>
                  );
                })}
              </div>

              {/* Illustrative Map Canvas */}
              <div className="relative min-h-64 rounded-lg bg-white border border-[#DCE3E2] overflow-hidden p-4 flex flex-col justify-between gap-4">
                <div
                  className="absolute inset-0 opacity-45 pointer-events-none"
                  style={{
                    backgroundImage:
                      'linear-gradient(to right, #DCE3E2 1px, transparent 1px), linear-gradient(to bottom, #DCE3E2 1px, transparent 1px)',
                    backgroundSize: '36px 36px',
                  }}
                />

                {/* Legend distinguishing Unverified Reports vs Verified Findings */}
                <div className="relative z-10 flex flex-wrap gap-2">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-[11px] font-medium text-[#B45309]">
                    <MapPin className="w-3 h-3" />
                    <span>Sample: Reported Concern (Unverified)</span>
                  </div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#DCEFEB] border border-[#BFDCD6] text-[11px] font-medium text-[#116B68]">
                    <ShieldCheck className="w-3 h-3" />
                    <span>Sample: Verified Finding</span>
                  </div>
                </div>

                {/* Filtered Sample Cards */}
                <div
                  className={`relative z-10 grid gap-2.5 mt-auto ${
                    visibleSamples.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
                  }`}
                >
                  {visibleSamples.map((sample) => (
                    <div
                      key={sample.id}
                      className="p-3 rounded-lg bg-white/95 border border-[#DCE3E2] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#202B2B]">
                          {sample.title}
                        </span>
                        <StatusBadge tone={sample.statusTone} size="sm">
                          {sample.statusLabel}
                        </StatusBadge>
                      </div>
                      <p className="text-[11px] text-[#697575]">{sample.note}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-xs text-[#697575]">
                  Live personal coordinates are never plotted. Concern database persistence is pending.
                </span>
                <Link
                  to={mapDestination}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#116B68] hover:underline whitespace-nowrap"
                >
                  <span>Open Map with Filter</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </section>
  );
};
