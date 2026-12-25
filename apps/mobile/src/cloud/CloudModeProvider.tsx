import { Fragment, createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { useNavigate } from 'react-router';
import { cloudPlugin, setActiveCloudScope, signedOutMode, type CloudAuthState } from './cloud-client';
import { warmCloudProviderConfig } from './cloud-provider-config';
import {
  isAbortError,
  restoreCloudSessionWithRetry,
  shouldHandleSessionExpired,
} from './cloud-session-restore';
import { TranscriptPreferenceScope } from '../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-offset';
import styles from './login.module.css';

const Context = createContext<{ state: CloudAuthState; select: (state: CloudAuthState) => void } | null>(null);

export function CloudModeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<CloudAuthState>(signedOutMode);
  const [ready, setReady] = useState(!Capacitor.isNativePlatform());
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const navigate = useNavigate();
  const navigation = useRef(navigate);
  const stateRef = useRef<CloudAuthState>(signedOutMode);
  const restoringRef = useRef(false);
  const restoreAbortRef = useRef<AbortController | null>(null);
  useEffect(() => { navigation.current = navigate; }, [navigate]);

  const applyState = useCallback((value: CloudAuthState) => {
    stateRef.current = value;
    setActiveCloudScope(
      value.authenticated ? value.scope : null,
      value.authenticated ? value.user : null,
      value.origin,
    );
    if (value.authenticated) {
      warmCloudProviderConfig();
    }
    setState(value);
  }, []);

  const restoreSession = useCallback(() => {
    if (restoringRef.current) return;
    restoreAbortRef.current?.abort();
    const controller = new AbortController();
    restoreAbortRef.current = controller;
    restoringRef.current = true;
    setRetrying(true);
    setError('');
    void restoreCloudSessionWithRetry(() => cloudPlugin.restore(), { signal: controller.signal })
      .then(value => {
        if (controller.signal.aborted) return;
        applyState(value);
        setReady(true);
        if (!value.authenticated) navigation.current('/login', { replace: true });
      })
      .catch(reason => {
        if (controller.signal.aborted || isAbortError(reason)) return;
        setError(reason instanceof Error ? reason.message : '无法连接云端服务器，请重试。');
      })
      .finally(() => {
        if (restoreAbortRef.current === controller) {
          restoreAbortRef.current = null;
          restoringRef.current = false;
          setRetrying(false);
        }
      });
  }, [applyState]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let alive = true;
    const controller = new AbortController();
    restoreAbortRef.current = controller;
    restoringRef.current = true;
    void restoreCloudSessionWithRetry(() => cloudPlugin.restore(), { signal: controller.signal })
      .then(value => {
        if (!alive || controller.signal.aborted) return;
        applyState(value);
        setReady(true);
        if (!value.authenticated) navigation.current('/login', { replace: true });
      })
      .catch(reason => {
        if (!alive || controller.signal.aborted || isAbortError(reason)) return;
        setError(reason instanceof Error ? reason.message : '云端会话恢复失败，请检查网络。');
      })
      .finally(() => {
        if (restoreAbortRef.current === controller) {
          restoreAbortRef.current = null;
          restoringRef.current = false;
        }
      });
    const listener = cloudPlugin.addListener('sessionExpired', () => {
      if (!shouldHandleSessionExpired({
        alive,
        restoring: restoringRef.current,
        authenticated: stateRef.current.authenticated,
      })) {
        return;
      }
      applyState(signedOutMode);
      navigation.current('/login', { replace: true });
    });
    return () => {
      alive = false;
      restoringRef.current = false;
      restoreAbortRef.current?.abort();
      restoreAbortRef.current = null;
      void listener.then(handle => handle.remove());
    };
  }, [applyState]);

  if (!ready) {
    return (
      <main className={styles.cloudLoginPage} role={error ? 'alert' : 'status'}>
        <div className={styles.cloudLoginStack}>
          <div className={styles.cloudLoginBrand}>
            <img src="/brand-mark.svg" alt="" width={48} height={48} />
            <span>聆听</span>
          </div>
          <div className={styles.cloudLoginPanelSlot}>
            <section className={styles.cloudLoginCard}>
              <p className={styles.cloudLoginHint}>{error || '正在连接云端服务…'}</p>
              {error && (
                <>
                  <button
                    type="button"
                    className={styles.cloudLoginPrimary}
                    disabled={retrying}
                    onClick={restoreSession}
                  >
                    {retrying ? '正在重试…' : '重试连接'}
                  </button>
                  <button
                    type="button"
                    className={styles.cloudLoginSecondary}
                    disabled={retrying}
                    onClick={() => {
                      restoreAbortRef.current?.abort();
                      restoringRef.current = false;
                      void cloudPlugin.logout().catch(() => signedOutMode).then(() => {
                        applyState(signedOutMode);
                        setReady(true);
                        navigation.current('/login', { replace: true });
                      });
                    }}
                  >
                    返回登录
                  </button>
                </>
              )}
            </section>
          </div>
        </div>
      </main>
    );
  }

  return (
    <Context.Provider value={{
      state,
      select: value => {
        applyState(value);
        navigation.current(value.authenticated ? '/dashboard/home' : '/login', { replace: true });
      },
    }}>
      <TranscriptPreferenceScope.Provider value={state.authenticated ? `cloud:${state.user.id}` : ''}>
        <Fragment key={state.scope}>{children}</Fragment>
      </TranscriptPreferenceScope.Provider>
    </Context.Provider>
  );
}

export function useCloudMode() {
  const value = useContext(Context);
  if (!value) throw new Error('CloudModeProvider is missing');
  return value;
}
