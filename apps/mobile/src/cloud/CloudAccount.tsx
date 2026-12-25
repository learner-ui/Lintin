import { useEffect, useState, type FormEvent } from 'react';
import { AppIcon } from '../../../../web/components/AppIcon';
import { LibraryConfirmationDialog } from '../../../../web/components/LibraryConfirmationDialog';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { cloudApi, cloudPlugin, requireCloudDevice, signedOutMode, type CloudUser } from './cloud-client';
import { useCloudMode } from './CloudModeProvider';
export { CloudLogin } from './CloudLogin';

type AccountProfile = CloudUser & {
  has_password: boolean;
  can_delete: boolean;
};

export function CloudAccountPanel() {
  const { state, select } = useCloudMode();
  const { text } = useLanguage();
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [savingName, setSavingName] = useState(false);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);

  const [signOutOpen, setSignOutOpen] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteCode, setDeleteCode] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);

  const user = state.authenticated ? state.user : null;

  useEffect(() => {
    if (!state.authenticated) return;
    const controller = new AbortController();
    void cloudApi<AccountProfile>('/api/account', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setProfile(result);
        setNameDraft(result.display_name ?? '');
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : text('无法读取账号信息。', 'Could not load account profile.'));
        }
      });
    return () => controller.abort();
  }, [state.authenticated, state.scope, text]);

  async function saveDisplayName() {
    if (!user || savingName) return;
    const trimmed = nameDraft.trim();
    if (trimmed === (profile?.display_name ?? '')) return;
    setSavingName(true);
    setError('');
    setStatus('');
    try {
      const updated = await cloudApi<AccountProfile>('/api/account', {
        method: 'PATCH',
        body: { display_name: trimmed },
      });
      setProfile(updated);
      setNameDraft(updated.display_name ?? '');
      setStatus(text('昵称已更新。', 'Nickname saved.'));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text('无法保存昵称。', 'Could not save nickname.'));
    } finally {
      setSavingName(false);
    }
  }

  async function startPasswordReset() {
    if (!user || resetBusy) return;
    setResetBusy(true);
    setError('');
    setStatus('');
    try {
      requireCloudDevice();
      await cloudPlugin.requestPasswordReset({ email: user.email });
      setResetOpen(true);
      setStatus(text('重置验证码已发送至你的邮箱。', 'A password reset code was sent to your email.'));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text('验证码发送失败。', 'Could not send reset code.'));
    } finally {
      setResetBusy(false);
    }
  }

  async function submitPasswordReset(event: FormEvent) {
    event.preventDefault();
    if (!user || resetBusy || resetCode.length !== 6) return;
    setResetBusy(true);
    setError('');
    try {
      requireCloudDevice();
      await cloudPlugin.resetPassword({ email: user.email, code: resetCode, password: resetPassword });
      setResetOpen(false);
      setResetCode('');
      setResetPassword('');
      setProfile(previous => previous ? { ...previous, has_password: true } : previous);
      setStatus(text('密码已更新。', 'Password updated.'));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text('密码重置失败。', 'Could not reset password.'));
    } finally {
      setResetBusy(false);
    }
  }

  async function confirmSignOut() {
    requireCloudDevice();
    await cloudPlugin.logout();
    select(signedOutMode);
  }

  async function startDeleteAccount() {
    if (!state.authenticated || deleteBusy) return;
    setDeleteBusy(true);
    setError('');
    setStatus('');
    try {
      requireCloudDevice();
      await cloudPlugin.requestDeleteCode({ scope: state.scope });
      setDeleteOpen(true);
      setDeleteCode('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text('无法发送注销验证码。', 'Could not send deletion code.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function confirmDeleteAccount(event: FormEvent) {
    event.preventDefault();
    if (!state.authenticated || deleteBusy || deleteCode.length !== 6) return;
    setDeleteBusy(true);
    setError('');
    try {
      requireCloudDevice();
      await cloudPlugin.deleteAccount({ scope: state.scope, code: deleteCode });
      select(signedOutMode);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text('账号注销失败，请检查验证码。', 'Could not delete account.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <>
      <header className="settings-section-heading settings-section-intro">
        <div>
          <h1>{text('账户', 'Account')}</h1>
          <p>{text('管理云端账号资料、密码、登录状态和账户注销。', 'Manage your cloud profile, password, session, and account erasure.')}</p>
        </div>
      </header>

      <section className="settings-panel settings-account-profile">
        <div className="settings-panel-heading">
          <h2>{text('个人资料', 'Profile')}</h2>
          <p>{text('当前服务器', 'Connected server')} · {state.origin}</p>
        </div>
        <label className="settings-account-field">
          <span>{text('昵称', 'Nickname')}</span>
          <input
            aria-label={text('昵称', 'Nickname')}
            maxLength={60}
            value={nameDraft}
            placeholder={text('设置显示昵称', 'Enter a display name')}
            onChange={event => setNameDraft(event.target.value)}
            onBlur={() => { void saveDisplayName(); }}
            disabled={savingName}
          />
          <small>{text('保存在云端账号中，可随时更改。', 'Stored on your cloud account.')}</small>
        </label>
        <label className="settings-account-field">
          <span>{text('邮箱', 'Email')}</span>
          <div className="settings-email-field">
            <AppIcon name="email" size={14} />
            <input aria-label={text('邮箱', 'Email')} value={user?.email ?? ''} disabled />
          </div>
        </label>
      </section>

      <section className="settings-panel settings-account-action">
        <div className="settings-panel-heading">
          <h2>{text('密码与登录', 'Password & Session')}</h2>
          <p>
            {profile?.has_password === false
              ? text('当前账号尚未设置密码，可以通过邮箱验证码设置密码。', 'Set a password using an email verification code.')
              : text('通过邮箱验证码重设当前账号密码，或退出此设备上的登录。', 'Reset your password via email verification or sign out on this device.')}
          </p>
        </div>
        <div className="settings-account-actions-row">
          <button type="button" className="settings-secondary-button" onClick={() => void startPasswordReset()} disabled={resetBusy}>
            {profile?.has_password === false ? text('设置密码', 'Set Password') : text('重设密码', 'Reset Password')}
          </button>
          <button type="button" className="settings-secondary-button" onClick={() => setSignOutOpen(true)}>
            {text('退出登录', 'Sign Out')}
          </button>
        </div>
        {resetOpen && (
          <form className="settings-inline-form" onSubmit={submitPasswordReset}>
            <input
              aria-label={text('邮箱验证码', 'Verification code')}
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              required
              placeholder={text('6 位验证码', '6-digit code')}
              value={resetCode}
              onChange={event => setResetCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={resetBusy}
            />
            <input
              aria-label={text('新密码', 'New password')}
              type="password"
              minLength={8}
              maxLength={256}
              required
              placeholder={text('新密码（至少 8 位）', 'New password (min 8 chars)')}
              value={resetPassword}
              onChange={event => setResetPassword(event.target.value)}
              disabled={resetBusy}
            />
            <button type="submit" className="settings-primary-button" disabled={resetBusy || resetCode.length !== 6 || resetPassword.length < 8}>
              {resetBusy ? text('正在提交…', 'Saving…') : text('保存密码', 'Save Password')}
            </button>
          </form>
        )}
      </section>

      <section className="settings-panel settings-danger-zone">
        <div className="settings-panel-heading">
          <h2>{text('危险区域', 'Danger Zone')}</h2>
          <p>{text('永久删除你的云端账号与全部个人数据，此操作不可撤销。', 'Permanently delete your cloud account and personal data. This cannot be undone.')}</p>
        </div>
        {profile && !profile.can_delete ? (
          <small>{text('当前管理员账号受保护，不能在此界面删除。', 'Protected admin accounts cannot be deleted here.')}</small>
        ) : (
          <button type="button" className="settings-danger-button" onClick={() => void startDeleteAccount()} disabled={deleteBusy}>
            {deleteBusy ? text('正在发送验证码…', 'Sending code…') : text('注销账号', 'Delete Account')}
          </button>
        )}
        {deleteOpen && (
          <form className="settings-inline-form" onSubmit={confirmDeleteAccount}>
            <input
              aria-label={text('注销验证码', 'Deletion verification code')}
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              required
              placeholder={text('输入邮箱中的 6 位确认码', 'Enter 6-digit email code')}
              value={deleteCode}
              onChange={event => setDeleteCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={deleteBusy}
            />
            <button type="submit" className="settings-danger-button" disabled={deleteBusy || deleteCode.length !== 6}>
              {deleteBusy ? text('正在注销…', 'Deleting…') : text('确认永久删除', 'Permanently Delete')}
            </button>
          </form>
        )}
      </section>

      {status && <div className="settings-demo-message" role="status">{status}</div>}
      {error && <p role="alert">{error}</p>}

      {signOutOpen && (
        <LibraryConfirmationDialog
          destructive
          title={text('退出登录', 'Sign Out')}
          description={text('确定要退出当前云端账号吗？退出后需要重新登录才能使用。', 'Sign out of your cloud account? You will need to sign in again to continue.')}
          confirmLabel={text('退出登录', 'Sign Out')}
          pendingLabel={text('正在退出…', 'Signing out…')}
          onClose={() => setSignOutOpen(false)}
          onConfirm={confirmSignOut}
        />
      )}
    </>
  );
}
