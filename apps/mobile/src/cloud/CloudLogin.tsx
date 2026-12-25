import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AppIcon } from '../../../../web/components/AppIcon';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { cloudPlugin, requireCloudDevice, type CloudAuthState } from './cloud-client';
import { useCloudMode } from './CloudModeProvider';
import styles from './login.module.css';

type AuthMode = 'login' | 'signup' | 'signupCode' | 'resetRequest' | 'resetConfirm' | 'otpEmail' | 'otpCode';
const RESEND_SECONDS = 60;

export function CloudLogin() {
  const { state, select } = useCloudMode();
  const { text } = useLanguage();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown(v => v - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  useEffect(() => {
    if (mode === 'signupCode' || mode === 'otpCode' || mode === 'resetConfirm') {
      codeRef.current?.focus();
    }
  }, [mode]);

  async function run<T>(task: () => Promise<T>): Promise<T | undefined> {
    if (pending.current) return undefined;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      return await task();
    } catch (reason) {
      if (mounted.current) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
      return undefined;
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function finishAuth(next: CloudAuthState | undefined) {
    if (!mounted.current || !next?.authenticated) return;
    select(next);
  }

  function switchMode(next: AuthMode, keepHint = false) {
    setMode(next);
    setCode('');
    setError('');
    if (!keepHint) setHint('');
    if (next !== 'signupCode') setPassword('');
  }

  async function handlePasswordLogin(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    const next = await run(() => {
      requireCloudDevice();
      return cloudPlugin.passwordLogin({ email: trimmed, password });
    });
    finishAuth(next);
  }

  async function handleSignupRequest(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    const result = await run(async () => {
      requireCloudDevice();
      return cloudPlugin.passwordSignup({ email: trimmed, password });
    });
    if (result && mounted.current) {
      setCode('');
      setCooldown(RESEND_SECONDS);
      setHint('');
      setMode('signupCode');
    }
  }

  async function handleVerifyCode(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6) return;
    const trimmed = email.trim();
    const next = await run(() => {
      requireCloudDevice();
      return cloudPlugin.verify({ email: trimmed, code });
    });
    finishAuth(next);
  }

  async function handleRequestOTP(event?: FormEvent) {
    event?.preventDefault();
    const trimmed = email.trim();
    const result = await run(async () => {
      requireCloudDevice();
      return cloudPlugin.requestCode({ email: trimmed });
    });
    if (result && mounted.current) {
      setCode('');
      setCooldown(RESEND_SECONDS);
      setHint('');
      setMode('otpCode');
    }
  }

  async function handleRequestReset(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    const result = await run(async () => {
      requireCloudDevice();
      return cloudPlugin.requestPasswordReset({ email: trimmed });
    });
    if (result && mounted.current) {
      setCode('');
      setPassword('');
      setCooldown(RESEND_SECONDS);
      setHint('');
      setMode('resetConfirm');
    }
  }

  async function handleResetConfirm(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6) return;
    const trimmed = email.trim();
    const result = await run(async () => {
      requireCloudDevice();
      return cloudPlugin.resetPassword({ email: trimmed, code, password });
    });
    if (result && mounted.current) {
      setPassword('');
      setCode('');
      setMode('login');
      setHint(text('密码已重置，请使用新密码登录。', 'Password updated. Sign in with your new password.'));
    }
  }

  const title = (() => {
    switch (mode) {
      case 'login': return text('登录到聆听', 'Sign in to Lintin');
      case 'signup': return text('创建账号', 'Create your account');
      case 'signupCode': return text('输入注册验证码', 'Verify your email');
      case 'resetRequest': return text('找回密码', 'Reset password');
      case 'resetConfirm': return text('设置新密码', 'Set a new password');
      case 'otpEmail': return text('使用邮箱验证码登录', 'Sign in with email code');
      case 'otpCode': return text('输入验证码', 'Enter verification code');
    }
  })();

  return (
    <main className={styles.cloudLoginPage}>
      <div className={styles.cloudLoginStack}>
        <div className={styles.cloudLoginBrand} aria-label="聆听">
          <img src="/brand-mark.svg" alt="" width={48} height={48} />
          <span>聆听</span>
        </div>
        <div className={styles.cloudLoginPanelSlot}>
          <section className={styles.cloudLoginCard} aria-labelledby="login-title">
            <h1 id="login-title">{title}</h1>
            {state.origin && <p className={styles.cloudLoginHint} dir="ltr">{state.origin}</p>}

            {mode === 'login' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handlePasswordLogin}>
                  <label className="sr-only" htmlFor="login-email">{text('邮箱', 'Email')}</label>
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder={text('邮箱', 'Email')}
                    required
                    maxLength={254}
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    disabled={busy}
                  />
                  <label className="sr-only" htmlFor="login-password">{text('密码', 'Password')}</label>
                  <input
                    id="login-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    placeholder={text('密码', 'Password')}
                    required
                    maxLength={256}
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || !email.trim() || !password}>
                    {busy ? text('正在登录…', 'Signing in…') : text('登录', 'Sign In')}
                  </button>
                </form>
                <div className={styles.cloudLoginSecondaryRow}>
                  <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('resetRequest')} disabled={busy}>
                    {text('忘记密码', 'Forgot password')}
                  </button>
                  <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('signup')} disabled={busy}>
                    {text('注册账号', 'Create account')}
                  </button>
                </div>
                <button
                  type="button"
                  className={`${styles.cloudLoginSecondary} ${styles.cloudLoginEmailChoice}`}
                  onClick={() => switchMode('otpEmail')}
                  disabled={busy}
                >
                  <AppIcon name="email" size={18} />
                  {text('使用邮箱验证码登录', 'Continue with email code')}
                </button>
              </>
            )}

            {mode === 'signup' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handleSignupRequest}>
                  <p className={styles.cloudLoginHint}>{text('新账号注册将赠送初始积分，需要通过邮箱验证码确认。', 'Verify your email address to activate your account.')}</p>
                  <label className="sr-only" htmlFor="signup-email">{text('邮箱', 'Email')}</label>
                  <input
                    id="signup-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder={text('邮箱', 'Email')}
                    required
                    maxLength={254}
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    disabled={busy}
                  />
                  <label className="sr-only" htmlFor="signup-password">{text('设置密码（至少 8 位）', 'Password (min 8 characters)')}</label>
                  <input
                    id="signup-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    placeholder={text('设置密码（至少 8 位）', 'Password (at least 8 characters)')}
                    required
                    minLength={8}
                    maxLength={256}
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || !email.trim() || password.length < 8}>
                    {busy ? text('正在发送…', 'Sending…') : text('发送注册验证码', 'Send verification code')}
                  </button>
                </form>
                <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('login')} disabled={busy}>
                  <AppIcon name="chevron-left" size={16} />
                  {text('已有账号，返回登录', 'Back to sign in')}
                </button>
              </>
            )}

            {mode === 'signupCode' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handleVerifyCode}>
                  <p className={styles.cloudLoginHint}>
                    {text(`验证码已发送至 ${email.trim()}，10 分钟内有效。`, `A verification code was sent to ${email.trim()} (valid 10 minutes).`)}
                  </p>
                  <label className="sr-only" htmlFor="signup-code">{text('6 位验证码', '6-digit code')}</label>
                  <input
                    ref={codeRef}
                    id="signup-code"
                    name="code"
                    className={styles.cloudLoginCode}
                    type="text"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    placeholder={text('6 位验证码', '6-digit code')}
                    value={code}
                    onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || code.length !== 6}>
                    {busy ? text('正在完成注册…', 'Completing signup…') : text('完成注册并登录', 'Verify & Sign In')}
                  </button>
                </form>
                <div className={styles.cloudLoginSecondaryRow}>
                  <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('signup')} disabled={busy}>
                    {text('返回修改', 'Edit email')}
                  </button>
                  <button
                    type="button"
                    className={styles.cloudLoginSecondary}
                    onClick={() => void handleSignupRequest({ preventDefault() {} } as FormEvent)}
                    disabled={busy || cooldown > 0}
                  >
                    {cooldown > 0 ? text(`${cooldown} 秒后重发`, `Resend in ${cooldown}s`) : text('重新发送', 'Resend')}
                  </button>
                </div>
              </>
            )}

            {mode === 'resetRequest' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handleRequestReset}>
                  <p className={styles.cloudLoginHint}>{text('输入你注册使用的邮箱，我们会发送 6 位重置验证码。', 'Enter your account email to receive a 6-digit reset code.')}</p>
                  <label className="sr-only" htmlFor="reset-email">{text('邮箱', 'Email')}</label>
                  <input
                    id="reset-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder={text('邮箱', 'Email')}
                    required
                    maxLength={254}
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || !email.trim()}>
                    {busy ? text('正在发送…', 'Sending…') : text('发送重置验证码', 'Send reset code')}
                  </button>
                </form>
                <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('login')} disabled={busy}>
                  <AppIcon name="chevron-left" size={16} />
                  {text('返回登录', 'Back to sign in')}
                </button>
              </>
            )}

            {mode === 'resetConfirm' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handleResetConfirm}>
                  <p className={styles.cloudLoginHint}>
                    {text(`验证码已发送至 ${email.trim()}，请输入验证码与新密码。`, `Code sent to ${email.trim()}. Enter the code and a new password.`)}
                  </p>
                  <label className="sr-only" htmlFor="reset-code">{text('6 位验证码', '6-digit code')}</label>
                  <input
                    ref={codeRef}
                    id="reset-code"
                    name="code"
                    className={styles.cloudLoginCode}
                    type="text"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    placeholder={text('6 位验证码', '6-digit code')}
                    value={code}
                    onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    disabled={busy}
                  />
                  <label className="sr-only" htmlFor="reset-password">{text('新密码', 'New password')}</label>
                  <input
                    id="reset-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    placeholder={text('新密码（至少 8 位）', 'New password (at least 8 characters)')}
                    required
                    minLength={8}
                    maxLength={256}
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || code.length !== 6 || password.length < 8}>
                    {busy ? text('正在重置…', 'Updating…') : text('确认重置密码', 'Update password')}
                  </button>
                </form>
                <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('login')} disabled={busy}>
                  <AppIcon name="chevron-left" size={16} />
                  {text('返回登录', 'Back to sign in')}
                </button>
              </>
            )}

            {mode === 'otpEmail' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handleRequestOTP}>
                  <label className="sr-only" htmlFor="otp-email">{text('邮箱', 'Email')}</label>
                  <input
                    id="otp-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder={text('邮箱', 'Email')}
                    required
                    maxLength={254}
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || !email.trim()}>
                    {busy ? text('正在发送…', 'Sending…') : text('发送验证码', 'Send code')}
                  </button>
                </form>
                <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('login')} disabled={busy}>
                  <AppIcon name="chevron-left" size={16} />
                  {text('使用密码登录', 'Use password instead')}
                </button>
              </>
            )}

            {mode === 'otpCode' && (
              <>
                <form className={styles.cloudLoginForm} onSubmit={handleVerifyCode}>
                  <p className={styles.cloudLoginHint}>
                    {text(`验证码已发送至 ${email.trim()}，10 分钟内有效。`, `A code was sent to ${email.trim()} and stays valid for 10 minutes.`)}
                  </p>
                  <label className="sr-only" htmlFor="otp-code">{text('6 位验证码', '6-digit code')}</label>
                  <input
                    ref={codeRef}
                    id="otp-code"
                    name="code"
                    className={styles.cloudLoginCode}
                    type="text"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    placeholder={text('6 位验证码', '6-digit code')}
                    value={code}
                    onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    disabled={busy}
                  />
                  <button className={styles.cloudLoginPrimary} type="submit" disabled={busy || code.length !== 6}>
                    {busy ? text('正在登录…', 'Signing in…') : text('登录', 'Sign In')}
                  </button>
                </form>
                <div className={styles.cloudLoginSecondaryRow}>
                  <button type="button" className={styles.cloudLoginSecondary} onClick={() => switchMode('otpEmail')} disabled={busy}>
                    {text('更换邮箱', 'Change email')}
                  </button>
                  <button type="button" className={styles.cloudLoginSecondary} onClick={() => void handleRequestOTP()} disabled={busy || cooldown > 0}>
                    {cooldown > 0 ? text(`${cooldown} 秒后重发`, `Resend in ${cooldown}s`) : text('重新发送', 'Resend')}
                  </button>
                </div>
              </>
            )}

            {hint && <p className={styles.cloudLoginHint} role="status">{hint}</p>}
            {error && <p className={styles.cloudLoginError} role="alert">{error}</p>}
          </section>
        </div>
      </div>
    </main>
  );
}
