import type { ReactNode } from 'react';
import { AdminLink as Link, useAdminRouting } from './admin-routing';
import { itemKinds } from '@/lib/model';
import { notificationBroadcastLimits } from '@/lib/notifications';
import { PageTitle } from './ui';

const readRoutes = [
  ['/api/state?scope=admin', 'Демо-режим, выбранный проект и текущая сессия. Без входа поле me равно null.'],
  ['/api/admin', 'Сводка, график, игроки, транзакции, платежи, раунды, каталог, аналитика и аудит.'],
  ['/api/admin/players/{userId}', 'Карточка игрока с балансами, ограничениями, атрибуцией, инвентарём, вейджерами и историями операций.'],
  ['/api/admin/rounds/{roundId}', 'Раунд со ставкой, шансом, результатом, роллом и версией расчёта.'],
  ['/api/admin/ftd/{depositId}', 'ID события FTD и статусы доставки по каналам с числом попыток и последней ошибкой. Если события нет, eventId равен null, deliveries пуст.'],
  ['/api/admin/notifications', 'Число игроков в players и до 30 последних рассылок в entries. В каждой записи есть автор, время, текст и число получателей.'],
] as const;

const actions = [
  ['review_deposit', 'depositId, decision', 'Одобрение (approve) или отклонение (reject) ожидающей тестовой заявки.', '{ depositId, state, first }'],
  ['refund', 'depositId, reason', 'Возврат по успешному пополнению. Списывает ранее начисленные обычные Coins.', '{ ok: true }'],
  ['bonus', 'userId, coins, reason, multiplier?', 'Начисление бонусных Coins. Без multiplier применяется ×0.', '{ balance, wagerId }'],
  ['edit_wager', 'userId, wagerId, multiplier, reason', 'Изменение множителя отдельного бонуса с сохранением засчитанного оборота.', '{ ok: true }'],
  ['moderate', 'userId, banned, reason', 'Блокировка аккаунта при banned: true. Разблокировка при false.', '{ ok: true }'],
  ['restrict_withdrawal', 'userId, blocked, reason', 'Запрет вывода при blocked: true. Снятие запрета при false.', '{ ok: true }'],
  ['item', 'id, label, kind, tier, price, active, reason', 'Создание или обновление предмета. Поле active управляет показом среди целей.', '{ ok: true }'],
  ['prices', 'rows: [{ id, price, tier }], reason', 'Обновление цен и уровней у 1–250 существующих предметов без повторяющихся ID.', '{ updated }'],
  ['notification_broadcast', 'title, detail', 'Уведомление всем существующим игрокам проекта.', '{ recipients }'],
] as const;

function DocSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section className="panel shelf docs-section" id={id} aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>{title}</h2>
    {children}
  </section>;
}

function Example({ children }: { children: string }) {
  return <pre tabIndex={0}><code>{children}</code></pre>;
}

