-- 游客预览与开放注册（ADR 0001 游客预览，2026-11-03）。
-- signup_source 持久记录注册来源：'legacy'（迁移前的既有账户，不推断历史）、
-- 'admin_invite'（此后由管理员邀请创建）、'self_signup'（自助注册，携带 200 初始礼包）。
ALTER TABLE users ADD COLUMN signup_source TEXT NOT NULL DEFAULT 'legacy';

-- 验证码用途：'login'（既有受邀登录）或 'signup'（未知邮箱的注册验证码，
-- 计入全站每日注册发信预算，与登录发信分开）。
ALTER TABLE auth_login_codes ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login';

-- 精选公开样例：显式发布/撤销，绝不从"已处理"或"管理员可见"自动推导。
-- 撤销（revoked_at 置时）或单集转私有后立即失去公开资格；本表不缓存正文。
CREATE TABLE IF NOT EXISTS public_episode_samples (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    published_by INTEGER REFERENCES users(id),
    published_at TEXT NOT NULL,
    note TEXT,
    revoked_at TEXT
);
