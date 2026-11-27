// Référentiel vaccinal : socle national (administration) + exigences propres à une crèche.
import express from 'express';
import { prisma, ok, fail, ah, required, auth, roles, isAdmin, logSecu } from '../lib/core.js';
import { assertEnfant, assertEtab } from '../lib/access.js';
import { ensureDefaultVaccins, mergeVaccins, vaccinStatut } from '../lib/vaccins-reference.js';

const router = express.Router();
const NIVEAUX = new Set(['obligatoire', 'recommande']);

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

function shape(v) {
  return { ...v, _id: v.id, portee: v.etablissementId ? 'creche' : 'nationale' };
}

function sanitize(body = {}) {
  const nom = String(body.nom ?? '').trim().slice(0, 120);
  const niveau = String(body.niveau ?? 'obligatoire').trim().toLowerCase();
  if (!nom) fail(400, 'Le nom du vaccin est requis');
  if (!NIVEAUX.has(niveau)) fail(400, 'Niveau invalide : obligatoire ou recommande');
  const doses = body.dosesAttendues == null || body.dosesAttendues === '' ? 1 : Number(body.dosesAttendues);
  if (!Number.isInteger(doses) || doses < 1 || doses > 10) fail(400, 'Nombre de doses attendues invalide (1 à 10)');
  const ageMois = body.ageMois == null || body.ageMois === '' ? null : Number(body.ageMois);
  if (ageMois != null && (!Number.isInteger(ageMois) || ageMois < 0 || ageMois > 216)) fail(400, 'Âge recommandé invalide (0 à 216 mois)');
  return {
    nom,
    niveau,
    description: body.description ? String(body.description).trim().slice(0, 1000) : null,
    ageMois,
    dosesAttendues: doses,
  };
}

async function ensureUnique(nom, niveau, etablissementId, exceptId = null) {
  const rows = await prisma.vaccinReference.findMany({
    where: { niveau, etablissementId: etablissementId ?? null, actif: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true, nom: true },
  });
  if (rows.some((r) => norm(r.nom) === norm(nom))) fail(409, 'Ce vaccin existe déjà pour ce périmètre');
}

async function scopeFor(req, res) {
  // Une crèche ne voit et ne gère que son établissement ; l'administration voit le socle national.
  if (req.user.role === 'creche') {
    if (!req.user.etablissementId) fail(400, "Votre compte n'est rattaché à aucun établissement");
    return req.user.etablissementId;
  }
  return null;
}

/** Liste le socle national + les exigences de la crèche demandée. */
router.get('/vaccins-reference', auth(), ah(async (req, res) => {
  const etabId = req.user.role === 'creche'
    ? req.user.etablissementId
    : (req.query.etablissementId ? String(req.query.etablissementId) : null);
  if (etabId) await assertEtab(req.user, etabId);
  const rows = await prisma.vaccinReference.findMany({
    where: { actif: true, OR: [{ etablissementId: null }, ...(etabId ? [{ etablissementId: etabId }] : [])] },
    orderBy: [{ niveau: 'asc' }, { ageMois: 'asc' }, { nom: 'asc' }],
  });
  ok(res, mergeVaccins(rows).map(shape));
}));

router.get('/vaccins-reference/etablissement/:etablissementId', auth(), ah(async (req, res) => {
  await assertEtab(req.user, req.params.etablissementId);
  const rows = await prisma.vaccinReference.findMany({
    where: { actif: true, OR: [{ etablissementId: null }, { etablissementId: req.params.etablissementId }] },
    orderBy: [{ niveau: 'asc' }, { ageMois: 'asc' }, { nom: 'asc' }],
  });
  ok(res, mergeVaccins(rows).map(shape));
}));

