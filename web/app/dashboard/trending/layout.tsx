import { Suspense, type ReactNode } from "react";
import "../../discovery-pages.css";

export default function TrendingLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <Suspense>{children}</Suspense>;
}
