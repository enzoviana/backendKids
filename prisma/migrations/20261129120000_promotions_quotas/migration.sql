-- Promotions commerciales autonomes et quotas par formule.
-- - Promotion : remise globale (tous les packs / comptes) ou ciblée (rôle,
--   compte, crèche, groupe territorial).
-- - Tarif : nombre maximum d'enfants et de crèches couverts, engagement
--   minimum facultatif.
-- - Abonnement : trace de la promotion appliquée lors de la souscription.

ALTER TABLE "Tarif" ADD COLUMN "maxEnfants" INTEGER;
ALTER TABLE "Tarif" ADD COLUMN "maxEtablissements" INTEGER;
ALTER TABLE "Tarif" ADD COLUMN "engagementMinMois" INTEGER;

ALTER TABLE "Abonnement" ADD COLUMN "promotionId" TEXT;
ALTER TABLE "Abonnement" ADD COLUMN "promotionPourcentage" INTEGER;

CREATE TABLE "Promotion" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL DEFAULT 'globale',
    "pourcentage" INTEGER NOT NULL DEFAULT 0,
    "cible" TEXT,
    "roleCible" TEXT,
    "userId" TEXT,
    "etablissementId" TEXT,
    "groupeId" TEXT,
    "cibleLibelle" TEXT,
    "code" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Promotion_type_idx" ON "Promotion"("type");
CREATE INDEX "Promotion_actif_idx" ON "Promotion"("actif");
