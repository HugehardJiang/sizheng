import { cn } from '../../lib/utils';

const DIGIT = /\d/;
const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

export interface RollingNumberProps {
  value: number | string;
  className?: string;
}

/** Mechanical per-digit rolling wheel; non-digit separators remain stationary. */
export function RollingNumber({ value, className }: RollingNumberProps) {
  const text = String(value);
  const chars = text.split('');

  return (
    <span className={cn('inline-flex items-baseline tabular-nums', className)}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex items-baseline">
        {chars.map((char, i) => {
          const key = chars.length - i;
          if (!DIGIT.test(char)) {
            return (
              <span className="leading-none" key={`s${key}`}>
                {char}
              </span>
            );
          }
          return (
            <span className="relative inline-block h-[1em] leading-none" key={`d${key}`}>
              <span className="invisible block h-[1em] leading-none">0</span>
              <span className="pointer-events-none absolute inset-0 overflow-hidden [contain:layout_style]">
                <span
                  className="flex flex-col will-change-transform transition-transform duration-[380ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
                  style={{ transform: `translate3d(0, -${Number(char) * 10}%, 0)` }}
                >
                  {DIGITS.map((d) => (
                    <span className="block h-[1em] leading-none" key={d}>
                      {d}
                    </span>
                  ))}
                </span>
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
