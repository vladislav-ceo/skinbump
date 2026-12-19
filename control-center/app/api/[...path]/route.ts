import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';
import { accessibleProjects, controlOrigin, currentStaff, digest, environments, issueSecret, openSession, projectRole, requireKey, requireOrigin, requireOwner,
  scopes, sessionCookie, sessionLifetime, type Staff } from '../../../lib/access';
import { contactProduct } from '../../../lib/connectors';
import { database, RequestFailure, transaction } from '../../../lib/db';
import { acceptEvent, eventInput, projectId } from '../../../lib/events';
import { filtersFrom, report } from '../../../lib/reports';
import { availableMethods, paymentKinds } from '../../../lib/payments';
import { attributionModels, conversionCodes, conversionPage, updateRule } from '../../../lib/conversions';
import { postbackTargets } from '../../../lib/postback-targets.mjs';
import { financeCsv, reconciliationCsv, financeFilters, financeKinds, depositTotals, depositPage, spendTotals, spendPage, reconcile, financeCohorts, type FinanceFilters,
  type FinanceKind } from '../../../lib/finance';
import { expenseInput, importInput, readExpenseCsv, reverseExpense, reversalInput, saveExpenses } from '../../../lib/expenses';
import { offerInput, partnerInput, partnerOfferInput, saveOffer, savePartner, savePartnerOffer } from '../../../lib/partners';

export const runtime = 'nodejs';
type Context = { params: Promise<{ path: string[] }> };
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });

const name = z.string().trim().min(2).max(100);
const webUrl = z.url({ protocol: /^https?$/ }).refine(raw => {
  const url = new URL(raw);
  return !url.username && !url.password;
});
const newProject = z.strictObject({ id: projectId, name, game: name, offer_url: webUrl.nullable(), operations_url: webUrl.nullable() });
const newKey = z.strictObject({ project_id: projectId, environment: z.enum(environments), scope: z.enum(scopes), name });
const newMethod = z.strictObject({ id: projectId, name, kind: z.enum(paymentKinds) });
const assignment = z.strictObject({ project_id: projectId, environment: z.enum(environments), method_id: projectId, enabled: z.boolean(),
  priority: z.number().int().min(0).max(999) });
const staffAccess = z.strictObject({ staff_id: z.uuid(), project_id: projectId, role: z.enum(['viewer', 'operator', 'remove']) });
const conversionRule = z.strictObject({ project_id: projectId, environment: z.enum(environments), code: z.enum(conversionCodes),
  attribution_model: z.enum(attributionModels), enabled: z.boolean() });
const newPostback = z.strictObject({ project_id: projectId, environment: z.enum(environments), name, target: projectId,
  code: z.enum(conversionCodes), source: z.string().trim().max(256), include_amount: z.boolean() });

function handle(error: unknown) {
  if (error instanceof RequestFailure) return json({ error: error.message }, error.status);
  if (error instanceof ZodError || error instanceof SyntaxError) return json({ error: 'Проверьте формат запроса.', fields: error instanceof ZodError
    ? error.issues.map(issue => issue.path.join('.')) : [] }, 400);
  if (typeof error === 'object' && error && 'code' in error) {
    if (error.code === '23505') return json({ error: 'Запись с таким ID уже существует.' }, 409);
    if (error.code === '23503') return json({ error: 'Проект не найден.' }, 404);
  }
  console.error(error);
  return json({ error: 'Панель временно недоступна.' }, 500);
}

