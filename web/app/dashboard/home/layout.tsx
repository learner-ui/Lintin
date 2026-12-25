import type { ReactNode } from "react";
import "../../home-shell.css";
import "../../home-rails.css";
import "../../home-discovery-rails.css";
import "../../home-customize.css";
import "../../home-add-content.css";

export default function HomeLayout({ children }: Readonly<{ children: ReactNode }>) {
  return children;
}