function ApiGuide() {
  return <>
    <DocSection id="access" title="Доступ">
      <p>Локальный адрес панели и API — <code>http://localhost:3101</code>. Данные относятся к проекту, заданному на сервере в <code>APP_BRAND</code>.
        Для чтения административных данных и выполнения действий нужно войти с демо-кодом администратора.</p>
      <ul>
        <li><code>POST /api/login?scope=admin</code> принимает <code>{'{ "role": "admin", "code": "<демо-код>" }'}</code> при <code>DEMO_ENABLED=1</code>.
          Успешный вход возвращает <code>{'{ "ok": true }'}</code> и устанавливает cookie <code>upgrader_session_admin</code> на 12 часов.</li>
        <li><code>POST /api/logout?scope=admin</code> завершает текущую сессию.</li>
        <li>Для POST заголовок <code>Origin</code> должен совпадать с адресом панели. Если браузер его опустил, сервер требует
          <code> Sec-Fetch-Site: same-origin</code> и <code>X-Upgrader-Request: 1</code>.
          Для входа и действий передавайте <code>Content-Type: application/json</code>.</li>
      </ul>
    </DocSection>
    <DocSection id="read" title="Чтение данных">
      <div className="table-wrap"><table>
        <thead><tr><th scope="col">GET</th><th scope="col">Ответ</th></tr></thead>
        <tbody>{readRoutes.map(([path, detail]) => <tr key={path}><th scope="row"><code>{path}</code></th><td>{detail}</td></tr>)}</tbody>
      </table></div>
      <p>У <code>/api/admin</code> есть три параметра запроса.</p>
      <ul>
        <li><code>days</code> — 7, 14 или 30 календарных дней по UTC, включая текущий день. По умолчанию 30.
          Счётчик всех игроков и активность сегодня используют собственные периоды. Ожидающие платежи видны независимо от даты.</li>
        <li><code>q</code> — поиск до 80 символов по имени или ID игрока. Транзакции, платежи и раунды также можно найти по ID записи.</li>
        <li><code>dimension</code> — разрез аналитики <code>utm_source</code> (по умолчанию), <code>utm_campaign</code>, <code>country</code>
          или Sub-параметр от <code>sub1</code> до <code>sub30</code> либо именованный, например <code>sub_placement</code>. В разрезе по стране доступны FTD.</li>
      </ul>
      <p>В сводке <code>deposits</code> содержит заявки на пополнение, <code>ledger</code> — движения Coins, включая <code>upgrade_stake</code> для ставок Coins.
        Раунды со ставкой предметом учитываются в <code>rounds</code>. В каждой из этих выборок до 100 записей.
        Поле <code>amount_minor</code> содержит сумму платежа в минорных единицах его <code>currency</code>. <code>coins</code> содержит размер зачисления в Coins.</p>
      <p>Пример для консоли браузера после входа в панель.</p>
      <Example>{`const response = await fetch('/api/admin?days=7&dimension=utm_source');
const overview = await response.json();
if (!response.ok) throw new Error(overview.error);
console.table(overview.sources);`}</Example>
    </DocSection>
    <DocSection id="actions" title="Действия администратора">
      <p><code>POST /api/action?scope=admin</code> работает при <code>DEMO_ENABLED=1</code> с активной сессией администратора.
        Во всех запросах нужны <code>type</code> и <code>key</code> (UUID операции). После сетевого сбоя повторите то же тело с тем же ключом.
        Выполненная операция вернёт прежний результат. Изменённое тело с уже использованным ключом вернёт <code>409</code>.</p>
      <div className="table-wrap"><table>
        <thead><tr><th scope="col">type</th><th scope="col">Поля</th><th scope="col">Действие</th><th scope="col">Ответ</th></tr></thead>
        <tbody>{actions.map(([type, fields, detail, result]) => <tr key={type}>
          <th scope="row"><code>{type}</code></th><td><code>{fields}</code></td><td>{detail}</td><td><code>{result}</code></td>
        </tr>)}</tbody>
      </table></div>
      <ul>
        <li><code>reason</code> — от 3 до 240 символов. <code>depositId</code>, <code>userId</code> и <code>wagerId</code> — UUID.</li>
        <li><code>coins</code> и <code>price</code> — целые от 1 до 10 000 000. <code>multiplier</code> — целое от 0 до 10 000 в сотых долях множителя, например 250 для ×2,5.</li>
        <li><code>tier</code> — целое от 1 до 5. <code>kind</code> — {itemKinds.join(', ')}. ID предмета — от 2 до 48 символов из строчных латинских букв, цифр и дефисов, начиная с буквы или цифры. <code>label</code> — от 2 до 80 символов.</li>
        <li>Для рассылки заголовок <code>title</code> содержит 1–{notificationBroadcastLimits.title} символов, текст <code>detail</code> — 1–{notificationBroadcastLimits.detail}.</li>
      </ul>
      <p>Пример тела запроса на подтверждение тестовой заявки. Возьмите <code>depositId</code> из списка платежей, для новой операции создайте новый <code>key</code>.</p>
      <Example>{`{
  "type": "review_deposit",
  "key": "8021fdcc-e4f0-438b-a1e0-10b0db4e0688",
  "depositId": "46a66397-aba5-472d-a328-b53db4d95237",
  "decision": "approve"
}`}</Example>
    </DocSection>
    <DocSection id="delivery" title="События и постбэки">
      <ul>
        <li>Реклама и аналитика получают <code>register</code> и <code>first_deposit</code>. Аналитика также получает события тестовых заявок,
          зачислений, отказов, возвратов, раундов и продаж предметов.</li>
        <li>Для Keitaro передайте <code>subid</code> в ссылке на витрину. При FTD с этой меткой появится доставка в Keitaro.
          Алиасы <code>sub_id_1</code>–<code>sub_id_30</code> сохраняются в атрибуции как <code>sub1</code>–<code>sub30</code>.</li>
        <li>Для отправки тестовых событий настройте получателей по <code>.env.example</code>, включите <code>SEND_SANDBOX_EVENTS=1</code>
          и запустите <code>npm run worker</code>. Статусы <code>pending</code>, <code>retry</code>, <code>sent</code> и <code>failed</code>
          доступны в разрезе каналов и в деталях FTD.</li>
      </ul>
    </DocSection>
    <DocSection id="errors" title="Ошибки">
      <p>API возвращает JSON с полем <code>error</code>. При <code>400</code> проверьте поля и параметры, при <code>401</code> — сессию или код входа,
        при <code>403</code> — роль, адрес отправителя или демо-режим. <code>404</code> означает, что запись или маршрут отсутствует на этом адресе.
        При <code>409</code> проверьте текущий статус записи, баланс или ключ операции. <code>413</code> означает превышение лимита тела (65 536 байт),
        <code>415</code> — отсутствие формата JSON, <code>500</code> — внутренний сбой.</p>
    </DocSection>
  </>;
}

