import styles from "./site-footer.module.css";

export function FilingLink() {
  const registration = process.env.NEXT_PUBLIC_PNLAB_ICP?.trim();
  if (!registration) return null;
  return <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{registration}</a>;
}

export function SiteFooter({ showPolicies = true }: { showPolicies?: boolean } = {}) {
  return <footer className={styles.siteFooter}>
    {showPolicies && <nav aria-label="服务说明"><a href="/terms">服务条款</a> · <a href="/privacy">隐私说明</a></nav>}
    <FilingLink />
  </footer>;
}
