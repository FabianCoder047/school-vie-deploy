-- =====================================================
-- Migration 014_auth_security : sessions serveur, compteurs
-- de force brute persistants, CAPTCHA et barrière d'accès
-- au site (Basic Auth hebdomadaire).
-- =====================================================

-- Session serveur : l'identifiant est le SHA-256 du secret porté par le
-- cookie (le secret en clair n'est jamais stocké en base).
CREATE TABLE sessions (
  id                    CHAR(64) NOT NULL PRIMARY KEY,
  user_id               BIGINT UNSIGNED NOT NULL,
  created_at            DATETIME NOT NULL,
  last_activity_at      DATETIME NOT NULL,
  absolute_expires_at   DATETIME NOT NULL,
  inactivity_expires_at DATETIME NOT NULL,
  revoked_at            DATETIME NULL,
  ip_address            VARCHAR(45) NULL,
  user_agent            VARCHAR(255) NULL,
  KEY idx_sessions_user (user_id, revoked_at),
  KEY idx_sessions_activity (inactivity_expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Lier les refresh tokens à leur session (révocation en cascade logique).
ALTER TABLE refresh_tokens
  ADD COLUMN session_id CHAR(64) NULL,
  ADD KEY idx_refresh_session (session_id);

-- Événements d'échec : compteurs persistants (survivent au redémarrage).
CREATE TABLE auth_rate_events (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_type   VARCHAR(32) NOT NULL,
  ip_address   VARCHAR(45) NULL,
  account_key  VARCHAR(190) NULL,
  password_key CHAR(64) NULL,
  created_at   DATETIME NOT NULL,
  KEY idx_are_ip_time (ip_address, created_at),
  KEY idx_are_account_time (account_key, created_at),
  KEY idx_are_pwd_time (password_key, created_at),
  KEY idx_are_time (created_at)
) ENGINE=InnoDB;

-- Blocations temporaires (IP, compte, global) et mode CAPTCHA global.
CREATE TABLE auth_blocks (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  scope      ENUM('IP','ACCOUNT','GLOBAL') NOT NULL,
  block_key  VARCHAR(190) NOT NULL,
  reason     VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL,
  expires_at DATETIME NOT NULL,
  UNIQUE KEY uq_auth_block (scope, block_key),
  KEY idx_auth_blocks_exp (expires_at)
) ENGINE=InnoDB;

-- Défis CAPTCHA à usage unique (fallback local si aucun provider externe).
CREATE TABLE captcha_challenges (
  id          CHAR(64) NOT NULL PRIMARY KEY,
  answer_hash CHAR(64) NOT NULL,
  expires_at  DATETIME NOT NULL,
  used_at     DATETIME NULL,
  created_at  DATETIME NOT NULL
) ENGINE=InnoDB;

-- Alertes de sécurité (spray de mots de passe, pics anormaux).
CREATE TABLE auth_alerts (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  reason     VARCHAR(64) NOT NULL,
  details    JSON NULL,
  created_at DATETIME NOT NULL,
  KEY idx_auth_alerts_reason_time (reason, created_at)
) ENGINE=InnoDB;

-- Barrière d'accès au site (fenêtre Basic du navigateur), renouvelée
-- chaque lundi et envoyée par e-mail au personnel.
CREATE TABLE site_access (
  id               TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
  username         VARCHAR(100) NOT NULL,
  password_hash    VARCHAR(255) NOT NULL,
  gate_secret      CHAR(64) NOT NULL,   -- cookie de barrière, tourne à chaque renouvellement
  rotated_at       DATETIME NOT NULL,
  next_rotation_at DATETIME NOT NULL,
  CONSTRAINT chk_site_access_single CHECK (id = 1)
) ENGINE=InnoDB;
