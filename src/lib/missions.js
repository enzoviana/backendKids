import { prisma } from "./core.js";

/**
 * Une mission est « effectuée et terminée » lorsque l'affectation a commencé et
 * que sa date de fin est passée (ou que l'administration l'a marquée terminée).
 * Une affectation révoquée avant exécution ne compte pas.
 */
export function whereMissionTerminee(rsaiId, etablissementId, now = new Date()) {
  return {
    rsaiId,
    etablissementId,
    statut: { not: "revoquee" },
    dateDebut: { lte: now },
    OR: [
      { statut: "terminee" },
      { dateFin: { not: null, lte: now } },
    ],
  };
}

export async function missionTerminee(rsaiId, etablissementId) {
  if (!rsaiId || !etablissementId) return null;
  return prisma.affectation.findFirst({
    where: whereMissionTerminee(rsaiId, etablissementId),
    orderBy: { dateFin: "desc" },
  });
}

export async function missionsTermineesCount(rsaiId, etablissementId) {
  return prisma.affectation.count({ where: whereMissionTerminee(rsaiId, etablissementId) });
}

/** Nombre total de missions terminées d'une RSAI (toutes crèches). */
export async function missionsTermineesRsai(rsaiId) {
  return prisma.affectation.count({
    where: {
      rsaiId,
      statut: { not: "revoquee" },
      dateDebut: { lte: new Date() },
      OR: [{ statut: "terminee" }, { dateFin: { not: null, lte: new Date() } }],
    },
  });
}

export const missionTermineeLabel = "Une mission effectuée et terminée est requise avant de publier un avis.";