async function readBody(request: NextRequest, limit = 32768) {
  if (Number(request.headers.get('content-length')) > limit) throw new RequestFailure('Запрос слишком большой.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new RequestFailure('Требуется тело запроса.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new RequestFailure('Запрос слишком большой.', 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

async function input(request: NextRequest, limit?: number) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new RequestFailure('Ожидается JSON.', 415);
  return JSON.parse(await readBody(request, limit));
}

async function staff() {
  const connected = await currentStaff();
  if (!connected) throw new RequestFailure('Войдите в панель.', 401);
  return connected;
}

async function allowProject(actor: Staff, project: string, write = false) {
  const valid = projectId.parse(project);
  const role = await projectRole(actor, valid);
  if (!role || (write && role !== 'operator')) throw new RequestFailure('Недостаточно прав для этого проекта.', 403);
  if (!(await database().query('SELECT 1 FROM projects WHERE id = $1', [project])).rowCount) throw new RequestFailure('Проект не найден.', 404);
}

function sameScope(request: NextRequest, key: { project_id: string; environment: string }) {
  const params = request.nextUrl.searchParams;
  if ((params.has('project') && params.get('project') !== key.project_id)
    || (params.has('environment') && params.get('environment') !== key.environment)) {
    throw new RequestFailure('Ключ относится к другому проекту или среде.', 403);
  }
  return params;
}

const operationRoute = (path: string[]) => path[0] === 'staff' && path[1] === 'projects' && path[3] === 'ops';
const assetRoute = (path: string[]) => path[0] === 'staff' && path[1] === 'projects' && path[3] === 'assets';
const operationPath = '/api/control/v1/admin';

async function productPayload(response: Response) {
  try { return await response.json(); }
  catch { throw new RequestFailure('Сервер проекта вернул некорректный ответ.', 502); }
}

async function productRead(request: NextRequest, path: string[]) {
  await allowProject(await staff(), path[2]);
  const suffix = path.slice(4).join('/');
  if (assetRoute(path)) {
    if (!/^(art\/rust-catalog\.png|brand\/skinbump-coin\.png|brand\/icons\/(ui|game)\/[a-z0-9-]+\.png)$/.test(suffix)) {
      throw new RequestFailure('Файл не найден.', 404);
    }
    const response = await contactProduct(path[2], `/${suffix}`);
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') throw new RequestFailure('Файл не найден.', 404);
    return new NextResponse(response.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300' } });
  }
  if (suffix && suffix !== 'notifications' && !/^(players|ftd|rounds)\/[a-f0-9-]{36}$/i.test(suffix)) {
    throw new RequestFailure('Раздел проекта не найден.', 404);
  }
  const response = await contactProduct(path[2], operationPath + (suffix ? `/${suffix}` : '') + request.nextUrl.search);
  return json(await productPayload(response), response.status);
}

async function financeOutput(kind: FinanceKind, filters: FinanceFilters, allowed: string[] | null, params: URLSearchParams, csv: boolean) {
  const page = csv ? 1 : z.coerce.number().int().min(1).max(1000).parse(params.get('page') ?? 1);
  const totals = kind === 'deposits' ? depositTotals(filters, allowed) : spendTotals(filters, allowed);
  if (csv) return new NextResponse(financeCsv(await totals, kind), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="finance-${kind}.csv"`, 'Cache-Control': 'private, no-store' },
  });
  const entries = kind === 'deposits' ? depositPage(filters, allowed, page) : spendPage(filters, allowed, page);
  const [summary, results] = await Promise.all([totals, entries]);
  return json({ filters, totals: summary, page, ...results });
}

export async function GET(request: NextRequest, context: Context) {
  try {
    const { path } = await context.params;
    if (operationRoute(path) || assetRoute(path)) return await productRead(request, path);
    if (path.length === 3 && path[0] === 'v1' && path[1] === 'finance') {
      const key = await requireKey(request, 'finance');
      const params = sameScope(request, key);
      if (path[2] === 'cohorts') return json({ entries: await financeCohorts(financeFilters(params, key.project_id, key.environment), [key.project_id]) });
      const kind = z.enum(financeKinds).parse(path[2]);
      return await financeOutput(kind, financeFilters(params, key.project_id, key.environment), [key.project_id], params, params.get('format') === 'csv');
    }
    if (path[0] === 'staff' && path[1] === 'finance' && path.length === 3) {
      const actor = await staff();
      const params = request.nextUrl.searchParams;
      const filters = financeFilters(params);
      if (filters.project) await allowProject(actor, filters.project);
      if (path[2] === 'reconcile') {
        const report = await reconcile(filters);
        if (params.get('format') === 'csv') return new NextResponse(reconciliationCsv(report), {
          headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="finance-reconciliation.csv"',
            'Cache-Control': 'private, no-store' },
        });
        return json(report);
      }
      const kind = z.enum(financeKinds).parse(path[2]);
      return await financeOutput(kind, filters, await accessibleProjects(actor), params, params.get('format') === 'csv');
    }
    switch (path.join('/')) {
      case 'v1/projects': {
        const access = await requireKey(request, 'report');
        const { rows: [project] } = await database().query('SELECT id, name, game FROM projects WHERE id = $1', [access.project_id]);
        return json({ project, environment: access.environment });
      }
      case 'v1/reports': {
        const access = await requireKey(request, 'report');
        return json(await report(filtersFrom(sameScope(request, access), access.project_id, access.environment)));
      }
      case 'v1/payment-methods': {
        const access = await requireKey(request, 'config');
        sameScope(request, access);
        return json(await availableMethods(access.project_id, access.environment));
      }
      case 'v1/conversions': {
        const access = await requireKey(request, 'report');
        const params = sameScope(request, access);
        const code = params.get('code');
        const page = z.coerce.number().int().min(1).max(1000).parse(params.get('page') ?? 1);
        return json(await conversionPage(filtersFrom(params, access.project_id, access.environment), [access.project_id], page,
          code ? z.enum(conversionCodes).parse(code) : '', z.string().trim().max(256).parse(params.get('click_id') ?? '')));
      }
      default: throw new RequestFailure('Маршрут не найден.', 404);
    }
  } catch (error) { return handle(error); }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const { path } = await context.params;
    const route = path.join('/');
    if (route === 'v1/events') {
      const access = await requireKey(request, 'ingest');
      const result = await acceptEvent(access, eventInput.parse(await input(request)));
      return json(result, result.duplicate ? 200 : 201);
    }
    if (route === 'session') {
      requireOrigin(request);
      const native = request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded');
      const form = native ? new URLSearchParams(await readBody(request)) : null;
      const target = form?.get('return_to') ?? '/';
      const redirect = new URL(/^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/i.test(target) ? target : '/', controlOrigin(request));
      let value: string;
      try {
        const body = form ? { code: form.get('code') } : await input(request);
        value = await openSession(z.strictObject({ code: z.string().min(1).max(256) }).parse(body).code);
      } catch (error) {
        if (!native || !(error instanceof RequestFailure || error instanceof ZodError)) throw error;
        redirect.searchParams.set('access', 'invalid');
        return NextResponse.redirect(redirect, 303);
      }
      const response = native ? NextResponse.redirect(redirect, 303) : json({ ok: true });
      response.cookies.set(sessionCookie, value, { path: '/', httpOnly: true, sameSite: 'strict', secure: controlOrigin(request).startsWith('https:'), maxAge: sessionLifetime });
      return response;
    }
    requireOrigin(request);
    const actor = await staff();
    if (route === 'session/logout') {
      const value = request.cookies.get(sessionCookie)?.value;
      if (value) await database().query('DELETE FROM control_sessions WHERE digest = $1', [digest(value)]);
      const response = NextResponse.redirect(new URL('/', controlOrigin(request)), 303);
      response.cookies.set(sessionCookie, '', { path: '/', httpOnly: true, sameSite: 'strict', maxAge: 0 });
      return response;
    }
    if (operationRoute(path) && path.length === 4) {
      await allowProject(actor, path[2], true);
      const data = z.looseObject({ type: z.string().max(64), key: z.uuid() }).parse(await input(request));
      const response = await contactProduct(path[2], operationPath, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data) });
      const result = await productPayload(response);
      if (response.ok) {
        await database().query(`INSERT INTO control_audit (project_id, action, details, actor_id, action_key)
          VALUES ($1, $2, $3, $4, $5) ON CONFLICT (project_id, action_key) DO NOTHING`,
        [path[2], `operation.${data.type}`, { actor: actor.name, target: data.userId ?? data.depositId ?? data.id ?? null }, actor.id, data.key]);
      }
      return json(result, response.status);
    }
    if (route === 'staff/finance/expenses') {
      const data = expenseInput.parse(await input(request, 96_000));
      await allowProject(actor, data.project_id, true);
      return json(await saveExpenses(data, actor), 201);
    }
    if (route === 'staff/finance/import') {
      const data = importInput.parse(await input(request, 96_000));
      await allowProject(actor, data.project_id, true);
      return json(await saveExpenses({ project_id: data.project_id, environment: data.environment, entries: readExpenseCsv(data.csv) }, actor), 201);
    }
    if (route === 'staff/finance/reverse') {
      const data = reversalInput.parse(await input(request));
      await allowProject(actor, data.project_id, true);
      return json(await reverseExpense(data, actor));
    }
    requireOwner(actor);
    if (route === 'staff/partners') {
      const data = partnerInput.parse(await input(request));
      return json(await savePartner(data, actor), data.record ? 200 : 201);
    }
    if (route === 'staff/offers') {
      const data = offerInput.parse(await input(request));
      return json(await saveOffer(data, actor), data.record ? 200 : 201);
    }
    if (route === 'staff/partner-offers') {
      const data = partnerOfferInput.parse(await input(request));
      return json(await savePartnerOffer(data, actor), data.version ? 200 : 201);
    }
    if (route === 'staff/conversion-rules') {
      return json({ version: await updateRule(conversionRule.parse(await input(request))) });
    }
    if (route === 'staff/postbacks') {
      const data = newPostback.parse(await input(request));
      const targets = postbackTargets();
      const target = Object.hasOwn(targets, data.target) ? targets[data.target] : null;
      if (!target || target.environment !== data.environment) throw new RequestFailure('Получатель недоступен в выбранной среде.');
      if (target.type === 's2s' && !target.statuses[data.code]) throw new RequestFailure('Для получателя не настроен этот тип конверсии.');
      return json(await transaction(async client => {
        const { rows: [created] } = await client.query<{ id: string }>(`INSERT INTO postback_routes
          (project_id, environment, name, target, conversion_code, source, include_amount) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [data.project_id, data.environment, data.name, data.target, data.code, data.source, data.include_amount]);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'postback.created', $2)",
          [data.project_id, { ...data, route_id: created.id }]);
        return created;
      }), 201);
    }
    if (route === 'staff/postbacks/status') {
      const data = z.strictObject({ id: z.uuid(), enabled: z.boolean() }).parse(await input(request));
      await transaction(async client => {
        const { rows: [entry] } = await client.query<{ project_id: string }>('UPDATE postback_routes SET enabled = $2 WHERE id = $1 RETURNING project_id', [data.id, data.enabled]);
        if (!entry) throw new RequestFailure('Маршрут не найден.', 404);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'postback.status', $2)", [entry.project_id, data]);
      });
      return json({ ok: true });
    }
    if (route === 'staff/postbacks/retry') {
      const { id } = z.strictObject({ id: z.uuid() }).parse(await input(request));
      await transaction(async client => {
        const { rows: [entry] } = await client.query<{ project_id: string }>(`UPDATE postback_deliveries d
          SET status = 'pending', available_at = now(), attempts_cycle = 0, claim_id = NULL
          FROM postback_routes r WHERE d.id = $1 AND d.route_id = r.id AND d.status = 'failed' AND r.enabled RETURNING r.project_id`, [id]);
        if (!entry) throw new RequestFailure('Повтор доступен для ошибочной доставки по активному маршруту.', 409);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'postback.retry', $2)", [entry.project_id, { delivery_id: id }]);
      });
      return json({ ok: true });
    }
    if (route === 'staff/payment-methods') {
      const data = newMethod.parse(await input(request));
      await database().query('INSERT INTO payment_methods (id, name, kind) VALUES ($1, $2, $3)', [data.id, data.name, data.kind]);
      return json({ id: data.id }, 201);
    }
    if (route === 'staff/payment-assignments') {
      const data = assignment.parse(await input(request));
      await transaction(async client => {
        await client.query(`INSERT INTO project_payment_methods (project_id, environment, method_id, enabled, priority) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (project_id, environment, method_id) DO UPDATE SET enabled = EXCLUDED.enabled,
          priority = EXCLUDED.priority, updated_at = now()`, [data.project_id, data.environment, data.method_id, data.enabled, data.priority]);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'payment.assignment', $2)", [data.project_id, data]);
      });
      return json({ ok: true });
    }
    if (route === 'staff/accounts') {
      const data = z.strictObject({ name, project_id: projectId, role: z.enum(['viewer', 'operator']) }).parse(await input(request));
      const secret = issueSecret();
      const id = await transaction(async client => {
        const { rows: [staff] } = await client.query<{ id: string }>('INSERT INTO control_staff (name, digest) VALUES ($1, $2) RETURNING id',
          [data.name, digest(secret)]);
        await client.query('INSERT INTO staff_project_access (staff_id, project_id, role) VALUES ($1, $2, $3)', [staff.id, data.project_id, data.role]);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'staff.created', $2)", [data.project_id, { ...data, staff_id: staff.id }]);
        return staff.id;
      });
      return json({ id, secret }, 201);
    }
    if (route === 'staff/accounts/access') {
      const data = staffAccess.parse(await input(request));
      await transaction(async client => {
        if (data.role === 'remove') await client.query('DELETE FROM staff_project_access WHERE staff_id = $1 AND project_id = $2', [data.staff_id, data.project_id]);
        else await client.query(`INSERT INTO staff_project_access (staff_id, project_id, role) VALUES ($1, $2, $3)
          ON CONFLICT (staff_id, project_id) DO UPDATE SET role = EXCLUDED.role`, [data.staff_id, data.project_id, data.role]);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'staff.access_changed', $2)", [data.project_id, data]);
      });
      return json({ ok: true });
    }
    if (route === 'staff/accounts/revoke') {
      const { id } = z.strictObject({ id: z.uuid() }).parse(await input(request));
      await transaction(async client => {
        await client.query('UPDATE control_staff SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id]);
        await client.query('DELETE FROM control_sessions WHERE staff_id = $1', [id]);
        await client.query(`INSERT INTO control_audit (project_id, action, details) SELECT project_id, 'staff.revoked', jsonb_build_object('staff_id', $1::uuid)
          FROM staff_project_access WHERE staff_id = $1`, [id]);
      });
      return json({ ok: true });
    }
    if (route === 'staff/projects') {
      const data = newProject.parse(await input(request));
      await transaction(async client => {
        await client.query('INSERT INTO projects (id, name, game, offer_url, operations_url) VALUES ($1, $2, $3, $4, $5)',
          [data.id, data.name, data.game, data.offer_url, data.operations_url]);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'project.created', $2)", [data.id, { name: data.name }]);
      });
      return json({ id: data.id }, 201);
    }
    if (route === 'staff/projects/update') {
      const data = newProject.parse(await input(request));
      await transaction(async client => {
        const result = await client.query('UPDATE projects SET name = $2, game = $3, offer_url = $4 WHERE id = $1', [data.id, data.name, data.game, data.offer_url]);
        if (!result.rowCount) throw new RequestFailure('Проект не найден.', 404);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'project.updated', $2)", [data.id, { name: data.name }]);
      });
      return json({ id: data.id });
    }
    if (route === 'staff/keys') {
      const data = newKey.parse(await input(request));
      const secret = issueSecret();
      const id = await transaction(async client => {
        const { rows: [key] } = await client.query<{ id: string }>(`INSERT INTO project_credentials (project_id, environment, scope, name, digest)
          VALUES ($1, $2, $3, $4, $5) RETURNING id`, [data.project_id, data.environment, data.scope, data.name, digest(secret)]);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'key.created', $2)",
          [data.project_id, { ...data, key_id: key.id }]);
        return key.id;
      });
      return json({ id, secret }, 201);
    }
    if (route === 'staff/keys/revoke') {
      const id = z.strictObject({ id: z.uuid() }).parse(await input(request)).id;
      await transaction(async client => {
        const { rows: [key] } = await client.query<{ project_id: string }>(`UPDATE project_credentials SET revoked_at = clock_timestamp()
          WHERE id = $1 AND revoked_at IS NULL RETURNING project_id`, [id]);
        if (!key) throw new RequestFailure('Действующий ключ не найден.', 404);
        await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'key.revoked', $2)", [key.project_id, { key_id: id }]);
      });
      return json({ ok: true });
    }
    throw new RequestFailure('Маршрут не найден.', 404);
  } catch (error) { return handle(error); }
}
