-- Groupes territoriaux, RSAI référentes et offres one-shot / promotionnelles.

-- Groupe territorial supervisé par un ou plusieurs directeurs.
CREATE TABLE "Groupe" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Groupe_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Groupe_nom_idx" ON "Groupe"("nom");

-- Comptes : référente RSAI + rattachement au groupe pour les directeurs.
ALTER TABLE "User" ADD COLUMN "referente" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "groupeId" TEXT;
CREATE INDEX "User_groupeId_idx" ON "User"("groupeId");
ALTER TABLE "User" ADD CONSTRAINT "User_groupeId_fkey" FOREIGN KEY ("groupeId") REFERENCES "Groupe"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Crèches rattachées à un groupe territorial.
ALTER TABLE "Etablissement" ADD COLUMN "groupeId" TEXT;
CREATE INDEX "Etablissement_groupeId_idx" ON "Etablissement"("groupeId");
ALTER TABLE "Etablissement" ADD CONSTRAINT "Etablissement_groupeId_fkey" FOREIGN KEY ("groupeId") REFERENCES "Groupe"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Abonnement porté par le groupe (les crèches n'en ont plus d'individuel).
ALTER TABLE "Abonnement" ADD COLUMN "groupeId" TEXT;
CREATE INDEX "Abonnement_groupeId_idx" ON "Abonnement"("groupeId");
ALTER TABLE "Abonnement" ADD CONSTRAINT "Abonnement_groupeId_fkey" FOREIGN KEY ("groupeId") REFERENCES "Groupe"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Offres : abonnement classique, one-shot ou promotion avec engagement.
ALTER TABLE "Tarif" ADD COLUMN "categorie" TEXT NOT NULL DEFAULT 'abonnement';
ALTER TABLE "Tarif" ADD COLUMN "periodicite" TEXT NOT NULL DEFAULT 'mensuel';
ALTER TABLE "Tarif" ADD COLUMN "engagementMois" INTEGER;
ALTER TABLE "Tarif" ADD COLUMN "dureeMois" INTEGER;
ALTER TABLE "Tarif" ADD COLUMN "prixPromoMensuel" DOUBLE PRECISION;
ALTER TABLE "Tarif" ADD COLUMN "prixPromoAnnuel" DOUBLE PRECISION;
ALTER TABLE "Tarif" ADD COLUMN "dateDebutPromo" TIMESTAMP(3);
ALTER TABLE "Tarif" ADD COLUMN "dateFinPromo" TIMESTAMP(3);
ALTER TABLE "Tarif" ADD COLUMN "description" TEXT;

CREATE INDEX "Tarif_categorie_idx" ON "Tarif"("categorie");
