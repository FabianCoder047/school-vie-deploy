-- =====================================================================
-- 013 — Horaires spécifiques au primaire.
-- Le primaire ne commence pas forcément à l'heure du collège/lycée :
-- début 08:00, pause 10:00–10:20, fin 11:30 (déjà configurable).
-- Les valeurs restent modifiables dans Paramètres de l'école.
-- =====================================================================
ALTER TABLE school_settings
  ADD COLUMN debut_journee_primaire TIME NOT NULL DEFAULT '08:00:00' AFTER debut_journee,
  ADD COLUMN pause_primaire_debut   TIME NOT NULL DEFAULT '10:00:00' AFTER pause_matin_fin,
  ADD COLUMN pause_primaire_fin     TIME NOT NULL DEFAULT '10:20:00' AFTER pause_primaire_debut;