function PanelGuide({ embedded }: { embedded: boolean }) {
  return <>
    <DocSection id="start" title="Вход и обзор">
      {embedded ? <p>Откройте проект в Control Center. Здесь показаны данные и операции выбранного продукта. Доступ к изменению данных зависит от роли в проекте.</p>
        : <p>Откройте панель и введите тестовый код администратора. Кнопка «На сайт» открывает витрину проекта.</p>}
      <p>В <Link href="/admin">обзоре</Link> выберите период 7, 14 или 30 дней по UTC. Объём пополнений считается в Coins по успешным невозвращённым платежам.
        FTD — первое успешное пополнение игрока в проекте. Возврат сохраняет исторический факт FTD.</p>
    </DocSection>
    <DocSection id="players" title="Игроки, бонусы и ограничения">
      <ol>
        <li>В разделе <Link href="/admin/users">«Пользователи»</Link> найдите игрока по имени или ID и нажмите «Открыть». В карточке есть баланс,
          бонусный остаток, источник, инвентарь, апгрейды и история платежей.</li>
        <li>В списке действий выберите «Начислить бонус», укажите Coins, множитель и причину. ×0 означает бонус без требования оборота.
          Изменить множитель уже начисленного бонуса можно через «Бонусы и вейджеры» → «Редактировать».</li>
        <li>«Запретить вывод» запрещает вывод. Блокировка аккаунта останавливает игру и вывод, игроку показывается сообщение с обращением в поддержку.
          Для снятия ограничений выберите обратное действие в карточке. Панель сохраняет причину в журнале.</li>
      </ol>
      <p>Невыполненный вейджер и запрет на вывод отражаются при проверке заявки на витрине. К выводу доступен обычный остаток при выполнении требований.
        В демо вывод ограничен проверкой условий.</p>
    </DocSection>
    <DocSection id="payments" title="Платежи и движения Coins">
      <ol>
        <li>На витрине подайте тестовую заявку через карты МИР, СБП или Crypto. Для карточной формы используйте вымышленные реквизиты.</li>
        <li>В разделе <Link href="/admin/payments">«Платежи»</Link> найдите заявку по игроку или ID и проверьте страну, метод, сумму и Coins.
          Нажмите «Одобрить» для зачисления или «Отклонить» для отказа.</li>
        <li>У успешного пополнения доступен «Возврат». Укажите причину. Возврат списывает сумму с обычного остатка
          и доступен, если на нём достаточно Coins.</li>
        <li>У первого пополнения нажмите «Доставка FTD», чтобы увидеть статус, число попыток и причину последнего сбоя по каждому каналу.</li>
      </ol>
      <p><Link href="/admin/transactions">«Транзакции»</Link> показывают зачисления, бонусы, продажи, ставки Coins и возвраты.
        <Link href="/admin/games"> «Апгрейды»</Link> показывают раунды с обоими видами ставок. По ссылке на раунд можно сверить цены, шанс, ролл и исход.</p>
    </DocSection>
    <DocSection id="catalog" title="Предметы, цены и уровни">
      <p>В <Link href="/admin/catalog">«Каталоге»</Link> выберите «Новый предмет» или «Изменить». Укажите цену в Coins, уровень от 1 до 5 и причину.
        Флажок «В каталоге целей» управляет показом предмета на витрине.</p>
      <p>Для пакетного обновления вставьте CSV из 1–250 строк по шаблону <code>id,price,tier</code>. Укажите подходящие ID из каталога.
        Повторяющийся или неизвестный ID отменяет весь импорт.</p>
    </DocSection>
    <DocSection id="monitoring" title="Аналитика, рассылки и журнал действий">
      <ul>
        <li>В <Link href="/admin/analytics">«Аналитике»</Link> сравнивайте регистрации и FTD по источнику, кампании или Sub-параметрам. Для страны платежа показаны FTD.
          Здесь же видны статусы очереди тестовых событий.</li>
        <li>В <Link href="/admin/notifications">«Уведомлениях»</Link> введите заголовок и текст, затем нажмите «Отправить всем игрокам».
          Сообщение появится в колокольчике у всех существующих игроков проекта. В истории видны отправитель, время и количество получателей.</li>
        <li>В <Link href="/admin/audit">«Журнале действий»</Link> проверяйте, кто и когда менял цены, правила бонуса, ограничения, платежи или отправлял рассылку.</li>
      </ul>
    </DocSection>
  </>;
}

