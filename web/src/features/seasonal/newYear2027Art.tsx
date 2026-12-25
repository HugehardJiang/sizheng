import React from 'react';

const LANTERNS = [
  { x: 110, scale: 0.9, cls: 'sz-lantern-a' },
  { x: 340, scale: 0.72, cls: 'sz-lantern-b' },
  { x: 1100, scale: 0.72, cls: 'sz-lantern-a' },
  { x: 1330, scale: 0.9, cls: 'sz-lantern-b' },
];

export const NewYear2027Garland: React.FC = () => (
  <div
    aria-hidden="true"
    className="pointer-events-none fixed inset-x-0 top-0 z-[35] h-9 overflow-hidden select-none"
  >
    <svg
      viewBox="0 0 1440 36"
      preserveAspectRatio="xMidYMin slice"
      className="h-full w-full opacity-92"
    >
      <defs>
        <linearGradient id="sz-ny-ribbon" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#991b1b" />
          <stop offset="25%" stopColor="#dc2626" />
          <stop offset="50%" stopColor="#f59e0b" />
          <stop offset="75%" stopColor="#dc2626" />
          <stop offset="100%" stopColor="#991b1b" />
        </linearGradient>
        <linearGradient id="sz-ny-lantern" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ef4444" />
          <stop offset="100%" stopColor="#991b1b" />
        </linearGradient>
      </defs>

      {/* Top sleek champagne-gold & vermilion hairline */}
      <rect x="0" y="0" width="1440" height="2.4" fill="url(#sz-ny-ribbon)" />
      <path
        d="M-10,4 Q180,15 360,4 T720,4 T1080,4 T1450,4"
        fill="none"
        stroke="#f59e0b"
        strokeWidth="0.9"
        opacity="0.52"
      />

      {/* Tiny sparkle diamonds */}
      {[220, 520, 720, 920, 1220].map((cx, i) => (
        <g key={i} className={i % 2 === 0 ? 'sz-twinkle-a' : 'sz-twinkle-b'}>
          <path
            d={`M${cx},8 L${cx + 1.8},12 L${cx},16 L${cx - 1.8},12 Z`}
            fill="#fbbf24"
            opacity="0.88"
          />
        </g>
      ))}

      {/* Geometric hanging lanterns */}
      {LANTERNS.map((l, idx) => (
        <g key={idx} transform={`translate(${l.x}, 2)`}>
          <g className={l.cls} transform={`scale(${l.scale})`}>
            <line x1="0" y1="0" x2="0" y2="7" stroke="#f59e0b" strokeWidth="1.2" />
            <rect x="-5" y="7" width="10" height="2.2" rx="1" fill="#f59e0b" />
            <ellipse cx="0" cy="15.5" rx="9" ry="7.2" fill="url(#sz-ny-lantern)" stroke="#fde68a" strokeWidth="0.8" />
            <ellipse cx="0" cy="15.5" rx="4.2" ry="7" fill="none" stroke="#fde68a" strokeWidth="0.55" opacity="0.65" />
            <rect x="-4.5" y="21.5" width="9" height="2" rx="0.9" fill="#f59e0b" />
            <line x1="0" y1="23.5" x2="0" y2="30" stroke="#f59e0b" strokeWidth="1.2" strokeLinecap="round" />
            <circle cx="0" cy="28" r="1.2" fill="#dc2626" />
          </g>
        </g>
      ))}
    </svg>
  </div>
);

export const NewYear2027LanternIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 36 36" fill="none" className={className} aria-hidden="true">
    <defs>
      <radialGradient id="sz-ny-badge" cx="35%" cy="25%" r="75%">
        <stop offset="0%" stopColor="#ef4444" />
        <stop offset="65%" stopColor="#b91c1c" />
        <stop offset="100%" stopColor="#7f1d1d" />
      </radialGradient>
      <linearGradient id="sz-ny-gold-ring" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#fef08a" />
        <stop offset="50%" stopColor="#f59e0b" />
        <stop offset="100%" stopColor="#b45309" />
      </linearGradient>
    </defs>

    {/* Coin/seal body */}
    <circle cx="18" cy="18" r="14" fill="url(#sz-ny-badge)" stroke="url(#sz-ny-gold-ring)" strokeWidth="2" />
    <circle cx="18" cy="18" r="11" fill="none" stroke="#fde68a" strokeWidth="0.7" strokeDasharray="2 2" opacity="0.7" />
    {/* Spark burst rays */}
    <path d="M18,5.5 L18,8.2 M28.5,11 L26.5,12.5 M7.5,11 L9.5,12.5" stroke="#fef08a" strokeWidth="1.2" strokeLinecap="round" />
    {/* Crisp 2027 mark */}
    <text
      x="18"
      y="16.5"
      textAnchor="middle"
      fill="#fef08a"
      fontSize="8.2"
      fontWeight="800"
      letterSpacing="0.4"
    >
      2027
    </text>
    <text
      x="18"
      y="25"
      textAnchor="middle"
      fill="#fffbeb"
      fontSize="7.4"
      fontWeight="700"
    >
      元旦
    </text>
  </svg>
);

export const NewYear2027CardBanner: React.FC = () => (
  <svg viewBox="0 0 320 78" fill="none" className="h-[74px] w-full" aria-hidden="true">
    <defs>
      <linearGradient id="sz-ny-sky" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#450a0a" />
        <stop offset="55%" stopColor="#7f1d1d" />
        <stop offset="100%" stopColor="#78350f" />
      </linearGradient>
      <linearGradient id="sz-ny-num" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="#fef3c7" />
        <stop offset="50%" stopColor="#fbbf24" />
        <stop offset="100%" stopColor="#fef08a" />
      </linearGradient>
    </defs>
    <rect width="320" height="78" fill="url(#sz-ny-sky)" />

    {/* Decorative firework bursts */}
    <g stroke="#fde68a" strokeWidth="1.1" strokeLinecap="round" opacity="0.72">
      <line x1="48" y1="26" x2="48" y2="14" />
      <line x1="48" y1="26" x2="58" y2="19" />
      <line x1="48" y1="26" x2="60" y2="28" />
      <line x1="48" y1="26" x2="56" y2="36" />
      <line x1="48" y1="26" x2="39" y2="35" />
      <line x1="48" y1="26" x2="36" y2="24" />
      <line x1="48" y1="26" x2="40" y2="17" />
    </g>
    <g stroke="#fca5a5" strokeWidth="1" strokeLinecap="round" opacity="0.72">
      <line x1="274" y1="24" x2="274" y2="13" />
      <line x1="274" y1="24" x2="283" y2="17" />
      <line x1="274" y1="24" x2="285" y2="26" />
      <line x1="274" y1="24" x2="280" y2="34" />
      <line x1="274" y1="24" x2="266" y2="33" />
      <line x1="274" y1="24" x2="263" y2="22" />
    </g>
    {/* Subtle auspicious wave line */}
    <path d="M0,66 Q80,54 160,64 T320,58 L320,78 L0,78 Z" fill="#f59e0b" fillOpacity="0.16" />

    <text
      x="160"
      y="43"
      textAnchor="middle"
      fill="url(#sz-ny-num)"
      fontSize="26"
      fontWeight="800"
      letterSpacing="4"
    >
      2027
    </text>
    <text
      x="160"
      y="61"
      textAnchor="middle"
      fill="#fef3c7"
      fontSize="11"
      letterSpacing="2.4"
      opacity="0.95"
    >
      烟花启新程 · 期末稳上岸
    </text>
  </svg>
);
