-- 登录相关的小状态；目前只存最近一次用过的 TOTP 时间步，防止同一验证码被重放。
CREATE TABLE IF NOT EXISTS auth_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
