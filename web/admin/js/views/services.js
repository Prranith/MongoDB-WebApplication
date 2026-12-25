/** Services: database health, enabled services, configured integrations, deployment. */
import { ago, dash, ms, when } from '../format.js';
import { h, kpi, kv, mount, pill, table } from '../ui.js';

const ALL_SERVICES = ['identity', 'exam', 'meeting', 'jobs'];

export default {
  id: 'services',
  title: 'Services',
  live: false,

  /** @param {import('../shell.js').ViewContext} ctx */
  create({ api, host, signal }) {
    return {
      async refresh() {
        mount(host, render(await api.services({ signal })));
      },
    };
  },
};

function render(d) {
  const db = d.database ?? {};
  return h`
    ${kpis(d)}
    ${db.detail ? h`<p class="notice">${db.detail}</p>` : ''}
    <div class="grid two">${servicesCards(d.services ?? {})}</div>
    <div class="grid two">${integrationsCard(d.integrations ?? [])}${deploymentCard(d.deployment ?? {})}</div>`;
}

function kpis(d) {
  const db = d.database ?? {};
  const v = d.deployment ?? {};
  const enabled = d.services?.enabled ?? [];
  const configured = (d.integrations ?? []).filter((i) => i.configured).length;
  return h`
    <div class="grid kpis">
      ${kpi('Database', pill(db.status ?? 'unknown'), db.status === 'memory' ? 'in-memory (MONGO_URI unset)' : `ping ${ms(db.pingMs)}`,
        db.status === 'down' ? 'bad' : db.status === 'memory' ? 'warn' : '')}
      ${kpi('Services running', String(enabled.length), enabled.join(', '))}
      ${kpi('Integrations', `${configured} / ${(d.integrations ?? []).length}`, 'configured')}
      ${kpi('Environment', dash(v.environment), [v.region, v.commit].filter(Boolean).join(' \u00b7 '))}
      ${kpi('Checked', ago(d.checkedAt), when(d.checkedAt))}
    </div>`;
}

function servicesCards({ capabilities: caps = {}, enabled = [] }) {
  return h`
      <div class="card"><h3>Console sections</h3>
        <p class="muted">Sections backed by a disabled service show a notice instead of data.</p>
        ${table([
          { h: 'Service', f: (name) => name },
          { h: 'State', f: (name) => (caps[name] ? pill('enabled', 'good') : pill('not enabled', '')) },
          { h: 'Console sections', wrap: true, f: (name) => SECTIONS_OF[name] ?? '' },
        ], [...new Set([...ALL_SERVICES, ...Object.keys(caps)])])}
      </div>
      <div class="card"><h3>Services in this app</h3>
        <div class="pills">${enabled.map((name) => pill(name, 'good'))}</div>
        <p class="muted small">From <span class="mono">CODELEAF_SERVICES</span> (unset means the default set).</p>
      </div>`;
}

const integrationsCard = (integrations) => h`
      <div class="card"><h3>Integrations</h3>${table([
        { h: 'Integration', f: (i) => i.name },
        { h: 'Configured', f: (i) => (i.configured ? pill('yes', 'good') : pill('no', '')) },
        { h: 'Used for', wrap: true, f: (i) => h`<span class="muted">${i.use}</span>` },
      ], integrations, { empty: 'No integrations reported.' })}</div>`;

function deploymentCard(v) {
  return h`
      <div class="card"><h3>Deployment</h3>${kv([
        ['Environment', dash(v.environment)], ['Region', dash(v.region)], ['URL', dash(v.url)],
        ['Deployment', h`<span class="mono">${dash(v.deploymentId)}</span>`],
        ['Commit', h`<span class="mono">${dash(v.commit)}</span> ${v.branch ?? ''}`],
        ['Message', dash(v.commitMessage)],
      ])}
      ${v.apiConfigured ? h`<h4>Recent deployments</h4>${table([
        { h: 'Deployment', wrap: true, f: (x) => h`<span class="mono small">${dash(x.url)}</span>` },
        { h: 'State', f: (x) => pill(x.state ?? 'unknown', x.state === 'READY' ? 'good' : x.state === 'ERROR' ? 'bad' : 'info') },
        { h: 'Target', f: (x) => dash(x.target) },
        { h: 'Commit', wrap: true, f: (x) => h`<span class="mono">${dash(x.commit)}</span> <span class="small">${(x.message ?? '').slice(0, 80)}</span>` },
        { h: 'Created', f: (x) => ago(x.createdAt) },
      ], v.deployments ?? [], { empty: 'The Vercel API returned no deployments.' })}`
        : h`<p class="muted small">Set <span class="mono">VERCEL_API_TOKEN</span> and <span class="mono">VERCEL_PROJECT_ID</span> on the server to list recent deployments here.</p>`}
      </div>`;
}

const SECTIONS_OF = {
  identity: 'Users, sign-in events',
  exam: 'Exam rooms, user exams',
  meeting: 'Meeting rooms, user meetings',
  jobs: 'Jobs, queue settings',
};
