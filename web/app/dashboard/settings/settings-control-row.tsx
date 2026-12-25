import type { ReactNode } from 'react';

/** The existing Settings row DOM, shared with device content management. */
export function SettingsControlRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="settings-reference-row settings-control-row"><div><strong>{label}</strong></div>{children}</div>;
}
