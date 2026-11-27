// SOS : déclenchement tracé et fenêtre d'accès QR limitée (5 scans / 5 h).
import express from 'express';
import { prisma, ok, fail, ah, required, auth, roles, isAdmin, logSecu, notify, fullName } from '../lib/core.js';
import { assertEnfant } from '../lib/access.js';

const router = express.Router();

export const CONSENT_TYPE = 'acces_urgence_qr';
export const MAX_SCANS = 5;
export const DUREE_HEURES = 5;

const clientIp = (req) =>
  String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim() || 'inconnu';

function shapeSos(sos, enfant, declenchePar) {
  const scans = sos.scans ?? [];
  return {
    id: sos.id,
    enfantId: sos.enfantId,
    motif: sos.motif,
    statut: sos.statut,
    maxScans: sos.maxScans,
    dureeHeures: sos.dureeHeures,
    expiresAt: sos.expiresAt,
    closedAt: sos.closedAt,
    createdAt: sos.createdAt,
    scansUtilises: scans.length,
    scansRestants: Math.max(0, sos.maxScans - scans.length),
    qrToken: enfant?.urgenceToken ?? enfant?.codeLiaison ?? null,
    declenchePar: declenchePar ?? null,
    scans: scans.map((s) => ({
      id: s.id,
      ip: s.ip,
      device: s.device,
      userAgent: s.userAgent,
      latitude: s.latitude,
      longitude: s.longitude,
      scannedAt: s.scannedAt,
    })),
  };
}

// Déclenche un SOS. Le partage QR est ouvert uniquement si le parent a donné
// son consentement explicite « acces_urgence_qr » (RGPD, données de santé).
router.post('/sos', auth(), roles('parent', 'creche', 'rsai', 'medecin'), ah(async (req, res) => {
  required(req.body, ['enfantId']);
  const e = await assertEnfant(req.user, req.body.enfantId);
  const motif = String(req.body.motif ?? req.body.symptome ?? 'Urgence').slice(0, 500);

  let consentement = await prisma.consentement.findUnique({
    where: { enfantId_type: { enfantId: e.id, type: CONSENT_TYPE } },
  });
  // Un parent peut accorder son consentement au moment du SOS (case explicite).
  if (req.user.role === 'parent' && req.body.consentementPartage === true && consentement?.accorde !== true) {
    consentement = await prisma.consentement.upsert({
      where: { enfantId_type: { enfantId: e.id, type: CONSENT_TYPE } },
      update: { accorde: true, signeParId: req.user.id, signature: fullName(req.user), date: new Date() },
      create: { enfantId: e.id, type: CONSENT_TYPE, accorde: true, signeParId: req.user.id, signature: fullName(req.user) },
    });
    await logSecu(req, 'consentement_urgence_qr', { enfantId: e.id, motif: 'sos' });
  }

  const partageQr = consentement?.accorde === true;
  const now = new Date();

  // Une nouvelle alerte clôt la fenêtre précédente encore ouverte, y compris
  // une alerte restée « sans_partage » faute de consentement.
  await prisma.sosUrgence.updateMany({
    where: { enfantId: e.id, statut: { in: ['ouverte', 'sans_partage'] } },
    data: { statut: 'cloturee', closedAt: now },
  });

  const sos = await prisma.sosUrgence.create({
    data: {
      enfantId: e.id,
      declencheParId: req.user.id,
      motif,
      statut: partageQr ? 'ouverte' : 'sans_partage',
      maxScans: MAX_SCANS,
      dureeHeures: DUREE_HEURES,
      expiresAt: new Date(now.getTime() + DUREE_HEURES * 3600e3),
    },
    include: { scans: true },
  });

  // Historique de santé + notification des parents et de l'équipe.
  await prisma.alerteSymptome.create({
    data: {
      enfantId: e.id,
      etablissementId: e.etablissementId,
      symptome: motif,
      gravite: 'eleve',
      auteurId: req.user.id,
    },
  }).catch(() => {});
  const [liaisons, staff] = await Promise.all([
    prisma.liaison.findMany({ where: { enfantId: e.id }, select: { userId: true } }),
    e.etablissementId
      ? prisma.user.findMany({ where: { etablissementId: e.etablissementId, role: 'creche' }, select: { id: true } })
      : Promise.resolve([]),
  ]);
  await notify(
    [...new Set([...liaisons.map((l) => l.userId), ...staff.map((s) => s.id)])].filter((id) => id !== req.user.id),
    `SOS — ${e.prenom}`,
    motif,
    `/enfants/${e.id}`,
    'alerte',
  );
  await logSecu(req, 'sos_declenche', { enfantId: e.id, motif, autorise: true });

  ok(res, {
    sos: shapeSos(sos, e),
    enfant: { id: e.id, prenom: e.prenom, nom: e.nom },
    qrPartage: partageQr,
    consentementRequis: !partageQr,
    qrToken: e.urgenceToken ?? e.codeLiaison ?? null,
  }, 201);
}));

