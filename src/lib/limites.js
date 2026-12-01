// Quotas et verrouillage liés à l'abonnement.
//
// Règles métier :
// - sans abonnement (ou après résiliation), un compte peut tester la plateforme
//   avec 1 enfant et 1 crèche ;
// - une formule active applique ses plafonds (`maxEnfants`,
//   `maxEtablissements`) ; un plafond vide signifie « illimité » ;
// - si l'abonnement est résilié, seul le premier dossier créé reste visible :
//   les suivants sont bloqués jusqu'à la reprise de l'abonnement.
import { prisma, isAdmin, fail } from "./core.js";

export const STATUTS_ACTIFS = ["actif", "essai"];

/** Rôles soumis aux quotas enfants / crèches. */
export const ROLES_SOUMIS = ["creche", "parent", "directeur"];

/**
 * Portée de l'abonnement : le groupe territorial lorsqu'il existe, sinon
 * l'établissement pour une crèche, sinon le compte.
 */
export async function porteeAbonnement(user) {
  if (user.role === "directeur" && user.groupeId) return { groupeId: user.groupeId };
  if (user.etablissementId) {
    const etab = await prisma.etablissement.findUnique({
      where: { id: user.etablissementId },
      select: { groupeId: true },
    });
    if (etab?.groupeId) return { groupeId: etab.groupeId };
    return { etablissementId: user.etablissementId };
  }
  if (user.groupeId) return { groupeId: user.groupeId };
  return { userId: user.id };
}

/** Abonnement courant et sa portée, avec la compatibilité « abonnement individuel historique ». */
export async function abonnementCourant(user) {
  const portee = await porteeAbonnement(user);
  let abonnement = await prisma.abonnement.findFirst({ where: portee, orderBy: { createdAt: "desc" } });
  if (!abonnement && user.etablissementId && portee.groupeId) {
    abonnement = await prisma.abonnement.findFirst({
      where: { etablissementId: user.etablissementId },
      orderBy: { createdAt: "desc" },
    });
  }
  return { portee, abonnement };
}

export async function abonnementInactif(user) {
  if (!ROLES_SOUMIS.includes(user.role)) return false;
  // L'accès d'un parent aux dossiers de ses enfants est inclus (la crèche paie
  // l'abonnement). L'absence de formule parent ne doit donc jamais masquer un
  // enfant déjà rattaché ni empêcher d'en déclarer un second.
  if (user.role === "parent") return false;
  const { abonnement } = await abonnementCourant(user);
  return !abonnement || !STATUTS_ACTIFS.includes(abonnement.statut);
}

