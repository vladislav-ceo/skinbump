import { digest, type Environment } from './access';
import { database } from './db';

export const paymentKinds = ['mir', 'sbp', 'crypto'] as const;
type Kind = typeof paymentKinds[number];

export async function availableMethods(project: string, environment: Environment) {
  const { rows: methods } = await database().query<{ id: string; name: string; kind: Kind }>(`
    SELECT p.id, p.name, p.kind FROM project_payment_methods pm JOIN payment_methods p ON p.id = pm.method_id
    WHERE pm.project_id = $1 AND pm.environment = $2 AND pm.enabled ORDER BY pm.priority, p.id`, [project, environment]);
  return { project_id: project, environment, version: digest(JSON.stringify(methods)), methods };
}
