import { z } from 'zod';
import { environments, type Environment, type Staff } from './access';
import { database, RequestFailure, transaction } from './db';
import { projectId } from './events';
import type { ArrangementStatus, Offer, Partner, PartnerOffer } from './partner-terms';

export const arrangementStatus = z.enum(['active', 'paused', 'disabled']);
const name = z.string().trim().min(2).max(100);
const record = z.strictObject({ id: z.uuid(), version: z.number().int().positive().max(2_147_483_646) });
const geo = {
  countries: z.array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)).max(249).transform(countries => [...new Set(countries)].sort()),
  note: z.string().trim().max(500),
};
const money = z.string().regex(/^[1-9][0-9]{0,15}$/);
const terms = z.discriminatedUnion('model', [
  z.strictObject({ ...geo, model: z.literal('CPA'), currency: z.string().regex(/^[A-Z]{3}$/),
    rates: z.strictObject({ reg: money.optional(), ftd: money.optional(), rd: money.optional() })
      .refine(value => Boolean(value.reg || value.ftd || value.rd)) }),
  z.strictObject({ ...geo, model: z.literal('CPL'), currency: z.string().regex(/^[A-Z]{3}$/),
    rates: z.strictObject({ reg: money }) }),
  z.strictObject({ ...geo, model: z.literal('RevShare'), rate_bps: z.number().int().min(1).max(10_000) }),
]);

export const partnerInput = z.strictObject({ record: record.optional(), name, status: arrangementStatus,
  projects: z.array(projectId).min(1).max(250).transform(ids => [...new Set(ids)].sort()) });
export const offerInput = z.strictObject({ record: record.optional(), project_id: projectId, environment: z.enum(environments), name, status: arrangementStatus, terms });
export const partnerOfferInput = z.strictObject({ offer_id: z.uuid(), partner_id: z.uuid(),
  version: z.number().int().positive().max(2_147_483_646).optional(), enabled: z.boolean(), terms: terms.nullable() });

type CatalogFilters = { project: string | null; search: string; status: ArrangementStatus | null; page: number; id?: string };

export async function partnerPage(filters: CatalogFilters, allowed: string[] | null) {
  const { rows } = await database().query<Partner>(`SELECT p.id, p.name, p.status, p.version, array_agg(pp.project_id ORDER BY pp.project_id) AS projects
    FROM partners p JOIN partner_projects pp ON pp.partner_id = p.id AND pp.enabled
    WHERE ($1::text[] IS NULL OR pp.project_id = ANY($1)) AND ($2::uuid IS NULL OR p.id = $2)
      AND ($3::text IS NULL OR p.status = $3) AND strpos(lower(p.name), lower($4)) > 0
    GROUP BY p.id HAVING ($5::text IS NULL OR bool_or(pp.project_id = $5))
    ORDER BY lower(p.name), p.id LIMIT 51 OFFSET $6`, [allowed, filters.id ?? null, filters.status, filters.search, filters.project, (filters.page - 1) * 50]);
  return { rows: rows.slice(0, 50), next: rows.length > 50 };
}

export async function offerPage(filters: CatalogFilters & { environment: Environment }, allowed: string[] | null) {
  const { rows } = await database().query<Offer>(`SELECT id, project_id, environment, name, status, terms, version FROM offers
    WHERE environment = $1 AND ($2::text[] IS NULL OR project_id = ANY($2)) AND ($3::uuid IS NULL OR id = $3)
      AND ($4::text IS NULL OR status = $4) AND strpos(lower(name), lower($5)) > 0
      AND ($6::text IS NULL OR project_id = $6)
    ORDER BY lower(name), id LIMIT 51 OFFSET $7`, [filters.environment, allowed, filters.id ?? null, filters.status, filters.search, filters.project, (filters.page - 1) * 50]);
  return { rows: rows.slice(0, 50), next: rows.length > 50 };
}

export async function offerPartners(offer: Offer) {
  const { rows } = await database().query<PartnerOffer & { status: ArrangementStatus }>(`SELECT p.id AS partner_id, p.name, p.status,
    po.enabled, po.terms, po.version FROM partner_offers po
    JOIN partners p ON p.id = po.partner_id JOIN partner_projects pp USING (partner_id, project_id)
    WHERE po.offer_id = $1 AND po.project_id = $2 AND pp.enabled ORDER BY lower(p.name), p.id`, [offer.id, offer.project_id]);
  return rows;
}

export async function availableOfferPartners(offer: Offer) {
  const { rows } = await database().query<{ id: string; name: string }>(`SELECT p.id, p.name FROM partners p
    JOIN partner_projects pp ON pp.partner_id = p.id AND pp.enabled
    WHERE pp.project_id = $1 AND NOT EXISTS (SELECT 1 FROM partner_offers po WHERE po.offer_id = $2 AND po.partner_id = p.id)
    ORDER BY lower(p.name), p.id`, [offer.project_id, offer.id]);
  return rows;
}