/** Tarif correspondant au nom du plan souscrit (comparaison insensible à la casse). */
export async function tarifPourPlan(plan, role = null) {
  if (!plan) return null;
  const nom = String(plan).trim();
  return prisma.tarif.findFirst({
    where: {
      AND: [
        {
          OR: [
            { nom: { equals: nom, mode: "insensitive" } },
            // Les plans historiques sont parfois enregistrés « premium » alors que
            // le forfait s'appelle « Crèche Premium ».
            { nom: { contains: nom, mode: "insensitive" } },
          ],
        },
        ...(role ? [{ OR: [{ roleCible: role }, { roleCible: "tous" }] }] : []),
      ],
    },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Limites effectives du compte.
 * `null` = illimité. `actif` indique si l'abonnement autorise les quotas payants.
 */
export async function limitesUtilisateur(user) {
  if (isAdmin(user) || !ROLES_SOUMIS.includes(user.role)) {
    return { enfantsMax: null, etablissementsMax: null, engagementMinMois: null, actif: true, statut: "sans_objet", plan: null, abonnementId: null, blocage: false, illimite: true };
  }
  const { abonnement } = await abonnementCourant(user);
  const actif = !!abonnement && STATUTS_ACTIFS.includes(abonnement.statut);
  if (!actif) {
    // Espace parent inclus : sans formule parent, le compte reste actif et sans
    // plafond. Une formule parent explicitement souscrite applique son quota.
    if (user.role === "parent") {
      return {
        enfantsMax: null,
        etablissementsMax: null,
        engagementMinMois: null,
        actif: true,
        statut: "inclus_parent",
        plan: null,
        abonnementId: null,
        blocage: false,
        illimite: true,
      };
    }
    return {
      enfantsMax: 1,
      etablissementsMax: 1,
      engagementMinMois: null,
      actif: false,
      statut: abonnement?.statut ?? "sans_abonnement",
      plan: abonnement?.plan ?? null,
      abonnementId: abonnement?.id ?? null,
      blocage: true,
      illimite: false,
    };
  }
  const tarif = await tarifPourPlan(abonnement.plan, user.role);
  // 0 ou une valeur absente = pas de plafond (compatibilité avec les formules existantes).
  const plafond = (v) => (Number.isFinite(v) && v > 0 ? v : null);
  return {
    enfantsMax: plafond(tarif?.maxEnfants),
    etablissementsMax: plafond(tarif?.maxEtablissements),
    engagementMinMois: tarif?.engagementMinMois ?? tarif?.engagementMois ?? null,
    actif: true,
    statut: abonnement.statut,
    plan: abonnement.plan,
    abonnementId: abonnement.id,
    blocage: false,
    illimite: false,
  };
}

/** Enfants et crèches du périmètre du compte, du plus ancien au plus récent. */
export async function ressourcesUtilisateur(user) {
  const limites = await limitesUtilisateur(user);
  let enfants = [];
  let etablissements = [];

  if (user.role === "parent") {
    const liaisons = await prisma.liaison.findMany({
      where: { userId: user.id, role: "parent" },
      select: { enfantId: true },
    });
    enfants = await prisma.enfant.findMany({
      where: { id: { in: liaisons.map((x) => x.enfantId) } },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
  } else if (user.role === "creche") {
    enfants = await prisma.enfant.findMany({
      where: { etablissementId: user.etablissementId ?? "__aucun__" },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
    etablissements = user.etablissementId
      ? await prisma.etablissement.findMany({ where: { id: user.etablissementId }, select: { id: true, createdAt: true } })
      : [];
  } else if (user.role === "directeur") {
    etablissements = await prisma.etablissement.findMany({
      where: { groupeId: user.groupeId ?? "__aucun__" },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
    const etabIds = etablissements.map((e) => e.id);
    enfants = await prisma.enfant.findMany({
      where: { etablissementId: { in: etabIds } },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
  }

  const verrou = !limites.actif;
  return {
    limites,
    enfants: enfants.map((e) => e.id),
    etablissements: etablissements.map((e) => e.id),
    enfantsVisibles: verrou ? enfants.slice(0, 1).map((e) => e.id) : enfants.map((e) => e.id),
    etablissementsVisibles: verrou ? etablissements.slice(0, 1).map((e) => e.id) : etablissements.map((e) => e.id),
    verrou,
  };
}

/** Premier enfant visible, pour les contrôles d'accès directs (URL, API). */
export async function premierEnfantId(user) {
  const { enfantsVisibles } = await ressourcesUtilisateur(user);
  return enfantsVisibles[0] ?? null;
}

/** Le dossier demandé est-il autorisé malgré un abonnement résilié ? */
export async function enfantAutoriseParAbonnement(user, enfantId) {
  if (!ROLES_SOUMIS.includes(user.role)) return true;
  // Un parent garde toujours l'accès aux dossiers de ses enfants rattachés.
  if (user.role === "parent") return true;
  if (!(await abonnementInactif(user))) return true;
  return (await premierEnfantId(user)) === enfantId;
}

function messageLimite(limites, type) {
  const plafond = type === "enfant" ? limites.enfantsMax : limites.etablissementsMax;
  if (limites.actif) {
    return `Votre formule « ${limites.plan} » est limitée à ${plafond} ${type}(s). Passez à une formule ou à un pack supérieur pour en ajouter.`;
  }
  return `Sans abonnement actif, vous pouvez tester Kids'Med avec ${plafond} ${type}. Abonnez-vous pour en ajouter davantage.`;
}

/** Bloque la création d'un enfant au-delà du quota. */
export async function assertPeutAjouterEnfant(user) {
  if (isAdmin(user) || !["creche", "parent"].includes(user.role)) return;
  const ressources = await ressourcesUtilisateur(user);
  const { limites } = ressources;
  if (limites.enfantsMax != null && ressources.enfants.length >= limites.enfantsMax) {
    fail(409, messageLimite(limites, "enfant"), {
      code: "LIMITE_ENFANTS",
      limite: limites.enfantsMax,
      utilises: ressources.enfants.length,
      abonnementRequis: !limites.actif,
    });
  }
}

/** Bloque la création d'une crèche au-delà du quota du pack. */
export async function assertPeutAjouterEtablissement(user) {
  if (isAdmin(user) || user.role !== "directeur") return;
  const ressources = await ressourcesUtilisateur(user);
  const { limites } = ressources;
  if (limites.etablissementsMax != null && ressources.etablissements.length >= limites.etablissementsMax) {
    fail(409, messageLimite(limites, "crèche"), {
      code: "LIMITE_ETABLISSEMENTS",
      limite: limites.etablissementsMax,
      utilises: ressources.etablissements.length,
      abonnementRequis: !limites.actif,
    });
  }
}
