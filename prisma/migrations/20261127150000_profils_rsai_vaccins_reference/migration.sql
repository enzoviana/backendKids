-- Profil RSAI enrichi (lieu, secteur, présentation) et référentiel vaccinal.

ALTER TABLE "User"
  ADD COLUMN "adresse" TEXT,
  ADD COLUMN "codePostal" TEXT,
  ADD COLUMN "ville" TEXT,
  ADD COLUMN "region" TEXT,
  ADD COLUMN "secteur" TEXT,
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "presentation" TEXT,
  ADD COLUMN "experienceAnnees" INTEGER,
  ADD COLUMN "langues" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "disponibilites" TEXT;

ALTER TABLE "Etablissement" ADD COLUMN "region" TEXT;

CREATE TABLE "VaccinReference" (
  "id" TEXT NOT NULL,
  "nom" TEXT NOT NULL,
  "niveau" TEXT NOT NULL DEFAULT 'obligatoire',
  "description" TEXT,
  "ageMois" INTEGER,
  "dosesAttendues" INTEGER NOT NULL DEFAULT 1,
  "etablissementId" TEXT,
  "actif" BOOLEAN NOT NULL DEFAULT true,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VaccinReference_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VaccinReference_etablissementId_idx" ON "VaccinReference"("etablissementId");
CREATE INDEX "VaccinReference_niveau_actif_idx" ON "VaccinReference"("niveau", "actif");

ALTER TABLE "VaccinReference"
  ADD CONSTRAINT "VaccinReference_etablissementId_fkey"
  FOREIGN KEY ("etablissementId") REFERENCES "Etablissement"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Socle national : vaccins obligatoires et recommandés pour l'inscription en crèche.
INSERT INTO "VaccinReference"
  ("id", "nom", "niveau", "description", "ageMois", "dosesAttendues", "etablissementId", "actif", "createdAt", "updatedAt")
VALUES
  ('vacc-ref-dtp', 'Diphtérie-Tétanos-Polio (DTP)', 'obligatoire', 'Vaccination obligatoire depuis 2018 pour les enfants nés après le 1er janvier 2018.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-coqueluche', 'Coqueluche', 'obligatoire', 'Valence incluse dans le vaccin hexavalent.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-hib', 'Haemophilus influenzae b (Hib)', 'obligatoire', 'Protection contre les infections invasives à Hib.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-hepatite-b', 'Hépatite B', 'obligatoire', 'Vaccination obligatoire pour les enfants nés après le 1er janvier 2018.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-pneumocoque', 'Pneumocoque', 'obligatoire', 'Protection contre les infections à pneumocoque.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-meningocoque-c', 'Méningocoque C', 'obligatoire', 'Vaccination obligatoire depuis 2018.', 5, 2, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-ror', 'Rougeole-Oreillons-Rubéole (ROR)', 'obligatoire', 'Deux doses nécessaires pour une protection complète.', 12, 2, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-meningocoque-b', 'Méningocoque B', 'recommande', 'Recommandé chez le nourrisson depuis 2022.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-rotavirus', 'Rotavirus', 'recommande', 'Recommandé chez le nourrisson de moins de 6 mois.', 2, 3, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-grippe', 'Grippe (saisonnière)', 'recommande', 'Recommandé chaque automne pour les enfants à risque et l''entourage.', 6, 1, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-varicelle', 'Varicelle', 'recommande', 'Recommandé chez l''enfant sans antécédent de varicelle.', 12, 2, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('vacc-ref-hpv', 'Papillomavirus (HPV)', 'recommande', 'Recommandé chez les adolescents à partir de 11 ans.', 132, 2, NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
