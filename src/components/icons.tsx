import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 18, strokeWidth = 1.6, ...props }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    ...props,
  };
}

export function FlowerMark({ size = 22, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden {...props}>
      <g stroke="currentColor" strokeWidth="1.25" fill="none">
        {[0, 72, 144, 216, 288].map((angle) => (
          <ellipse key={angle} cx="14" cy="8.6" rx="2.5" ry="4.7" transform={`rotate(${angle} 14 14)`} opacity="0.78" />
        ))}
      </g>
      <circle cx="14" cy="14" r="1.9" fill="currentColor" />
    </svg>
  );
}

export function BridgeMark({ size = 22, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden {...props}>
      <rect x="1.2" y="1.2" width="25.6" height="25.6" rx="7.4" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1.3" />
      <path d="M6 19.4V12.2M22 19.4V12.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M6 14.6c4.2 0 5.2-5.2 8-5.2s3.8 5.2 8 5.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M6 19.4h16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function UploadIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 16V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
    </svg>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 4v12" />
      <path d="m7.5 11.5 4.5 4.5 4.5-4.5" />
      <path d="M4 16.5V19a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2.5" />
    </svg>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="4.5" y="10.5" width="15" height="9.5" rx="2.4" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
      <path d="M12 14.5v2" />
    </svg>
  );
}

export function ClockIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4.2l2.6 1.6" />
    </svg>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 3.5 5 6v5.6c0 4 2.9 7.3 7 8.9 4.1-1.6 7-4.9 7-8.9V6l-7-2.5Z" />
      <path d="m9.2 12.1 2 2 3.6-3.7" />
    </svg>
  );
}

export function GaugeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.6 17.5a8 8 0 1 1 14.8 0" />
      <path d="M12 13.5 15.4 9" />
      <circle cx="12" cy="14.4" r="1.2" />
    </svg>
  );
}

export function VideoIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3.5" y="6.5" width="12" height="11" rx="2.4" />
      <path d="m15.5 12 5-3.2v6.4l-5-3.2Z" />
    </svg>
  );
}

export function PhotoIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.4" />
      <circle cx="9" cy="10" r="1.7" />
      <path d="m5.5 17.5 4.3-4.7a1.6 1.6 0 0 1 2.4 0L18.5 17.5" />
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m5 12.5 4.4 4.4L19 7.5" />
    </svg>
  );
}

export function XIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="9" y="9" width="11" height="11" rx="2.2" />
      <path d="M15 9V6.2A2.2 2.2 0 0 0 12.8 4H6.2A2.2 2.2 0 0 0 4 6.2v6.6A2.2 2.2 0 0 0 6.2 15H9" />
    </svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.5 7h15" />
      <path d="M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7" />
      <path d="M6.5 7l.8 11.1A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.9L17.5 7" />
      <path d="M10.5 11v5M13.5 11v5" />
    </svg>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.5 12h14" />
      <path d="m13 6.5 5.5 5.5L13 17.5" />
    </svg>
  );
}

export function InfoIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 11v5.2" />
      <circle cx="12" cy="8.4" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function AlertIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 4.8 3.9 18.4a.9.9 0 0 0 .8 1.4h14.6a.9.9 0 0 0 .8-1.4L12 4.8Z" />
      <path d="M12 10v4" />
      <circle cx="12" cy="16.7" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.8 4.6v4.1h-4.1" />
    </svg>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2.8 12S6 6.5 12 6.5 21.2 12 21.2 12 18 17.5 12 17.5 2.8 12 2.8 12Z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3.5 3.5l17 17" />
      <path d="M9.9 6.9A9.7 9.7 0 0 1 12 6.5c6 0 9.2 5.5 9.2 5.5a17 17 0 0 1-2.7 3.3" />
      <path d="M6.6 8.5A16.6 16.6 0 0 0 2.8 12s3.2 5.5 9.2 5.5c1 0 1.9-.1 2.7-.4" />
      <path d="M10.2 10.3a2.6 2.6 0 0 0 3.5 3.5" />
    </svg>
  );
}
