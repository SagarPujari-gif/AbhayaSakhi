import type { SharingState } from '../types/auth';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatCompassDirection(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

export function formatRelativeAge(updatedAt?: string | null, referenceNowMs = Date.now()): string {
  if (!updatedAt) return 'Awaiting fix';
  const parsed = Date.parse(updatedAt);
  if (Number.isNaN(parsed)) return 'Awaiting fix';
  const diffSec = Math.max(0, Math.floor((referenceNowMs - parsed) / 1000));
  if (diffSec < 8) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return new Date(parsed).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Generates HTML for the live GPS puck + optional subtle pulse + valid heading cone.
 */
export function buildLivePositionMarkerHtml(params: {
  stale: boolean;
  sharingState: SharingState;
  heading?: number | null;
}): string {
  const isStopped = params.sharingState === 'STOPPED';
  const isPausedOrStale = params.stale || params.sharingState === 'PAUSED';
  const coreColor = isStopped ? '#64748B' : isPausedOrStale ? '#D97706' : '#0F766E';
  const ringColor = isStopped
    ? 'rgba(100,116,139,0.22)'
    : isPausedOrStale
      ? 'rgba(217,119,6,0.28)'
      : 'rgba(15,118,110,0.34)';
  const showPulse = !isStopped && !isPausedOrStale;
  const hasHeading =
    !isStopped &&
    !isPausedOrStale &&
    typeof params.heading === 'number' &&
    Number.isFinite(params.heading) &&
    params.heading >= 0 &&
    params.heading <= 360;

  const headingCone = hasHeading
    ? `<div style="position:absolute;inset:0;transform:rotate(${Math.round(
        params.heading!
      )}deg);pointer-events:none;">
         <svg width="52" height="52" viewBox="0 0 52 52" style="display:block;">
           <defs>
             <linearGradient id="abhayaConeGrad" x1="0" y1="0" x2="0" y2="1">
               <stop offset="0%" stop-color="${coreColor}" stop-opacity="0.15"/>
               <stop offset="100%" stop-color="${coreColor}" stop-opacity="0.88"/>
             </linearGradient>
           </defs>
           <polygon points="26,2 34,17 18,17" fill="url(#abhayaConeGrad)" stroke="#ffffff" stroke-width="1.2" stroke-linejoin="round" />
         </svg>
       </div>`
    : '';

  return `
    <div style="position:relative;width:52px;height:52px;display:flex;align-items:center;justify-content:center;pointer-events:none;">
      ${
        showPulse
          ? `<span class="abhaya-live-pulse-ring" style="position:absolute;width:30px;height:30px;border-radius:9999px;background:${ringColor};"></span>`
          : ''
      }
      ${headingCone}
      <span style="position:relative;width:19px;height:19px;border-radius:9999px;background:${coreColor};border:3px solid #ffffff;box-shadow:0 2px 10px rgba(15,23,42,0.38);display:flex;align-items:center;justify-content:center;">
        <span style="width:5px;height:5px;border-radius:9999px;background:#ffffff;"></span>
      </span>
    </div>
  `;
}

export function buildEndpointPinHtml(label: string, bgColor: string): string {
  return `<div style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:9999px;background:${bgColor};color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.01em;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(15,23,42,0.28);white-space:nowrap;">${escapeHtml(label)}</div>`;
}

export function buildClusterBadgeHtml(total: number, reviewedCount: number): string {
  return `<div style="width:40px;height:40px;border-radius:9999px;background:#116B68;color:#ffffff;border:2.5px solid #ffffff;box-shadow:0 3px 10px rgba(15,23,42,0.28);display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:700;font-size:12px;line-height:1;">
    <span>${total}</span>
    ${reviewedCount > 0 ? `<span style="font-size:8px;opacity:0.9;">${reviewedCount} rev</span>` : ''}
  </div>`;
}

function getCategorySvgIcon(category: string, strokeColor: string): string {
  switch (category) {
    case 'STREETLIGHT':
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/></svg>`;
    case 'BUS_STOP':
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg>`;
    case 'PATHWAY':
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
    case 'ISOLATED_STRETCH':
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;
    case 'PUBLIC_TRANSIT':
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="3" rx="2"/><path d="M4 11h16"/><path d="M12 3v8"/><path d="m8 19-2 3"/><path d="m18 22-2-3"/><path d="M8 15h.01"/><path d="M16 15h.01"/></svg>`;
    case 'CROWDED_HUB':
    default:
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;
  }
}

export function buildSafetyReportPinHtml(params: {
  category?: string;
  shortLabel: string;
  isReviewed: boolean;
  isSelected: boolean;
}): string {
  const borderColor = params.isReviewed ? '#116B68' : '#D97706';
  const badgeBg = params.isReviewed ? '#EBF7F6' : '#FEF3C7';
  const iconColor = params.isReviewed ? '#116B68' : '#B45309';
  const shadow = params.isSelected
    ? '0 0 0 4px rgba(17,107,104,0.28), 0 4px 14px rgba(15,23,42,0.34)'
    : '0 2px 8px rgba(15,23,42,0.22)';
  const iconSvg = getCategorySvgIcon(params.category || '', iconColor);

  return `<div style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px 3px 5px;border-radius:9999px;background:#ffffff;border:2px solid ${borderColor};box-shadow:${shadow};font-size:11px;font-weight:700;color:#202B2B;white-space:nowrap;">
    <span style="width:20px;height:20px;border-radius:9999px;background:${badgeBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">${iconSvg}</span>
    <span>${escapeHtml(params.shortLabel)}</span>
  </div>`;
}

export function buildFacilityPinHtml(color: string, shortCode: string): string {
  return `<div style="width:26px;height:26px;border-radius:9999px;background:${color};color:#ffffff;border:2px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.28);display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;">${escapeHtml(shortCode)}</div>`;
}
