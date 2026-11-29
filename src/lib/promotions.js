// Promotions commerciales : globales ou ciblées.
//
// Une promotion globale s'applique à tous les packs et à tous les comptes.
// Une promotion ciblée s'applique à un rôle, un compte précis, une crèche ou
// un groupe territorial. La remise la plus avantageuse est retenue.
import { prisma } from "./core.js";

/** Promotion en cours de validité (dates et indicateur actif). */
export function promotionActive(promotion, now = new Date()) {
  if (!promotion?.actif) return false;
  if (promotion.dateDebut && new Date(promotion.dateDebut) > now) return false;
  if (promotion.dateFin && new Date(promotion.dateFin) < now) return false;
  return true;
}

export async function promotionsActives(now = new Date()) {
  const rows = await prisma.promotion.findMany({ where: { actif: true }, orderBy: { createdAt: "desc" } });
  return rows.filter((p) => promotionActive(p, now));
}

/** Crèches et groupes auxquels le compte est rattaché. */
export async function contexteCiblage(user) {
  const etablissementIds = [];
  const groupeIds = [];
  if (user.etablissementId) {
    etablissementIds.push(user.etablissementId);
    const etab = await prisma.etablissement.findUnique({
      where: { id: user.etablissementId },
      select: { groupeId: true },
    });
    if (etab?.groupeId) groupeIds.push(etab.groupeId);
  }
  if (user.groupeId) groupeIds.push(user.groupeId);
  if (user.role === "directeur" && user.groupeId) {
    const crèches = await prisma.etablissement.findMany({
      where: { groupeId: user.groupeId },
      select: { id: true },
    });
    etablissementIds.push(...crèches.map((e) => e.id));
  }
  return { etablissementIds: [...new Set(etablissementIds)], groupeIds: [...new Set(groupeIds)] };
}

export function promotionCorrespond(promotion, user, contexte) {
  // Une promotion globale s'applique à tout le monde, sans condition.
  if (promotion.type !== "ciblee") return true;
  if (promotion.roleCible && promotion.roleCible !== "tous" && promotion.roleCible !== user.role) return false;
  if (promotion.userId && promotion.userId !== user.id) return false;
  if (promotion.etablissementId && !contexte.etablissementIds.includes(promotion.etablissementId)) return false;
  if (promotion.groupeId && !contexte.groupeIds.includes(promotion.groupeId)) return false;
  return true;
}

/** Meilleure promotion applicable au compte, ou null. */
export async function promotionPour(user, now = new Date()) {
  const contexte = await contexteCiblage(user);
  const rows = await promotionsActives(now);
  return (
    rows
      .filter((p) => promotionCorrespond(p, user, contexte))
      .sort((a, b) => b.pourcentage - a.pourcentage)[0] ?? null
  );
}

/** Applique un pourcentage de réduction à un prix, arrondi au centime. */
export function appliquerPromotion(prix, promotion) {
  const valeur = Number(prix) || 0;
  if (!promotion?.pourcentage) return valeur;
  const pourcentage = Math.min(100, Math.max(0, Number(promotion.pourcentage)));
  return Math.max(0, Math.round(valeur * (100 - pourcentage)) / 100);
}

/** Promotion publique renvoyée par l'API (sans données techniques). */
export const promotionPublique = (p) =>
  p
    ? {
        id: p.id,
        nom: p.nom,
        description: p.description ?? null,
        type: p.type,
        pourcentage: p.pourcentage,
        code: p.code ?? null,
        dateFin: p.dateFin ?? null,
      }
    : null;
