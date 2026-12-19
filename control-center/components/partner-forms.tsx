'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Project } from '../lib/reports';
import { arrangementStatuses, currencyDigits, decimalUnits, displayUnits, payoutGoals, payoutModels,
  type ArrangementStatus, type Offer, type OfferTerms, type Partner, type PartnerOffer } from '../lib/partner-terms';
import { ProjectSelect, SettingsForm } from './settings-forms';

function termsFrom(fields: Record<string, FormDataEntryValue>): OfferTerms {
  const countries = String(fields.countries ?? '').trim().toUpperCase().split(/[\s,;]+/).filter(Boolean);
  if (countries.some(country => !/^[A-Z]{2}$/.test(country))) throw new Error('Введите GEO двухбуквенными кодами, например RU, AM, KZ.');
  const conditions = { countries: [...new Set(countries)], note: String(fields.note ?? '') };
  if (fields.model === 'RevShare') {
    const units = decimalUnits(String(fields.percent ?? ''), 2);
    if (!units || Number(units) < 1 || Number(units) > 10_000) throw new Error('Укажите RevShare от 0,01 до 100%.');
    return { ...conditions, model: 'RevShare', rate_bps: Number(units) };
  }
  const model = fields.model === 'CPL' ? 'CPL' : 'CPA';
  const currency = String(fields.currency ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Укажите трёхбуквенный код валюты.');
  const digits = currencyDigits(currency);
  const rates: Partial<Record<typeof payoutGoals[number], string>> = {};
  for (const goal of model === 'CPL' ? ['reg'] as const : payoutGoals) {
    const value = String(fields[goal] ?? '').trim();
    if (!value) continue;
    const units = decimalUnits(value, digits);
    if (!units || units === '0' || units.length > 16) {
      throw new Error(`Проверьте ставку ${goal.toUpperCase()} и количество знаков после запятой для ${currency}.`);
    }
    rates[goal] = units;
  }
  if (!Object.keys(rates).length) throw new Error('Укажите ставку хотя бы для одного события.');
  return { ...conditions, model, currency, rates };
}

function StatusField({ status = 'active' }: { status?: ArrangementStatus }) {
  return <label>Статус<select name="status" defaultValue={status}>{Object.entries(arrangementStatuses).map(([key, label]) =>
    <option key={key} value={key}>{label}</option>)}</select></label>;
}

function TermsFields({ terms }: { terms?: OfferTerms }) {
  const [model, setModel] = useState<OfferTerms['model']>(terms?.model ?? 'CPA');
  const fixed = terms && terms.model !== 'RevShare' ? terms : undefined;
  return <>
    <label>Модель<select name="model" value={model} onChange={event => setModel(event.target.value as OfferTerms['model'])}>
      {payoutModels.map(value => <option key={value}>{value}</option>)}
    </select></label>
    {model === 'RevShare'
      ? <label>Ставка, %<input key="percent" name="percent" inputMode="decimal" required maxLength={6} placeholder="25,00"
        defaultValue={terms?.model === 'RevShare' ? displayUnits(String(terms.rate_bps), 2, ',') : ''} /></label>
      : <>
        <label>Валюта<input name="currency" required maxLength={3} pattern="[A-Za-z]{3}" defaultValue={fixed?.currency ?? 'USD'} /></label>
        <div className="offer-rate-fields">
          {(model === 'CPL' ? ['reg'] as const : payoutGoals).map(goal => <label key={goal}>{goal.toUpperCase()}
            <input name={goal} inputMode="decimal" maxLength={18} placeholder="Ставка" required={model === 'CPL'}
              defaultValue={fixed?.rates[goal] ? displayUnits(fixed.rates[goal], currencyDigits(fixed.currency), ',') : ''} />
          </label>)}
        </div>
      </>}
    <label>GEO<input name="countries" placeholder="Все страны" maxLength={996} defaultValue={terms?.countries.join(', ')} /></label>
    <label>Дополнительные условия<textarea name="note" rows={2} maxLength={500} defaultValue={terms?.note} /></label>
  </>;
}

export function PartnerForm({ projects, partner, project }: { projects: Project[]; partner?: Partner; project?: string }) {
  const router = useRouter();
  return <SettingsForm path="staff/partners" title={partner ? 'Настройки партнёра' : 'Новый партнёр'} button="Сохранить партнёра"
    body={(fields, form) => {
      const assigned = form.getAll('projects');
      if (!assigned.length) throw new Error('Выберите хотя бы один проект.');
      return { name: fields.name, status: fields.status, projects: assigned,
        ...(partner && { record: { id: partner.id, version: partner.version } }) };
    }}
    onSaved={result => {
      if (!partner && result.id) router.replace(`/partners?edit=${result.id}`, { scroll: false });
    }}>
    <label>Название<input name="name" minLength={2} maxLength={100} required defaultValue={partner?.name} /></label>
    <StatusField status={partner?.status} />
    <fieldset className="partner-projects"><legend>Проекты партнёра</legend>
      {projects.map(entry => <label className="check-field" key={entry.id}><input type="checkbox" name="projects" value={entry.id}
        defaultChecked={partner ? partner.projects.includes(entry.id) : project === entry.id} />{entry.name}</label>)}
      {partner && <small>При снятии проекта назначения его офферов переходят на паузу.</small>}
    </fieldset>
  </SettingsForm>;
}

export function OfferForm({ projects, project, environment, offer }: {
  projects: Project[]; project?: string; environment: Offer['environment']; offer?: Offer;
}) {
  const router = useRouter();
  return <SettingsForm path="staff/offers" title={offer ? 'Условия оффера' : 'Новый оффер'} button="Сохранить оффер"
    body={fields => ({ name: fields.name, status: fields.status, project_id: offer?.project_id ?? fields.project_id,
      environment: offer?.environment ?? fields.environment, terms: termsFrom(fields),
      ...(offer && { record: { id: offer.id, version: offer.version } }) })}
    onSaved={(result, fields) => {
      if (!offer && result.id) router.replace(`/offers?${new URLSearchParams({ project: String(fields.get('project_id')),
        environment: String(fields.get('environment')), offer: result.id })}`, { scroll: false });
    }}>
    <label>Название<input name="name" minLength={2} maxLength={100} required defaultValue={offer?.name} /></label>
    {!offer && <>
      <ProjectSelect projects={projects} selected={project} />
      <label>Среда<select name="environment" defaultValue={environment}>
        <option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
    </>}
    <StatusField status={offer?.status} />
    <TermsFields terms={offer?.terms} />
  </SettingsForm>;
}

export function PartnerOfferForm({ offer, choices, assignment }: {
  offer: Offer; choices: { id: string; name: string }[]; assignment?: PartnerOffer;
}) {
  const [custom, setCustom] = useState(Boolean(assignment?.terms));
  return <SettingsForm path="staff/partner-offers" title={assignment ? `Условия · ${assignment.name}` : 'Назначить оффер партнёру'}
    button={assignment ? 'Сохранить назначение' : 'Назначить оффер'}
    body={fields => ({ offer_id: offer.id, partner_id: assignment?.partner_id ?? fields.partner_id, enabled: fields.enabled === 'on',
      terms: custom ? termsFrom(fields) : null, ...(assignment && { version: assignment.version }) })}>
    {!assignment && <label>Партнёр<select name="partner_id" required>
      {choices.map(partner => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
    </select></label>}
    <label className="check-field"><input type="checkbox" name="enabled" defaultChecked={assignment?.enabled ?? true} />Назначение включено</label>
    <label className="check-field"><input type="checkbox" checked={custom} onChange={event => setCustom(event.target.checked)} />Индивидуальные условия</label>
    {custom ? <TermsFields terms={assignment?.terms ?? offer.terms} /> : <p className="empty">Используются базовые условия оффера.</p>}
  </SettingsForm>;
}
