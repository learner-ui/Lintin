import { Suspense } from "react";
import { redirect } from "next/navigation";
import { hostedMode } from "../../features/accounts/hosted-mode";
import { LoginForm } from "./login-form";
import styles from "./hosted-login.module.css";
import { SiteFooter } from "../../components/SiteFooter";

export const metadata = { robots: { index: false, follow: false } };

export default async function LoginPage() {
  // The local personal mode has no accounts (ADR 0001).
  if (!hostedMode) redirect("/dashboard/home");
  return <div className={styles.page}>
    <Suspense><LoginForm /></Suspense>
    <SiteFooter showPolicies={false} />
  </div>;
}
