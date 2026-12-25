import type { ReactNode } from "react";
import "../../settings-alignment.css";
import "../../settings-asr.css";
import "../../settings-provider.css";
import "../../settings-llm.css";
import "./settings-controls.css";

export default function SettingsLayout({ children }: Readonly<{ children: ReactNode }>) {
  return children;
}