export function AdminDocs({ api }: { api: boolean }) {
  const embedded = useAdminRouting().base !== '/admin';
  if (api && embedded) return <><PageTitle title="Документация" detail="Единый API Control Center" />
    <div className="panel shelf"><Link href="/docs">Открыть документацию по подключению проекта</Link></div></>;
  return <>
    <PageTitle title="Документация" detail={api ? 'Маршруты, параметры и ответы внутреннего API панели.' : 'Ежедневные операции и проверка данных проекта.'} />
    <nav className="docs-tabs" aria-label="Разделы документации">
      <Link href="/admin/docs" aria-current={!api ? 'page' : undefined}>Работа с панелью</Link>
      <Link href={embedded ? '/docs' : '/admin/docs/api'} aria-current={api ? 'page' : undefined}>API панели</Link>
    </nav>
    <nav className="docs-contents" aria-label="Содержание">
      {api ? <>
        <a href="#access">Доступ</a><a href="#read">Чтение данных</a><a href="#actions">Действия</a>
        <a href="#delivery">Постбэки</a><a href="#errors">Ошибки</a>
      </> : <>
        <a href="#start">Вход и обзор</a><a href="#players">Игроки</a><a href="#payments">Платежи</a>
        <a href="#catalog">Каталог</a><a href="#monitoring">Аналитика и журнал</a>
      </>}
    </nav>
    {api ? <ApiGuide /> : <PanelGuide embedded={embedded} />}
  </>;
}
