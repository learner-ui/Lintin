import { useCallback, useEffect, useRef, useState } from 'react';
import { activeCloudScope } from '../cloud/cloud-client';
import {
  initialUserQuery,
  loadAdminUser,
  loadAdminUsers,
  type AdminUserDetail,
  type AdminUserPage,
  type UserQuery,
} from './admin-users-client';

const cachedAdminPages = new Map<string, AdminUserPage>();

function adminQueryKey(scope: string, query: UserQuery): string {
  return `${scope}:${query.q}:${query.status}:${query.role}:${query.source}:${query.sort}:${query.page}`;
}

export function useAdminUsers() {
  const currentScope = activeCloudScope() ?? 'local';
  const [query, setQuery] = useState<UserQuery>(initialUserQuery);
  const initialPage = cachedAdminPages.get(adminQueryKey(currentScope, initialUserQuery)) ?? null;
  const [page, setPage] = useState<AdminUserPage | null>(() => initialPage);
  const [loading, setLoading] = useState(() => initialPage === null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const selectedRef = useRef<number | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const scope = activeCloudScope() ?? 'local';
    const key = adminQueryKey(scope, query);
    const cached = cachedAdminPages.get(key) ?? null;
    if (cached && version === 0) {
      setPage(cached);
      setLoading(false);
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      if (!cached || version > 0) setLoading(true);
      setError('');
      void loadAdminUsers(query, controller.signal)
        .then(next => {
          if (!controller.signal.aborted) {
            cachedAdminPages.set(key, next);
            setPage(next);
          }
        })
        .catch(reason => {
          if (!controller.signal.aborted) {
            setError(reason instanceof Error ? reason.message : '用户列表读取失败。');
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, query.q ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, version]);

  useEffect(() => {
    if (selected === null) return;
    const controller = new AbortController();
    detailRequest.current = controller;
    const frame = requestAnimationFrame(() => {
      if (controller.signal.aborted) return;
      setDetailLoading(true);
      setDetailError('');
      void loadAdminUser(selected, controller.signal)
        .then(next => {
          if (!controller.signal.aborted && selectedRef.current === selected) setDetail(next);
        })
        .catch(reason => {
          if (!controller.signal.aborted) {
            setDetailError(reason instanceof Error ? reason.message : '用户详情读取失败。');
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setDetailLoading(false);
        });
    });
    return () => {
      cancelAnimationFrame(frame);
      controller.abort();
      if (detailRequest.current === controller) detailRequest.current = null;
    };
  }, [selected, version]);

  const selectUser = useCallback((id: number | null) => {
    detailRequest.current?.abort();
    selectedRef.current = id;
    setSelected(id);
    setDetail(null);
    setDetailError('');
    setDetailLoading(id !== null);
  }, []);

  const updateQuery = useCallback(
    (next: Partial<UserQuery>) => {
      setQuery(current => ({ ...current, ...next, page: next.page ?? 1 }));
      setLoading(true);
      selectUser(null);
    },
    [selectUser],
  );

  const refresh = useCallback(() => setVersion(value => value + 1), []);

  return {
    query,
    updateQuery,
    page,
    loading,
    error,
    refresh,
    selected,
    selectUser,
    detail,
    detailError,
    detailLoading,
  };
}
