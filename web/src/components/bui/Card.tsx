import * as React from 'react';
import { cn } from '../../lib/utils';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  radius?: 'xl' | '2xl' | '3xl';
  surface?: 'default' | 'subtle';
}

const RADIUS_CLASS: Record<NonNullable<CardProps['radius']>, string> = {
  xl: 'rounded-xl',
  '2xl': 'rounded-2xl',
  '3xl': 'rounded-3xl',
};

const SURFACE_CLASS: Record<NonNullable<CardProps['surface']>, string> = {
  default: 'bg-white dark:bg-zinc-950',
  subtle: 'bg-zinc-50 dark:bg-zinc-900/60',
};

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, radius = '2xl', surface = 'default', ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'border border-zinc-200 text-zinc-950 dark:border-zinc-800 dark:text-zinc-50',
        RADIUS_CLASS[radius],
        SURFACE_CLASS[surface],
        className,
      )}
      {...props}
    />
  ),
);
Card.displayName = 'Card';

const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn('flex flex-col space-y-1.5 p-3.5 sm:p-6', className)} {...props} />
  ),
);
CardHeader.displayName = 'CardHeader';

const CardTitle = React.forwardRef<HTMLHeadingElement, React.HTMLAttributes<HTMLHeadingElement>>(
  ({ className, ...props }, ref) => (
    <h3
      ref={ref}
      className={cn(
        'text-base font-semibold leading-snug tracking-tight text-zinc-950 dark:text-zinc-50',
        className,
      )}
      {...props}
    />
  ),
);
CardTitle.displayName = 'CardTitle';

const CardDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p ref={ref} className={cn('text-sm text-zinc-500 dark:text-zinc-400', className)} {...props} />
));
CardDescription.displayName = 'CardDescription';

const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn('px-3.5 pb-4 pt-0 sm:px-6 sm:pb-6', className)} {...props} />
  ),
);
CardContent.displayName = 'CardContent';

const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn('flex items-center px-3.5 pb-4 pt-0 sm:px-6 sm:pb-6', className)}
      {...props}
    />
  ),
);
CardFooter.displayName = 'CardFooter';

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent };
