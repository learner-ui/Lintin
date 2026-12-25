import Link from "next/link";
import { FilingLink } from "../../components/SiteFooter";
import styles from "./legal.module.css";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return <main className={styles.legalDocument}>
    <Link href="/dashboard/home">← 返回聆听</Link>
    {children}
    <footer><FilingLink /></footer>
  </main>;
}