// Historique tracé des SOS et de chaque scan (parents concernés, crèche, admin).
router.get('/enfants/:enfantId/sos', auth(), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  const list = await prisma.sosUrgence.findMany({
    where: { enfantId: e.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: { scans: { orderBy: { scannedAt: 'desc' } } },
  });
  const users = await prisma.user.findMany({
    where: { id: { in: list.map((s) => s.declencheParId).filter(Boolean) } },
    select: { id: true, prenom: true, nom: true, role: true },
  });
  ok(res, list.map((s) => shapeSos(s, e, users.find((u) => u.id === s.declencheParId) ?? null)));
}));

// Clôture manuelle de la fenêtre (parent, crèche, admin) : le QR redevient
// un simple QR d'urgence public, sans quota SOS.
router.post('/sos/:sosId/cloturer', auth(), roles('parent', 'creche'), ah(async (req, res) => {
  const sos = await prisma.sosUrgence.findUnique({ where: { id: req.params.sosId } });
  if (!sos) fail(404, 'Fenêtre SOS introuvable');
  await assertEnfant(req.user, sos.enfantId);
  if (sos.statut === 'ouverte') {
    await prisma.sosUrgence.update({ where: { id: sos.id }, data: { statut: 'cloturee', closedAt: new Date() } });
    await logSecu(req, 'sos_cloture', { enfantId: sos.enfantId, motif: 'manuelle' });
  }
  ok(res, { id: sos.id, statut: 'cloturee' });
}));

/**
 * Outils de test (administration / développeur) : simuler le temps sans attendre
 * cinq heures. `heuresRestantes` place l'échéance dans le futur, 0 expire la fenêtre.
 * `scansUtilises` permet de préremplir le quota. Ces routes ne sont jamais
 * accessibles aux parents, crèches, RSAI ou médecins.
 */
const simulationAutorisee = () => process.env.NODE_ENV !== 'production' || process.env.SOS_SIMULATION_ENABLED === 'true';

router.post('/sos/:sosId/simuler', auth(), roles('admin'), ah(async (req, res) => {
  if (!isAdmin(req.user)) fail(403, 'Réservé à l’administration et aux développeurs');
  if (!simulationAutorisee()) fail(403, 'Simulation SOS désactivée en production');
  const sos = await prisma.sosUrgence.findUnique({ where: { id: req.params.sosId }, include: { scans: true, enfant: true } });
  if (!sos) fail(404, 'Fenêtre SOS introuvable');
  const now = new Date();
  const body = req.body ?? {};
  const data = {};
  if (body.heuresRestantes !== undefined) {
    const h = Number(body.heuresRestantes);
    if (!Number.isFinite(h) || h < 0 || h > DUREE_HEURES) fail(400, `heuresRestantes doit être comprise entre 0 et ${DUREE_HEURES}`);
    data.expiresAt = new Date(now.getTime() + h * 3600e3);
    data.statut = h <= 0 ? 'expiree' : (sos.statut === 'sans_partage' ? 'sans_partage' : 'ouverte');
    data.closedAt = h <= 0 ? now : null;
  }
  if (body.expirer === true) {
    data.expiresAt = new Date(now.getTime() - 1000);
    data.statut = 'expiree';
    data.closedAt = now;
  }
  if (Object.keys(data).length) await prisma.sosUrgence.update({ where: { id: sos.id }, data });

  if (body.scansUtilises !== undefined) {
    const n = Math.max(0, Math.min(sos.maxScans, Number(body.scansUtilises) || 0));
    const existants = sos.scans.length;
    // Ne jamais effacer les traces réelles : on complète seulement le quota.
    if (n < existants) fail(400, `La simulation ne peut pas supprimer les ${existants} scans déjà tracés. Choisissez une valeur ≥ ${existants}.`);
    const manquants = Math.max(0, n - existants);
    for (let i = 0; i < manquants; i += 1) {
      await prisma.sosUrgenceScan.create({
        data: { sosId: sos.id, enfantId: sos.enfantId, ip: 'simulation', device: `Simulation ${existants + i + 1}`, userAgent: 'Administration KidsMed', scannedAt: new Date(now.getTime() - (manquants - i) * 60_000) },
      });
    }
  }

  const fresh = await prisma.sosUrgence.findUnique({ where: { id: sos.id }, include: { scans: true, enfant: true } });
  await logSecu(req, 'sos_simulation', { enfantId: sos.enfantId, motif: JSON.stringify(body) });
  ok(res, shapeSos(fresh, fresh.enfant));
}));

router.post('/sos/:sosId/simuler-expiration', auth(), roles('admin'), ah(async (req, res) => {
  if (!isAdmin(req.user)) fail(403, 'Réservé à l’administration et aux développeurs');
  if (!simulationAutorisee()) fail(403, 'Simulation SOS désactivée en production');
  const sos = await prisma.sosUrgence.findUnique({ where: { id: req.params.sosId }, include: { enfant: true } });
  if (!sos) fail(404, 'Fenêtre SOS introuvable');
  const now = new Date();
  await prisma.sosUrgence.update({ where: { id: sos.id }, data: { statut: 'expiree', expiresAt: new Date(now.getTime() - 1000), closedAt: now } });
  await logSecu(req, 'sos_simulation', { enfantId: sos.enfantId, motif: 'expiration_simulee' });
  const fresh = await prisma.sosUrgence.findUnique({ where: { id: sos.id }, include: { scans: true, enfant: true } });
  ok(res, shapeSos(fresh, fresh.enfant));
}));

export default router;
