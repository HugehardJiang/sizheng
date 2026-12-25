import React from 'react';

const BULB_STOPS = [
  { x: 60, y: 12, color: '#f59e0b', cls: 'sz-twinkle-a' },
  { x: 145, y: 18, color: '#dc2626', cls: 'sz-twinkle-b' },
  { x: 240, y: 11, color: '#16a34a', cls: 'sz-twinkle-c' },
  { x: 335, y: 17, color: '#fbbf24', cls: 'sz-twinkle-a' },
  { x: 430, y: 11, color: '#ef4444', cls: 'sz-twinkle-b' },
  { x: 525, y: 18, color: '#f59e0b', cls: 'sz-twinkle-c' },
  { x: 620, y: 11, color: '#22c55e', cls: 'sz-twinkle-a' },
  { x: 715, y: 18, color: '#dc2626', cls: 'sz-twinkle-b' },
  { x: 810, y: 11, color: '#fbbf24', cls: 'sz-twinkle-c' },
  { x: 905, y: 18, color: '#16a34a', cls: 'sz-twinkle-a' },
  { x: 1000, y: 12, color: '#ef4444', cls: 'sz-twinkle-b' },
  { x: 1095, y: 18, color: '#f59e0b', cls: 'sz-twinkle-c' },
  { x: 1190, y: 11, color: '#22c55e', cls: 'sz-twinkle-a' },
  { x: 1285, y: 18, color: '#dc2626', cls: 'sz-twinkle-b' },
  { x: 1380, y: 12, color: '#fbbf24', cls: 'sz-twinkle-c' },
];

export const ChristmasGarland: React.FC = () => (
  <div
    aria-hidden="true"
    className="pointer-events-none fixed inset-x-0 top-0 z-[35] h-7 overflow-hidden select-none"
  >
    <svg
      viewBox="0 0 1440 28"
      preserveAspectRatio="xMidYMin slice"
      className="h-full w-full opacity-90"
    >
      <defs>
        <filter id="sz-xmas-glow" x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="2.4" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Delicate evergreen swooping cord */}
      <path
        d="M-20,6 Q90,22 190,6 T400,6 T610,6 T820,6 T1030,6 T1240,6 T1460,6"
        fill="none"
        stroke="#166534"
        strokeWidth="1.8"
        strokeLinecap="round"
        opacity="0.72"
      />
      <path
        d="M-20,8 Q100,19 210,7 T420,7 T630,7 T840,7 T1050,7 T1260,7 T1460,7"
        fill="none"
        stroke="#14532d"
        strokeWidth="1.1"
        strokeDasharray="3 6"
        opacity="0.55"
      />

      {/* Left & Right holly berry clusters */}
      <g className="sz-sway">
        <path d="M22,4 C14,8 10,14 14,19 C20,16 25,11 26,4 Z" fill="#15803d" opacity="0.9" />
        <path d="M26,4 C34,8 38,14 34,19 C28,16 24,11 24,4 Z" fill="#166534" opacity="0.9" />
        <circle cx="24" cy="10" r="2.6" fill="#dc2626" />
        <circle cx="20.5" cy="13" r="2.2" fill="#b91c1c" />
        <circle cx="27.5" cy="13" r="2.2" fill="#ef4444" />
      </g>
      <g className="sz-sway">
        <path d="M1414,4 C1406,8 1402,14 1406,19 C1412,16 1417,11 1418,4 Z" fill="#15803d" opacity="0.9" />
        <path d="M1418,4 C1426,8 1430,14 1426,19 C1420,16 1416,11 1416,4 Z" fill="#166534" opacity="0.9" />
        <circle cx="1416" cy="10" r="2.6" fill="#dc2626" />
        <circle cx="1412.5" cy="13" r="2.2" fill="#b91c1c" />
        <circle cx="1419.5" cy="13" r="2.2" fill="#ef4444" />
      </g>

      {/* Subtle twinkling fairy lights */}
      <g filter="url(#sz-xmas-glow)">
        {BULB_STOPS.map((b, idx) => (
          <g key={idx} className={b.cls}>
            <line
              x1={b.x}
              y1={Math.max(4, b.y - 6)}
              x2={b.x}
              y2={b.y}
              stroke="#3f3f46"
              strokeWidth="0.9"
              opacity="0.55"
            />
            <circle cx={b.x} cy={b.y + 1.5} r="2.8" fill={b.color} />
            <circle cx={b.x - 0.8} cy={b.y + 0.7} r="0.9" fill="#ffffff" opacity="0.85" />
          </g>
        ))}
      </g>
    </svg>
  </div>
);