/** Exigences applicables à un enfant + statut réel de son carnet vaccinal. */
router.get('/vaccins-reference/enfant/:enfantId', auth(), ah(async (req, res) => {
  const e = await assertEnfant(req.user, req.params.enfantId);
  const etabId = e.etablissementId ?? null;
  const [references, injections] = await Promise.all([
    prisma.vaccinReference.findMany({
      where: { actif: true, OR: [{ etablissementId: null }, ...(etabId ? [{ etablissementId: etabId }] : [])] },
      orderBy: [{ niveau: 'asc' }, { ageMois: 'asc' }, { nom: 'asc' }],
    }),
    prisma.vaccin.findMany({ where: { enfantId: e.id }, orderBy: { date: 'asc' } }),
  ]);
  const lignes = mergeVaccins(references).map((r) => ({ ...shape(r), ...vaccinStatut(r, injections) }));
  const obligatoires = lignes.filter((l) => l.niveau === 'obligatoire');
  const recommandes = lignes.filter((l) => l.niveau === 'recommande');
  ok(res, {
    references: lignes,
    injections,
    bilan: {
      obligatoiresTotal: obligatoires.length,
      obligatoiresAJour: obligatoires.filter((l) => l.aJour).length,
      obligatoiresManquants: obligatoires.filter((l) => !l.aJour).length,
      recommandesTotal: recommandes.length,
      recommandesFaits: recommandes.filter((l) => l.aJour).length,
      aJour: obligatoires.length > 0 && obligatoires.every((l) => l.aJour),
    },
  });
}));

router.post('/vaccins-reference', auth(), roles('creche'), ah(async (req, res) => {
  const data = sanitize(req.body);
  let etablissementId = null;
  if (req.user.role === 'creche') etablissementId = req.user.etablissementId;
  else if (req.body.etablissementId) {
    etablissementId = String(req.body.etablissementId);
    const etab = await prisma.etablissement.findUnique({ where: { id: etablissementId }, select: { id: true } });
    if (!etab) fail(404, 'Établissement introuvable');
  }
  await ensureUnique(data.nom, data.niveau, etablissementId);
  const row = await prisma.vaccinReference.create({ data: { ...data, etablissementId, createdById: req.user.id } });
  await logSecu(req, 'vaccin_reference_cree', { enfantId: null, motif: `${data.niveau}:${data.nom}` });
  ok(res, shape(row), 201);
}));

router.put('/vaccins-reference/:id', auth(), roles('creche'), ah(async (req, res) => {
  const current = await prisma.vaccinReference.findUnique({ where: { id: req.params.id } });
  if (!current) fail(404, 'Vaccin de référence introuvable');
  if (current.etablissementId) {
    // Une crèche ne peut modifier que ses propres ajouts.
    if (req.user.role === 'creche' && current.etablissementId !== req.user.etablissementId) {
      fail(403, 'Ce vaccin appartient à une autre crèche');
    }
  } else if (req.user.role === 'creche') {
    fail(403, 'Seule l’administration peut modifier le socle national');
  }
  const data = sanitize({ ...current, ...req.body });
  await ensureUnique(data.nom, data.niveau, current.etablissementId, current.id);
  const row = await prisma.vaccinReference.update({ where: { id: current.id }, data });
  await logSecu(req, 'vaccin_reference_modifie', { motif: `${data.niveau}:${data.nom}` });
  ok(res, shape(row));
}));

router.delete('/vaccins-reference/:id', auth(), roles('creche'), ah(async (req, res) => {
  const current = await prisma.vaccinReference.findUnique({ where: { id: req.params.id } });
  if (!current) fail(404, 'Vaccin de référence introuvable');
  if (current.etablissementId) {
    if (req.user.role === 'creche' && current.etablissementId !== req.user.etablissementId) {
      fail(403, 'Ce vaccin appartient à une autre crèche');
    }
  } else if (req.user.role === 'creche') {
    fail(403, 'Seule l’administration peut modifier le socle national');
  }
  await prisma.vaccinReference.update({ where: { id: current.id }, data: { actif: false } });
  await logSecu(req, 'vaccin_reference_desactive', { motif: `${current.niveau}:${current.nom}` });
  ok(res, { supprime: true, id: current.id });
}));

/** Réinstalle le socle national (dev / admin, utile après une remise à zéro). */
router.post('/vaccins-reference/initialiser', auth(), ah(async (req, res) => {
  if (!isAdmin(req.user)) fail(403, 'Réservé à l’administration');
  await ensureDefaultVaccins(prisma);
  ok(res, { initialise: true });
}));

export default router;
