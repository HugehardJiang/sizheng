import React from 'react';
import buugooLogoUrl from '../../assets/buugoo-logo.png';
import { cn } from '../../lib/utils';

export interface BuugooLogoProps {
  size?: number;
  className?: string;
  'aria-hidden'?: boolean;
}

/** Buugoo folded-wing "b" mark synced from D:\Project\buugoo\web\public\logo.png. */
export const BuugooLogo: React.FC<BuugooLogoProps> = ({
  size = 28,
  className,
  'aria-hidden': ariaHidden = true,
}) => {
  return (
    <img
      src={buugooLogoUrl}
      alt=""
      width={size}
      height={size}
      draggable={false}
      aria-hidden={ariaHidden}
      className={cn('shrink-0 object-contain select-none dark:invert', className)}
    />
  );
};

export interface BuugooBrandMarkProps {
  logoSize?: number;
  subtitle?: string;
  className?: string;
}

/** Combined Buugoo wordmark lockup matching D:\Project\buugoo\web\src\components\PublicHeader.vue. */
export const BuugooBrandMark: React.FC<BuugooBrandMarkProps> = ({
  logoSize = 26,
  subtitle = '布谷思政通',
  className,
}) => {
  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      <BuugooLogo size={logoSize} />
      <span className="shrink-0 text-[15px] font-bold tracking-tight text-zinc-950 dark:text-white">
        布谷
      </span>
      {subtitle && (
        <>
          <span aria-hidden="true" className="shrink-0 text-zinc-300 dark:text-zinc-700">
            |
          </span>
          <span className="truncate text-sm font-medium text-zinc-600 dark:text-zinc-400">
            {subtitle}
          </span>
        </>
      )}
    </div>
  );
};

export interface BuugooBirdArtProps {
  width?: number;
  height?: number;
  className?: string;
  'aria-hidden'?: boolean;
}

/** Ink-brush cuckoo bird perched on sage-leaf branch synced from D:\Project\buugoo\web\index.html. */
export const BuugooBirdArt: React.FC<BuugooBirdArtProps> = ({
  width = 168,
  height = 91,
  className,
  'aria-hidden': ariaHidden = true,
}) => {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 96 52"
      aria-hidden={ariaHidden}
      className={cn('overflow-visible select-none', className)}
    >
      <g className="buugoo-bird-art">
        <path
          d="M2 45.6 C 20 43.4, 46 44.6, 82 42 C 83.4 41.9, 83.6 42.6, 82.4 42.9 C 50 46.2, 22 46.8, 2.4 46.7 Z"
          fillOpacity={0.5}
          className="fill-[#141413] dark:fill-[#f4f4f5]"
        />
        <path
          d="M62 43.3 C 66 41.2, 70 38.9, 74.6 38.2"
          fill="none"
          strokeOpacity={0.42}
          strokeWidth={1}
          strokeLinecap="round"
          className="stroke-[#141413] dark:stroke-[#f4f4f5]"
        />
        <path
          d="M71.4 38.6 C 73.6 35.8, 77.4 35, 79.6 36 C 77.8 38.6, 74.6 39.6, 71.4 38.6 Z"
          fillOpacity={0.8}
          className="fill-[#5b7a4a] dark:fill-[#7fa36b]"
        />
        <path
          d="M66.4 41 C 67 38.2, 69.2 36.4, 71.4 36.2 C 71 38.6, 69 40.4, 66.4 41 Z"
          fillOpacity={0.5}
          className="fill-[#5b7a4a] dark:fill-[#7fa36b]"
        />
        <g className="buugoo-bird-body">
          <path
            d="M42.2 38.2 L 41.3 43.8 M 46.8 37.2 L 47.2 43.4"
            fill="none"
            strokeWidth={1.1}
            strokeLinecap="round"
            className="stroke-[#141413] dark:stroke-[#f4f4f5]"
          />
          <path
            d="M66 15.6 L 60.6 13.6 C 59.6 10.6, 56.8 8.9, 53.6 9.1 C 50.2 9.3, 47.6 11.6, 46.8 14.8 C 44.5 16.6, 40 18.4, 35.2 21.4 C 30.6 24.4, 26.8 28, 24 31.4 L 6 40.6 L 7.4 42.2 L 26.6 35.2 C 30.4 37.8, 36 39.2, 41.4 38.6 C 48.6 37.8, 54.6 33, 57.2 26.4 C 58.6 22.6, 59.4 19.6, 60.4 17.6 Z"
            fillOpacity={0.9}
            className="fill-[#141413] dark:fill-[#f4f4f5]"
          />
          <g
            fill="none"
            strokeWidth={0.9}
            strokeLinecap="round"
            className="stroke-[#ffffff] dark:stroke-[#09090b]"
          >
            <path d="M33 25.6 C 38 26.8, 44.4 26.6, 50.4 23.2" strokeOpacity={0.6} />
            <path d="M30.4 29 C 36 31, 42.6 30.8, 48 28" strokeOpacity={0.42} />
            <path d="M24.4 33.2 L 10.6 40.2" strokeOpacity={0.4} strokeWidth={0.7} />
            <path
              d="M45.8 34.4 l 2.6 -1.3 M 49.4 32.4 l 2.2 -1.3 M 52.4 29.9 l 1.8 -1.3"
              strokeOpacity={0.3}
              strokeWidth={0.7}
            />
          </g>
          <circle cx={55.3} cy={13.5} r={1.05} className="fill-[#ffffff] dark:fill-[#09090b]" />
        </g>
      </g>
      <g className="buugoo-bird-dots">
        <circle cx={76} cy={20} r={1.6} className="fill-[#5b7a4a] dark:fill-[#7fa36b]" />
        <circle cx={82} cy={20} r={1.6} className="fill-[#5b7a4a] dark:fill-[#7fa36b]" />
        <circle cx={88} cy={20} r={1.6} className="fill-[#5b7a4a] dark:fill-[#7fa36b]" />
      </g>
    </svg>
  );
};