export const ChristmasSnowglobeIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 36 36" fill="none" className={className} aria-hidden="true">
    <defs>
      <radialGradient id="sz-globe-bg" cx="40%" cy="30%" r="70%">
        <stop offset="0%" stopColor="#1e3a5f" />
        <stop offset="100%" stopColor="#0f172a" />
      </radialGradient>
      <linearGradient id="sz-globe-base" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="#991b1b" />
        <stop offset="50%" stopColor="#dc2626" />
        <stop offset="100%" stopColor="#7f1d1d" />
      </linearGradient>
    </defs>

    {/* Glass dome */}
    <circle cx="18" cy="15.5" r="11.5" fill="url(#sz-globe-bg)" stroke="#e2e8f0" strokeWidth="1.2" />
    {/* Snow mound */}
    <path d="M8.5,21.5 Q18,18.2 27.5,21.5 A11.5,11.5 0 0 1 8.5,21.5 Z" fill="#f8fafc" />
    {/* Miniature pine tree */}
    <rect x="17.2" y="18.2" width="1.6" height="3" rx="0.4" fill="#78350f" />
    <polygon points="18,9.8 13.8,15.5 22.2,15.5" fill="#16a34a" />
    <polygon points="18,12.5 12.8,19 23.2,19" fill="#15803d" />
    {/* Golden star topper */}
    <circle cx="18" cy="9.2" r="1.4" fill="#fde047" />
    {/* Floating snow specks */}
    <circle cx="12.5" cy="12" r="0.9" fill="#ffffff" opacity="0.9" />
    <circle cx="23.5" cy="11.5" r="0.8" fill="#fef08a" opacity="0.9" />
    <circle cx="24" cy="16" r="0.7" fill="#ffffff" opacity="0.8" />
    <circle cx="11.5" cy="16.5" r="0.7" fill="#e0f2fe" opacity="0.85" />
    {/* Glass highlight */}
    <path d="M11,11.5 A8,8 0 0 1 16,8" stroke="#ffffff" strokeWidth="1.2" strokeLinecap="round" opacity="0.55" />
    {/* Crimson stand */}
    <path d="M10.5,25.5 L25.5,25.5 L27,30.5 Q18,32.2 9,30.5 Z" fill="url(#sz-globe-base)" />
    <rect x="10" y="24.2" width="16" height="2" rx="1" fill="#fbbf24" />
  </svg>
);

export const ChristmasCardBanner: React.FC = () => (
  <svg viewBox="0 0 320 76" fill="none" className="h-[72px] w-full" aria-hidden="true">
    <defs>
      <linearGradient id="sz-xmas-sky" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#0f2922" />
        <stop offset="55%" stopColor="#143a2e" />
        <stop offset="100%" stopColor="#3b1219" />
      </linearGradient>
    </defs>
    <rect width="320" height="76" fill="url(#sz-xmas-sky)" />
    {/* Soft snowy hills */}
    <path d="M0,58 Q80,44 165,56 T320,50 L320,76 L0,76 Z" fill="#f8fafc" fillOpacity="0.16" />
    <path d="M0,65 Q100,54 205,64 T320,59 L320,76 L0,76 Z" fill="#f8fafc" fillOpacity="0.22" />
    {/* Stars */}
    <circle cx="42" cy="18" r="1.4" fill="#fde68a" opacity="0.9" />
    <circle cx="96" cy="14" r="1" fill="#ffffff" opacity="0.8" />
    <circle cx="158" cy="20" r="1.2" fill="#fde68a" opacity="0.85" />
    <circle cx="212" cy="12" r="1" fill="#ffffff" opacity="0.7" />
    <circle cx="268" cy="16" r="1.6" fill="#fef08a" opacity="0.95" />
    <circle cx="294" cy="30" r="1" fill="#ffffff" opacity="0.75" />
    {/* Stylized pine silhouettes */}
    <polygon points="24,62 12,62 18,38" fill="#15803d" opacity="0.85" />
    <polygon points="46,64 30,64 38,30" fill="#166534" />
    <circle cx="38" cy="28" r="2.2" fill="#fde047" />
    <polygon points="282,63 266,63 274,32" fill="#15803d" />
    <circle cx="274" cy="30" r="2" fill="#fde047" />
    {/* Center title */}
    <text
      x="160"
      y="39"
      textAnchor="middle"
      fill="#fef3c7"
      fontSize="15"
      fontWeight="700"
      letterSpacing="2"
    >
      MERRY CHRISTMAS
    </text>
    <text
      x="160"
      y="56"
      textAnchor="middle"
      fill="#e2e8f0"
      fontSize="10.5"
      letterSpacing="1.5"
      opacity="0.9"
    >
      冬日暖灯 · 稳稳备考夜
    </text>
  </svg>
);