export async function savePartner(data: z.infer<typeof partnerInput>, actor: Staff) {
  return transaction(async client => {
    const { record: saved, name, status, projects } = data;
    const { rows: [partner] } = saved
      ? await client.query<{ id: string }>(`UPDATE partners SET name = $3, status = $4, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING id`, [saved.id, saved.version, name, status])
      : await client.query<{ id: string }>('INSERT INTO partners (name, status) VALUES ($1, $2) RETURNING id', [name, status]);
    if (!partner) throw new RequestFailure('Партнёр изменился. Обновите страницу и повторите.', 409);
    const { rows: removed } = await client.query<{ project_id: string }>(`UPDATE partner_projects SET enabled = false
      WHERE partner_id = $1 AND enabled AND NOT (project_id = ANY($2::text[])) RETURNING project_id`, [partner.id, projects]);
    const removedProjects = removed.map(row => row.project_id);
    if (removedProjects.length) await client.query(`UPDATE partner_offers SET enabled = false, version = version + 1
      WHERE partner_id = $1 AND project_id = ANY($2::text[]) AND enabled`, [partner.id, removedProjects]);
    await client.query(`INSERT INTO partner_projects (partner_id, project_id)
      SELECT $1, project_id FROM unnest($2::text[]) AS ids(project_id)
      ON CONFLICT (partner_id, project_id) DO UPDATE SET enabled = true`, [partner.id, projects]);
    await client.query(`INSERT INTO control_audit (project_id, action, actor_id, details)
      SELECT project_id, $1, $2, $3::jsonb || jsonb_build_object('assigned', project_id = ANY($4::text[]))
      FROM unnest($5::text[]) AS ids(project_id)`,
    [saved ? 'partner.updated' : 'partner.created', actor.id, { actor: actor.name, name, status, partner_id: partner.id }, projects, [...projects, ...removedProjects]]);
    return partner;
  });
}

export async function saveOffer(data: z.infer<typeof offerInput>, actor: Staff) {
  return transaction(async client => {
    const { record: saved, project_id, environment, name, status, terms } = data;
    const { rows: [offer] } = saved
      ? await client.query<{ id: string }>(`UPDATE offers SET name = $5, status = $6, terms = $7, version = version + 1
        WHERE id = $1 AND version = $2 AND project_id = $3 AND environment = $4 RETURNING id`,
      [saved.id, saved.version, project_id, environment, name, status, terms])
      : await client.query<{ id: string }>(`INSERT INTO offers (project_id, environment, name, status, terms)
        VALUES ($1, $2, $3, $4, $5) RETURNING id`, [project_id, environment, name, status, terms]);
    if (!offer) throw new RequestFailure('Оффер изменился. Обновите страницу и повторите.', 409);
    await client.query('INSERT INTO control_audit (project_id, action, actor_id, details) VALUES ($1, $2, $3, $4)',
      [project_id, saved ? 'offer.updated' : 'offer.created', actor.id, { actor: actor.name, offer_id: offer.id, environment, name, status, terms }]);
    return offer;
  });
}

export async function savePartnerOffer(data: z.infer<typeof partnerOfferInput>, actor: Staff) {
  return transaction(async client => {
    const { offer_id, partner_id, version, enabled, terms } = data;
    const { rows: [offer] } = await client.query<{ project_id: string; environment: Environment; name: string }>(
      'SELECT project_id, environment, name FROM offers WHERE id = $1', [offer_id]);
    if (!offer) throw new RequestFailure('Оффер не найден.', 404);
    const { rows: [membership] } = await client.query<{ enabled: boolean }>(`SELECT enabled FROM partner_projects
      WHERE partner_id = $1 AND project_id = $2 FOR UPDATE`, [partner_id, offer.project_id]);
    if (!membership?.enabled) throw new RequestFailure('Сначала привяжите партнёра к проекту этого оффера.', 409);
    const result = version
      ? await client.query(`UPDATE partner_offers SET enabled = $3, terms = $4, version = version + 1
        WHERE offer_id = $1 AND partner_id = $2 AND version = $5`, [offer_id, partner_id, enabled, terms, version])
      : await client.query(`INSERT INTO partner_offers (offer_id, partner_id, project_id, enabled, terms)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (offer_id, partner_id) DO NOTHING`, [offer_id, partner_id, offer.project_id, enabled, terms]);
    if (!result.rowCount) throw new RequestFailure('Назначение изменилось. Обновите страницу и повторите.', 409);
    await client.query(`INSERT INTO control_audit (project_id, action, actor_id, details) VALUES ($1, 'offer.partner_saved', $2, $3)`,
      [offer.project_id, actor.id, { actor: actor.name, name: offer.name, environment: offer.environment, offer_id, partner_id, enabled, terms }]);
    return { ok: true };
  });
}
