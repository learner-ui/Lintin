export function YouTubeMark({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="youtube-mark"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d="M23.5 6.2a3 3 0 0 0-2.1-2.2c-1.9-.5-9.4-.5-9.4-.5s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8A3 3 0 0 0 2.6 20c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.2C24 15.9 24 12 24 12s0-3.9-.5-5.8Z" />
      <path className="youtube-mark-play" d="m9.5 15.6 6.3-3.6-6.3-3.6v7.2Z" />
    </svg>
  );
}
